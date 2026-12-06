import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, extname, resolve } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { runInNewContext } from "node:vm"

// The load blocker this file guards: the Desktop renderer has no `process`,
// `require`, `Buffer` or `__dirname`. The old bundle threw
// `ReferenceError: process is not defined` from `readKeybindStore()` during
// plugin setup, so the whole Voice surface (pill, commands, Settings page) vanished.
//
// The bundle is the exact artifact the Desktop loads. Its renderer half is
// `src/gui_renderer.tsx`; the main half stays in the same file but is never
// invoked here. Set TUI_VOICE_GUI_BUNDLE to run this against another copy
// (used once to prove the old, broken bundle fails).
const bundleFile = process.env.TUI_VOICE_GUI_BUNDLE
  ? resolve(process.env.TUI_VOICE_GUI_BUNDLE)
  : new URL("../dist/gui-experimental.cjs", import.meta.url)
const bundle = readFileSync(bundleFile, "utf8")
const require = createRequire(import.meta.url)
const solid = require("solid-js/dist/solid.cjs")
const permissive = new Proxy({}, { get: () => (...args) => args[0] })
const projectRoot = fileURLToPath(new URL("..", import.meta.url))

/** Any `process.` read would throw in the renderer, so the bundle has none. */
test("the shipped bundle has no bare process, Buffer or __dirname access", () => {
  assert.equal(/\bprocess\s*\./.test(bundle), false,
    "the bundle evaluates in a renderer without a process global")
  assert.equal(/\b__dirname\b/.test(bundle), false, "the host evaluates the bundle without __dirname")
  assert.equal(/\bBuffer\b/.test(bundle), false, "renderer code must not use Buffer")
})

/**
 * The renderer module graph itself: no Node built-ins and no raw process
 * access anywhere `src/gui_renderer.tsx` can reach. `src/main.ts` and the
 * filesystem modules are only reachable from `src/gui_main.ts`, which the
 * renderer entry does not import.
 */
