// The Voice Settings page follows the native visual standard (card 12.5, subtask mxx6umjj-a-9s94mh): titled sections,
// real (neutral) buttons instead of text-like ghosts, at most one contrast button, no row that repeats its section's
// title or only its button's words, and no End Live button that can never be pressed while Live is off.
import test from "node:test"
import assert from "node:assert/strict"
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import hostKit from "../test/psychoscript-host.cjs"

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

async function startPage(t) {
  const root = mkdtempSync(join(tmpdir(), "voice-settings-look-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const name of ["init.js", "plugin.toml", "composer-controls.js", "voice-io.js"]) copyFileSync(new URL("../gui/" + name, import.meta.url), join(root, name))
  writeFileSync(join(root, "release.js"), "module.exports=" + JSON.stringify({
    html: "synthetic", mini: "synthetic", voices: [{ value: "heart", label: "Heart", lang: "en-us" }, { value: "bella", label: "Bella", lang: "en-us" }],
  }))
  const Server = {
    IsLocal: () => true, IsLive: () => true, CanWrite: () => true,
    async RpcAsync(id, method, input) {
      if (method === "status") return { ok: true, status: 200, json: { output: JSON.stringify({ ready: true, desktopPort: 4321 }) } }
      const body = JSON.parse(input.body)
      return { ok: true, status: 200, json: { output: JSON.stringify({ status: 200, body: body.op === "clones" ? { clones: [{ value: "clone:demo-1", label: "Demo" }] } : {} }) } }
    },
  }
  const services = {
    Server,
    Http: { async FetchAsync() { return { ok: true, status: 200, json: { token: "made-up" } } } },
    Sessions: { RoutedChanged: hostKit.createSignal(), Routed: () => ({ id: "original", serverId: "local", directory: "demo" }) },
    Composer: { Active: () => true, Directory: () => "demo", Model: () => ({ providerId: "local", modelId: "fixture" }),
      Delivery: () => "send", Composing: () => false, Text: () => "", SetText() {} },
    Timeline: { Changed: hostKit.createSignal(), Turns: () => [] },
    Embeds: { Available: () => false, Message: hostKit.createSignal(), Changed: hostKit.createSignal(),
      State: () => ({ status: "missing" }), CreateAsync: async () => null, Close() {}, PostMessage() {} },
    Windows: { Open() {}, Close() {} },
    Audio: { PlayBytesAsync: async () => true, Stop() {}, Pause() {}, Resume() {} },
    Commands: { Keybind: () => "Ctrl+Alt+V" },
    Layout: { OpenSettings() {} },
  }
  const host = hostKit.createHost({ root, library: "es2019", services })
  t.after(() => host.dispose())
  await host.startWindow()
  for (let i = 0; i < 40; i++) await wait(5)
  return host.find("AddSettingsPage", "voice")
}

function walk(node, visit, parent) {
  if (!node || typeof node !== "object") return
  visit(node, parent)
  for (const child of node.children ?? []) walk(child, visit, node)
}

function look(tree) {
  const sections = [], buttons = [], repeats = []
  walk(tree, (node, parent) => {
    if (node.type === "settingsList") sections.push(node.props.title)
    if (node.type === "button") buttons.push(node.props)
    if (node.type === "settingsRow" && parent?.type === "settingsList" && node.props.title === parent.props.title) repeats.push(node.props.title)
    if (node.type === "settingsRow") {
      const own = []
      walk({ children: node.children }, (child) => { if (child.type === "button") own.push(child.props.text) })
      if (own.length === 1 && own[0] === node.props.title) repeats.push(`${node.props.title} (its button)`)
    }
  })
  return { sections, buttons, repeats }
}

test("the first visit groups the guide, settings, models, Live and shortcuts into titled sections with one primary", async t => {
  const page = await startPage(t)
  const { sections, buttons, repeats } = look(page.spec.render())
  assert.deepEqual(sections, ["Getting started", "Read aloud", "Speech models", "Live conversation", "Shortcuts"])
  assert.deepEqual(buttons.filter(b => b.variant === "contrast").map(b => b.text), ["Continue"])
  assert.deepEqual(buttons.filter(b => b.variant === "ghost").map(b => b.text), [], "ghost buttons read as plain text on a Settings page")
  assert.deepEqual(repeats, [])
  assert.ok(!sections.includes("Voice"), "no section repeats the page title")
  assert.equal(buttons.find(b => b.key === "end-live"), undefined, "End Live is not drawn while Live is off")
})

test("after the guide, Preview is the one primary and every action is a neutral or danger button", async t => {
  const page = await startPage(t)
  for (const b of look(page.spec.render()).buttons) if (b.key === "continue") b.onPress()
  const { sections, buttons, repeats } = look(page.spec.render())
  assert.deepEqual(sections, ["Read aloud", "Speech models", "Live conversation", "Shortcuts"])
  assert.deepEqual(buttons.filter(b => b.variant === "contrast").map(b => b.key), ["preview"])
  for (const b of buttons) assert.ok(["neutral", "contrast", "danger"].includes(b.variant), `${b.key} is ${b.variant}`)
  assert.deepEqual(repeats, [])
})
