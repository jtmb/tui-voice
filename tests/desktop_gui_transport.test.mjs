import test from "node:test"
import assert from "node:assert/strict"
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import hostKit from "../test/psychoscript-host.cjs"

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

async function until(check, stage, timeout = 3000) {
  const end = Date.now() + timeout
  while (!check()) {
    if (Date.now() > end) throw Error("Timed out waiting for " + stage)
    await wait(5)
  }
}

async function startWindow(t, services = {}) {
  const root = mkdtempSync(join(tmpdir(), "voice-gui-transport-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const name of ["init.js", "plugin.toml", "composer-controls.js", "voice-io.js"]) {
    copyFileSync(new URL("../gui/" + name, import.meta.url), join(root, name))
  }
  writeFileSync(join(root, "release.js"), "module.exports=" + JSON.stringify({
    html: "synthetic", mini: "synthetic", voices: [{ value: "heart", label: "Heart", lang: "en-us" }],
  }))
  const Message = hostKit.createSignal()
  const defaults = {
    Sessions: { RoutedChanged: hostKit.createSignal(), Routed: () => ({ id: "original", serverId: "local", directory: "demo" }) },
    Composer: { Active: () => true, Directory: () => "demo", Model: () => ({ providerId: "local", modelId: "fixture" }),
      Delivery: () => "send", Composing: () => false, Text: () => "", SetText() {} },
    Timeline: { Changed: hostKit.createSignal(), Turns: () => [] },
    Embeds: { Available: () => false, Message, Changed: hostKit.createSignal(),
      State: () => ({ status: "missing" }), CreateAsync: async () => null, Close() {}, PostMessage() {} },
    Windows: { Open() {}, Close() {} },
    Audio: { PlayBytesAsync: async () => true, Stop() {}, Pause() {}, Resume() {} },
    Commands: { Keybind: () => "Ctrl+Alt+V" },
    Layout: { OpenSettings() {} },
    Server: { IsLocal: () => true, IsLive: () => true, CanWrite: () => true },
  }
  const host = hostKit.createHost({ root, library: "es2019", services: { ...defaults, ...services } })
  t.after(() => host.dispose())
  await host.startWindow()
  return { host, Message }
}

function findNode(node, key) {
  if (node?.key === key) return node.props
  for (const child of node?.children ?? []) {
    const found = findNode(child, key)
    if (found) return found
  }
}

test("Desktop GUI fetches the per-process token from the loopback broker before RPC", async t => {
  const calls = [], fetches = []
  const Server = {
    IsLocal: () => true, IsLive: () => true, CanWrite: () => true,
    async RpcAsync(id, method, input, options) {
      assert.equal(id, "tui-voice.desktop")
      assert.equal(options.server, "local")
      calls.push([method, input])
      if (method === "status") {
        assert.deepEqual(input, {})
        return { ok: true, status: 200, json: { output: JSON.stringify({ ready: true, desktopPort: 4321 }) } }
      }
      assert.equal(method, "request")
      assert.equal(input.token, "window-token")
      const body = JSON.parse(input.body)
      return { ok: true, status: 200, json: { output: JSON.stringify({
        status: 200, body: body.op === "clones" ? { clones: [{ value: "clone:demo-1", label: "Demo" }] } : {},
      }) } }
    },
  }
  const Http = {
    async FetchAsync(request) {
      fetches.push(request)
      return { ok: true, status: 200, json: { token: "window-token" } }
    },
  }
  const { host } = await startWindow(t, { Server, Http })
  await until(() => calls.some(([method]) => method === "request"), "RPC request")
  assert.equal(calls[0][0], "status")
  assert.deepEqual(fetches, [{ url: "http://127.0.0.1:4321/voice-token", method: "GET", timeout: 5 }])
  const page = () => JSON.stringify(host.find("AddSettingsPage", "voice").spec.render())
  assert.match(page(), /Choose a clone under Reading voice/)
})

test("Desktop GUI refreshes a rejected token once before reporting failure", async t => {
  const tokens = [], fetches = []
  const Server = {
    IsLocal: () => true, IsLive: () => true, CanWrite: () => true,
    async RpcAsync(id, method, input) {
      assert.equal(id, "tui-voice.desktop")
      if (method === "status") {
        return { ok: true, status: 200, json: { output: JSON.stringify({ desktopPort: 4322 }) } }
      }
      tokens.push(input.token)
      if (input.token !== "fresh-token") {
        return { ok: true, status: 200, json: { output: JSON.stringify({
          status: 403, body: { error: "desktop-auth" },
        }) } }
      }
      return { ok: true, status: 200, json: { output: JSON.stringify({
        status: 200, body: { clones: [] },
      }) } }
    },
  }
  const Http = {
    async FetchAsync(request) {
      fetches.push(request)
      return { ok: true, status: 200, json: { token: fetches.length === 1 ? "stale-token" : "fresh-token" } }
    },
  }
  await startWindow(t, { Server, Http })
  await until(() => tokens.includes("fresh-token"), "token refresh")
  assert.deepEqual(tokens, ["stale-token", "fresh-token"])
  assert.equal(fetches.length, 2)
})

test("Desktop GUI falls back to the native /api/voice-desktop route and stays there", async t => {
  const rpc = [], native = []
  const Server = {
    IsLocal: () => true, IsLive: () => true, CanWrite: () => true,
    async RpcAsync(id, method, input, options) {
      assert.equal(id, "tui-voice.desktop")
      assert.equal(options.server, "local")
      rpc.push([method, input])
      return { ok: false, status: 404, json: { error: "not found" } }
    },
    async RequestAsync(method, path, body, options) {
      assert.equal(method, "POST")
      assert.equal(path, "/api/voice-desktop")
      assert.equal(options.server, "local")
      native.push(body)
      return { ok: true, json: { clones: [{ value: "clone:native", label: "Native" }] } }
    },
  }
  const { host } = await startWindow(t, { Server })
  await until(() => native.length === 1, "native fallback")
  assert.equal(rpc.length, 2)
  const page = () => JSON.stringify(host.find("AddSettingsPage", "voice").spec.render())
  assert.match(page(), /Choose a clone under Reading voice/)
  findNode(host.find("AddSettingsPage", "voice").spec.render(), "refresh").onPress()
  await until(() => native.length === 2, "second native request")
  assert.equal(rpc.length, 2)
  assert.deepEqual(native.map(body => body.op), ["clones", "clones"])
})

test("Desktop GUI uses the native route directly when Server.RpcAsync is absent", async t => {
  const native = []
  const Server = {
    IsLocal: () => true, IsLive: () => true, CanWrite: () => true,
    async RequestAsync(method, path, body, options) {
      native.push([method, path, body.op, options.server])
      return { ok: true, json: { clones: [] } }
    },
  }
  const { host } = await startWindow(t, { Server })
  await until(() => native.length === 1, "native request")
  assert.deepEqual(native, [["POST", "/api/voice-desktop", "clones", "local"]])
  assert.equal(host.manifest.capabilities.includes("network"), true)
})