test("the renderer module graph imports no node built-in and reads no process", () => {
  const seen = new Set()
  const problems = []
  const forbidden = [
    [/\bprocess\s*\./, "process."],
    [/\brequire\s*\(/, "require("],
    [/\bBuffer\b/, "Buffer"],
    [/\b__dirname\b/, "__dirname"],
    [/(?:from|import)\s*\(\s*["']node:/, "dynamic node: import"],
    [/from\s+["']node:/, "node: import"],
  ]
  const visit = file => {
    const resolved = extname(file)
      ? file
      : [file + ".ts", file + ".tsx"].find(candidate => existsSync(candidate))
    if (!resolved || seen.has(resolved)) return
    seen.add(resolved)
    const source = readFileSync(resolved, "utf8")
    for (const [pattern, label] of forbidden) {
      if (pattern.test(source)) problems.push(`${resolved}: ${label}`)
    }
    for (const match of source.matchAll(/(?:from\s+|import\s*\(\s*)["'](\.[^"']+)["']/g)) {
      const target = resolve(dirname(resolved), match[1])
      visit(target)
    }
  }
  visit(resolve(projectRoot, "src/gui_renderer.tsx"))
  assert.deepEqual(problems, [])
  assert.ok(seen.size >= 12, `expected the renderer graph, found ${seen.size} modules`)
})

function fixture(keybindOverrides = {}) {
  const handlers = {}
  const commands = {}
  const getters = {}
  const pills = {}
  const toasts = []
  const prefs = {
    value: { readAloud: false, voice: "heart" },
    set(next) { this.value = next },
  }
  const voice = {
    on(name, fn) { (handlers[name] ??= []).push(fn); return () => {} },
    dictation: async () => ({ ok: true, phase: "starting" }),
    speak: async () => ({ ok: true }),
    stopSpeech: async () => ({ ok: true }),
    status: async () => ({ listening: false, speaking: false }),
    clones: async () => ({ models: true, clones: [] }),
    stopClone: async () => ({ ok: true }),
    setupClones: async () => ({ ok: true }),
    recordClone: async () => ({ ok: true }),
    importClone: async () => ({ ok: true }),
    removeClone: async () => ({ ok: true }),
  }
  const readAloudSync = {
    read: async () => ({ found: false }),
    write: async input => ({ ok: true, applied: true, state: {
      readAloud: input.readAloud, updatedAt: input.updatedAt, origin: input.origin, surface: input.surface,
    } }),
    migrate: async () => ({ ok: true, applied: true, state: {
      readAloud: false, updatedAt: 0, origin: "migrate-legacy", surface: "desktop",
    } }),
    note: async () => ({ ok: true }),
    on: () => () => {},
  }
  const keybindResult = {
    status: "ok",
    platform: "win32",
    record: { version: 1, updatedAt: 1, binds: { dictate: "ctrl+shift+9" } },
  }
  const keybindSync = {
    read: async () => keybindResult,
    set: async input => ({ ok: true, status: "ok", platform: "win32", record: {
      version: 1, updatedAt: 2, binds: { ...keybindResult.record.binds, [input.action]: input.value },
    } }),
    clear: async () => ({ ok: true, status: "ok", platform: "win32", record: {
      version: 1, updatedAt: 3, binds: {},
    } }),
    ...keybindOverrides,
  }
  let pageProps
  let page
  const timers = new Set()
  const aborter = new AbortController()
  // Only the modules the app itself provides, plus inert Node built-ins for the
  // main half that this test never invokes. No process, require, Buffer or
  // __dirname exists inside the context.
  const nodeBuiltins = new Proxy({}, {
    get: (_target, name) => {
      throw new Error(`renderer touched node:${String(name)}`)
    },
  })
  const hostModules = {
    "@opencode/plugin/gui": {
      Plugin: { define: value => value },
      Store: { global: (_schema, initial) => ({
        value: initial, set(next) { this.value = next },
      }) },
      Ipc: { define: value => value },
      ComposerPill: { kind: "pill" },
      Command: { kind: "command" },
      SettingsPage: { kind: "settings-page" },
    },
    effect: { Schema: permissive },
    "solid-js": { ...solid, createEffect: fn => fn() },
    "solid-js/web": {
      ...require("solid-js/web/dist/web.cjs"),
      createComponent(_component, props) { pageProps = props },
    },
  }
  const module = { exports: {} }
  runInNewContext(bundle, {
    module,
    exports: module.exports,
    require(id) {
      if (id in hostModules) return hostModules[id]
      if (id.startsWith("node:")) return nodeBuiltins
      throw Error(id)
    },
    setTimeout(fn, ms, ...args) {
      if (ms !== 2000) return setTimeout(fn, ms, ...args)
      timers.add(fn)
      return fn
    },
    clearTimeout(timer) {
      if (!timers.delete(timer) && typeof timer !== "function") clearTimeout(timer)
    },
    setInterval, clearInterval,
    console: { warn() {} },
    performance, crypto, AbortController, URL,
    navigator: { platform: "Win32", userAgent: "tests" },
  })
  const ctx = {
    main: token => token?.id === "tui-voice.voice"
      ? voice
      : token?.id === "tui-voice.read-aloud" ? readAloudSync : keybindSync,
    stores: { prefs },
    sessions: { current: () => undefined },
    screen: { current: () => ({}) },
    toast: { show: value => toasts.push(value) },
    layout: {
      settings(id) {
        assert.equal(id, page.id)
        page.render({})
        pageProps.onOpen()
      },
    },
    add(component, value) {
      if (component?.kind === "command") {
        getters[value().id] = value
        commands[value().id] = value()
      } else if (component?.kind === "pill") {
        pills.voice = value
      } else if (component?.kind === "settings-page") {
        page = value
      }
    },
    signal: aborter.signal,
    log: { write() {} },
  }
  let dispose = () => {}
  solid.createRoot(root => {
    dispose = root
    module.exports.default.setup(ctx)
  })
  return {
    commands, getters, pills, toasts,
    dispose() { aborter.abort(); dispose() },
    openVoiceSettings() { commands.voices.run(); return pageProps },
    timeOutKeybindRequests() {
      assert.ok(timers.size > 0, "configured 2 s keybind deadline")
      for (const timer of [...timers]) { timers.delete(timer); timer() }
    },
    flush: () => new Promise(resolve => setImmediate(resolve)),
  }
}

test("renderer setup runs with process/require/Buffer/__dirname undefined and registers Voice", async () => {
  const t = fixture()
  // No throw from setup; the pill and every command registered before the
  // keybind read resolved.
  assert.equal(t.pills.voice.show().label, "Voice")
  assert.deepEqual(Object.keys(t.commands).sort(), ["dictate", "live", "read-aloud", "read-last", "voices"])
  // The default chord is active immediately, without waiting for main.
  assert.equal(t.getters.dictate().bind, "mod+shift+v")
  // Desktop Live (2026-12-04): registered with Ctrl+Alt+L, and Off until the user starts it.
  assert.equal(t.getters.live().bind, "ctrl+alt+l")
  const liveRow = t.pills.voice.show().rows.find(row => row.id === "live")
  assert.equal(liveRow?.label, "Start Live conversation")
  assert.equal(t.pills.voice.show().rows.some(row => row.id === "live-mute"), false)
  await t.flush()
  // The main-process record then drives the reactive Command.bind value.
  assert.equal(t.getters.dictate().bind, "ctrl+shift+9")
  assert.equal(t.getters["read-last"]().bind, "mod+alt+shift+u")
  t.dispose()
})

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

const reply = (binds, status = "ok") => ({
  ok: true, status, platform: "win32",
  record: { version: 1, updatedAt: 1, binds },
})

test("a delayed startup or Settings page read cannot rewind a saved renderer record", async t => {
  const startup = deferred()
  const page = deferred()
  const pending = [startup, page]
  const h = fixture({
    read: () => pending.shift().promise,
    set: async ({ value }) => reply({ dictate: value }),
  })
  t.after(h.dispose)
  const props = h.openVoiceSettings()
  assert.equal((await props.onSaveKeybind("dictate", "f12")).ok, true)
  assert.equal(h.getters.dictate().bind, "f12")
  page.resolve(reply({ dictate: "f11" }))
  startup.resolve(reply({ dictate: "f10" }))
  await h.flush()
  assert.equal(h.getters.dictate().bind, "f12")
})

test("a timed-out renderer save warns, re-reads, and reconciles after late completion", async t => {
  const write = deferred()
  let disk = reply({})
  let reads = 0
  const h = fixture({
    read: async () => { reads++; return disk },
    set: () => write.promise,
  })
  t.after(h.dispose)
  const props = h.openVoiceSettings()
  await h.flush()
  const save = props.onSaveKeybind("dictate", "f12")
  h.timeOutKeybindRequests()
  const result = await save
  assert.equal(result.ok, false)
  assert.match(result.error, /result is unknown/)
  assert.equal(reads, 3, "re-read immediately on timeout")
  assert.equal(h.getters.dictate().bind, "mod+shift+v")

  disk = reply({ dictate: "f11" })
  write.resolve(reply({ dictate: "f12" }))
  await h.flush()
  assert.equal(reads, 4, "re-read after late completion")
  assert.equal(h.getters.dictate().bind, "f11", "follow the disk, not the stale write reply")
})

test("a failed Settings page load publishes the warning status and restores defaults", async t => {
  let reads = 0
  const h = fixture({
    read: async () => {
      if (++reads === 1) return reply({ dictate: "f11" })
      throw new Error("shortcut service offline")
    },
  })
  t.after(h.dispose)
  await h.flush()
  assert.equal(h.getters.dictate().bind, "f11")
  const props = h.openVoiceSettings()
  await h.flush()
  assert.equal(props.keybindStatus(), "unavailable")
  assert.equal(h.getters.dictate().bind, "mod+shift+v")
})
