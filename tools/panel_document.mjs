// Render the packaged embed without exposing the owner's browser or devices.
import { Window } from "happy-dom"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import stub from "../test/psychoscript-host.cjs"

const root = process.argv[2]
const release = JSON.parse(readFileSync(join(root, "gui/release.js"), "utf8").replace(/^module.exports = /, ""))
const window = new Window({ url: "https://panel.invalid/" })
const { document } = window
for (const key of ["window", "document", "Window", "HTMLElement", "Node", "Element",
  "HTMLInputElement", "HTMLTextAreaElement", "HTMLTemplateElement", "Event", "CustomEvent",
  "Document", "DocumentFragment", "Text", "MutationObserver", "localStorage"]) {
  Object.defineProperty(globalThis, key, { value: window[key], configurable: true })
}
const script = release.html.match(/<script type="module">([\s\S]*?)<\/script>/)[1]
document.body.innerHTML = '<p id="loading">Opening Voice</p>'
const connected = process.argv[3] === "--native"
let host, port
const pending = new Set()
let lastStatus = "none"
const tick = () => new Promise(resolve => setImmediate(resolve))
async function until(check, stage) {
  const end = Date.now() + 60000
  while (!check()) {
    if (Date.now() > end || document.body.textContent.includes("Dictation stopped"))
      throw Error(`Panel failed at ${stage}: ${lastStatus}, pending=${pending.size}, stopped=${document.body.textContent.includes("Dictation stopped")}`)
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}
try {
  if (connected) {
    const base = new URL(process.argv[4])
    if (base.protocol !== "http:" || base.hostname !== "127.0.0.1" || !base.port) throw Error("Expected isolated loopback")
    const Message = stub.createSignal()
    let draft = "Typed first."
    const services = {
      Timeline: { Turns: () => [], Changed: stub.createSignal() },
      Sessions: { RoutedChanged: stub.createSignal(), Routed: () => ({ id: "synthetic", serverId: "local", directory: "fixture" }) },
      Composer: { Active: () => true, Delivery: () => "send", Directory: () => "fixture", Composing: () => false,
        Text: () => draft, SetText: value => { draft = value; window.fixtureDraft = value } },
      Embeds: {
        Available: () => true, Message, Changed: stub.createSignal(),
        State: () => ({ status: "ready", url: "about:srcdoc" }),
        CreateAsync: async options => { assert.equal(options.html === release.html, true); return "panel" },
        Close() {},
        PostMessage(id, detail) {
          assert.equal(id, "panel")
          assert.equal("key" in detail, false)
          if (Number.isInteger(detail.id)) pending.delete(detail.id)
          window.dispatchEvent(new window.CustomEvent("opencode:message", { detail }))
          return true
        },
      },
      Server: {
        IsLocal: () => true, IsLive: () => true, CanWrite: () => true,
        async RpcAsync(id, method, input, options) {
          assert.equal(id, "tui-voice.desktop")
          assert.equal(options.server, "local")
          // The native source server has no plugin RPC route: force fallback.
          return { ok: false, status: 404, json: { error: "not found" } }
        },
        async RequestAsync(method, path, body, options) {
          assert.equal(options.server, "local")
          assert.equal(path, "/api/voice-desktop")
          const res = await fetch(new URL(path, base), { method, body: JSON.stringify(body),
            redirect: "error", headers: { "content-type": "application/json",
              authorization: "Basic " + btoa("opencode:fixture") } })
          lastStatus = `${body.op}:${res.status}`
          if (!res.ok) throw Error("Native request failed: " + res.status)
          return { ok: true, json: await res.json() }
        },
      },
    }
    host = stub.createHost({ root: join(root, "gui"), library: "es2019", services })
    await host.startWindow()
    assert.equal(host.contributionsOf("AddPanel").length, 0)
    assert.equal(host.find("AddSlot", "live-orb").spec.at, "window.overlay")
    await tick()
    window.opencode = { postMessage(data) { if (Number.isInteger(data.id)) pending.add(data.id); Message.Fire("panel", data) } }
    Object.defineProperty(globalThis, "voiceDraftAction", { get: () => window.voiceDraftAction })
    const track = Object.assign(new window.EventTarget(), { readyState: "live", stop() {} })
    Object.defineProperty(window.navigator, "mediaDevices", { value: {
      getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }),
    } })
    window.AudioContext = class extends window.EventTarget {
      state = "running"
      sampleRate = 24000
      audioWorklet = { addModule: async url => assert.equal(String(url).startsWith("data:"), true) }
      async resume() {}
      async close() {}
      createMediaStreamSource() { return { connect() {} } }
    }
    window.AudioWorkletNode = class {
      constructor() { this.port = port = { close() {}, postMessage() {} } }
      disconnect() {}
    }
  }
  await import("data:text/javascript;base64," + Buffer.from(script).toString("base64"))
  await tick()
  const button = name => Array.from(document.querySelectorAll("button")).find(b => b.textContent === name)
  button("Continue").click()
  await tick()
  assert.equal(button("Dictate").disabled, !connected)
  const editor = document.querySelector("textarea")
  editor.value = "Typed first."
  editor.dispatchEvent(new window.Event("input", { bubbles: true }))
  await tick()
  if (connected) {
    const sample = execFileSync(process.env.TUI_VOICE_PYTHON, ["-B", process.env.VOICE_TEST_HELPER,
      "say", "--browser-audio", "--text", "The quick brown fox jumps over the lazy dog."],
      { windowsHide: true, encoding: "utf8", timeout: 60000 })
    const wav = Buffer.concat(sample.trim().split("\n").map(line => JSON.parse(line))
      .filter(event => event.event === "audio").map(event => Buffer.from(event.wav, "base64")))
    assert.equal(wav.readUInt32LE(24), 24000)
    button("Dictate").click()
    await until(() => button("Finish dictation"), "opening")
    const start = wav.indexOf("data", 12) + 8
    for (let pos = start; pos < start + wav.readUInt32LE(start - 4); pos += 256) {
      const data = new Float32Array(Math.min(128, (wav.length - pos) / 2))
      for (let i = 0; i < data.length; i++) data[i] = wav.readInt16LE(pos + 2 * i) / 32768
      port.onmessage({ data })
      await tick()
      await until(() => pending.size === 0, "frame")
    }
    button("Finish dictation").click()
    await until(() => editor.value !== "Typed first.", "finish")
    assert.equal(window.fixtureDraft, editor.value)
    assert.equal(editor.value.toLowerCase().match(/[a-z]+/g)?.join(" ") ===
      "typed first the quick brown fox jumps over the lazy dog", true)
    console.log("Synthetic nine-word draft appended in packaged panel")
  }
  console.log("Packaged Voice controls mounted")
} catch (error) {
  console.error(error.name, error.message.slice(0, 120))
  process.exitCode = 1
} finally {
  host?.dispose()
  await window.happyDOM.close()
}
