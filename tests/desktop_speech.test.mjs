import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import { resolve } from "node:path"
import { test } from "node:test"
import { runInNewContext } from "node:vm"

// Exercises the main process methods in the same single-file bundle that the
// host loads. Fake children expose close independently of stop; no device opens.
const sourceProbe = process.env.VOICE_DESKTOP_SOURCE_PROBE === "1"
const bundle = sourceProbe ? undefined : readFileSync(process.env.TUI_VOICE_BUILD_DIR
  ? resolve(process.env.TUI_VOICE_BUILD_DIR, "gui-experimental.cjs")
  : new URL("../dist/gui-experimental.cjs", import.meta.url), "utf8")
// A real shape-producing schema stand-in: `Struct` keeps the field shapes so
// `emit` can actually reject a missing requestID. The old permissive Proxy could
// never catch the SchemaError(Missing key at ["requestID"]) bug.
const STRING = { kind: "string" }
const schema = {
  String: STRING,
  Boolean: { kind: "boolean" },
  Number: { kind: "number" },
  Literals: () => ({ kind: "literal" }),
  optional: inner => ({ ...inner, optional: true }),
  Array: () => ({ kind: "array" }),
  Struct: shape => ({ shape }),
  Record: () => ({ kind: "record" }),
}
function assertSchema(definition, name, payload) {
  const shape = definition?.events?.[name]?.shape ?? {}
  for (const [key, spec] of Object.entries(shape)) {
    if (spec?.optional) continue
    if (spec?.kind === "string" && (typeof payload?.[key] !== "string" || !payload[key])) {
      throw new Error(`SchemaError(Missing key at ["${key}"])`)
    }
  }
  // Every speech event must carry all three string identifiers/phase.
  if (name === "speech") {
    for (const key of ["requestID", "sessionID", "phase"]) {
      if (typeof payload?.[key] !== "string" || !payload[key]) {
        throw new Error(`SchemaError(Missing key at ["${key}"])`)
      }
    }
  }
}
const defer = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

function fakeClock() {
  let now = 0
  let id = 0
  const pending = new Map()
  return {
    set(fn, ms) { pending.set(++id, {fn, at: now + ms}); return id },
    clear(timer) { pending.delete(timer) },
    advance(ms) {
      const end = now + ms
      while (true) {
        const next = [...pending].filter(([, value]) => value.at <= end).sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        pending.delete(next[0])
        now = next[1].at
        next[1].fn()
      }
      now = end
    },
    get size() { return pending.size },
  }
}

function fixture({ delayedPath, clock, platform = "linux" } = {}) {
  const children = []
  const events = []
  const connections = []
  const kills = []
  const killers = []
  let handlers, closeWindow, cleanup, definition
  const module = { exports: {} }
  function spawn(exe, args, options) {
    assert.equal(options.windowsHide, true)
    const child = new EventEmitter()
    if (exe === "taskkill") {
      kills.push(args[1])
      child.kill = signal => { child.signal = signal; return true }
      killers.push(child)
      return child
    }
    child.pid = children.length + 100
    child.exitCode = child.signalCode = null
    child.signals = []
    child.kill = signal => { child.stopRequested = true; child.signals.push(signal); return true }
    child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} })
    child.stderr = Object.assign(new EventEmitter(), { setEncoding() {} })
    child.stdin = Object.assign(new EventEmitter(), { end(text) { child.text = text } })
    child.args = args
    child.end = (code = 0, signal = null) => {
      child.exitCode = code
      child.signalCode = signal
      child.emit("close", code, signal)
    }
    child.line = obj => child.stdout.emit("data", JSON.stringify(obj) + "\n")
    children.push(child)
    return child
  }
  const connect = () => {
    const socket = Object.assign(new EventEmitter(), {
      setTimeout() {}, destroy() { socket.destroyed = true }, end(text) { socket.text = text },
      write(text) { socket.text = text },
    })
    connections.push(socket)
    return socket
  }
  const readFileSyncMock = () => JSON.stringify({host: "127.0.0.1", port: 32100, token: "fixture-only-token"})
  const sandbox = {
    module, exports: module.exports, setTimeout: clock?.set ?? setTimeout,
    clearTimeout: clock?.clear ?? clearTimeout, setInterval, clearInterval,
    process: { platform, env: {} },
    require(id) {
      if (id === "@opencode/plugin/gui") return {
        Ipc: { define: x => x }, Plugin: { define: x => x }, Store: { global: () => null },
      }
      if (id === "effect") return { Schema: schema }
      if (id === "node:child_process") return { spawn, spawnSync: () => ({ status: 0 }) }
      if (id === "node:net") return { connect }
      if (id === "node:fs") return { readFileSync: readFileSyncMock, readdirSync: () => [] }
      if (id === "node:path") return { join: (...parts) => parts.join("/") }
      if (id === "node:os") return { homedir: () => "/home/test", tmpdir: () => "/tmp" }
      if (id.startsWith("solid-js")) return new Proxy({}, { get: () => () => () => null })
      if (id.startsWith("node:")) return {}
      throw Error(id)
    },
  }
  if (sourceProbe) {
    // Do not build, execute or read a stale bundle in source mode. Supply only
    // fake host/Node bindings, using the real IPC schema and main logic.
    Object.assign(sandbox, {
      Schema: schema, Ipc: {define: x => x}, spawn, spawnSync: () => ({status: 0}),
      connect, readFileSync: readFileSyncMock, readdirSync: () => [],
      join: (...parts) => parts.join("/"), hostEnv: () => ({}), hostPlatformName: () => platform,
    })
    const ipc = readFileSync(new URL("../src/ipc.ts", import.meta.url), "utf8")
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8")
    const ipcBody = ipc.slice(ipc.indexOf("export const Voice")).replace("export const Voice", "const Voice")
    const mainBody = main.slice(main.indexOf("type Kind")).replace(/export (?=(?:const|function) )/g, "")
    runInNewContext(`${stripTypeScriptTypes(ipcBody + "\n" + mainBody)}\nmodule.exports = {main};`, sandbox)
  } else runInNewContext(bundle, sandbox)
  const plugin = module.exports.default ?? module.exports
  plugin.main({
    id: "tui-voice",
    client: { plugin: { list: async () => {
      await delayedPath
      return { data: [{ id: "tui-voice", source: { path: "fixture" } }] }
    } } },
    provide(ipc, methods) {
      if (ipc?.id === "tui-voice.voice") {
        definition = ipc
        handlers = methods
      }
      return {
        emit: (name, payload, window) => {
          assertSchema(definition, name, payload)
          events.push([name, payload, window])
        },
        dispose() {},
      }
    },
    windows: { on(event, listener) { assert.equal(event, "close"); closeWindow = listener } },
    onCleanup(fn) { cleanup = fn },
    log: { write() {} },
  })
  const caller = (window) => ({ window, signal: new AbortController().signal })
  return {
    children, events, closeWindow, cleanup, connections, kills, killers,
    dictate: (action, turnID, window = 1, sessionID = "chat-A", signal) => handlers.dictation(
      {action, turnID, sessionID}, signal ? {window, signal} : caller(window)),
    status: () => handlers.status(),
    speak: (requestID, window = 1, startChunk = 0) => handlers.speak({
      requestID, sessionID: `session-${window}`, voice: "blend-sakura", text: "こんにちは", startChunk,
    }, caller(window)),
    stop: (requestID, window = 1) => handlers.stopSpeech({ requestID }, caller(window)),
  }
}

const settleCapture = async () => { for (let count = 0; count < 10; count++) await Promise.resolve() }
const dictationEvents = t => t.events.filter(([name]) => name === "dictation").map(([, event, window]) => ({...event, window}))
const phases = t => dictationEvents(t).map(event => event.phase)

test("dictation lifecycle: late startup hands an accepted stop its original deadline", async () => {
  for (const proof of ["registered-posix", "registered-windows", "transcribing", "no-registration", "no-ack", "original-deadline"]) {
    const clock = fakeClock()
    const t = fixture({clock, platform: ["registered-windows", "no-ack"].includes(proof) ? "win32" : "linux"})
    try {
      await t.dictate("start", "turn-late")
      await settleCapture()
      const [child] = t.children
      clock.advance(40_000)
      await t.dictate("stop", "turn-late")
      clock.advance(4_000)
      if (proof === "registered-posix" || proof === "original-deadline") child.line({event: "starting"})
      if (proof === "registered-windows" || proof === "no-ack") {
        child.line({event: "starting", control: "fake-descriptor"})
        t.connections[0].emit("connect")
        if (proof !== "no-ack") {
          t.connections[0].emit("data", "stop")
          t.connections[0].emit("data", "ped\n")
        }
      }
      if (proof === "transcribing") child.line({event: "transcribing"})
      if (proof === "original-deadline") {
        clock.advance(70_999)
        child.line({event: "transcribing"})
        assert.equal(phases(t).at(-1), "transcribing")
        clock.advance(1)
      } else clock.advance(2_000)
      child.line({ok: true, text: "late valid final"})
      child.end()
      assert.equal(phases(t).at(-1), ["no-registration", "no-ack", "original-deadline"].includes(proof) ? "error" : "ready", proof)
      assert.equal(phases(t).filter(phase => ["ready", "error", "idle"].includes(phase)).length, 1)
      assert.equal(clock.size, 0)
    } finally { t.cleanup() }
  }
})

test("dictation lifecycle: cleanup escalates only the original open capture and fails closed", async () => {
  for (const failure of ["posix", "spawn-error", "nonzero", "hang", "unconfirmed-zero"]) {
    const clock = fakeClock()
    const t = fixture({clock, platform: failure === "posix" ? "linux" : "win32"})
    try {
      await t.dictate("start", "old")
      await settleCapture()
      const [old] = t.children
      await t.dictate("abandon", "old")
      const waiting = await t.dictate("start", "waiting")
      assert.equal(waiting.ok, true)
      if (failure === "spawn-error") t.killers[0].emit("error", new Error("taskkill unavailable"))
      if (failure === "nonzero") t.killers[0].emit("close", 5)
      if (failure === "unconfirmed-zero") t.killers[0].emit("close", 0)
      if (failure === "posix") assert.deepEqual(old.signals, ["SIGTERM"])
      clock.advance(10_000)
      await settleCapture()
      assert.deepEqual(old.signals, failure === "posix" ? ["SIGTERM", "SIGKILL"] : ["SIGKILL"], failure)
      if (failure === "hang") assert.ok(t.killers[0].signal)
      assert.equal(t.children.length, 1)
      assert.deepEqual(phases(t), ["idle", "error"])
      assert.match(dictationEvents(t).at(-1).detail, /previous microphone helper.*close/i)
      assert.match((await t.dictate("start", "blocked")).error, /previous microphone helper.*close/i)
      assert.equal(clock.size, 0)
      old.end()
      await settleCapture()
      await t.dictate("start", "fresh")
      await settleCapture()
      assert.equal(t.children.length, 2)
      const fresh = t.children[1]
      fresh.line({event: "listening"})
      if (t.killers[0]) t.killers[0].emit("close", 5)
      clock.advance(100_000)
      assert.deepEqual(fresh.signals, [])
      fresh.line({ok: true, text: "current"})
      fresh.end()
      assert.deepEqual(phases(t), ["idle", "error", "listening", "ready"])
      assert.equal(clock.size, 0)
    } finally { t.cleanup() }
  }
})

test("dictation lifecycle: close clears escalation and cancels an outstanding tree kill", async () => {
  for (const platform of ["linux", "win32"]) {
    const clock = fakeClock()
    const t = fixture({clock, platform})
    try {
      await t.dictate("start", "old")
      await settleCapture()
      const [old] = t.children
      await t.dictate("abandon", "old")
      old.end()
      await t.dictate("start", "fresh")
      await settleCapture()
      const fresh = t.children[1]
      fresh.line({event: "listening"})
      if (platform === "win32") {
        assert.ok(t.killers[0].signal)
        t.killers[0].emit("close", 5)
      }
      clock.advance(100_000)
      assert.deepEqual(fresh.signals, [])
      assert.deepEqual(old.signals, platform === "linux" ? ["SIGTERM"] : [])
      fresh.end()
      assert.equal(clock.size, 0)
    } finally { t.cleanup() }
  }
})

test("dictation lifecycle: an exited child with delayed close is never signalled by its former PID", async () => {
  const clock = fakeClock()
  const t = fixture({clock, platform: "win32"})
  try {
    await t.dictate("start", "old")
    await settleCapture()
    const [child] = t.children
    await t.dictate("abandon", "old")
    child.exitCode = 0
    child.emit("exit", 0, null)
    assert.ok(t.killers[0].signal)
    clock.advance(10_000)
    assert.deepEqual(child.signals, [])
    assert.equal(t.killers.length, 1)
    assert.equal((await t.dictate("start", "blocked")).ok, false)
    child.end()
    assert.equal((await t.dictate("start", "fresh")).ok, true)
    await settleCapture()
    t.children[1].end()
    assert.equal(clock.size, 0)
  } finally { t.cleanup() }
})

test("dictation lifecycle: stop during path lookup waits for registration and preserves a five-second final", async () => {
  const path = defer()
  const clock = fakeClock()
  const t = fixture({delayedPath: path.promise, clock, platform: "win32"})
  try {
    const start = t.dictate("start", "turn-1")
    await t.dictate("stop", "turn-1")
    assert.equal(t.children.length, 0)
    path.resolve()
    await start
    await settleCapture()
    const [child] = t.children
    assert.ok(child)
    assert.equal(t.connections.length, 0)
    assert.deepEqual(t.kills, [])
    child.line({event: "starting", control: "fake-descriptor"})
    await t.dictate("stop", "turn-1")
    assert.equal(t.connections.length, 1, "stop is replayed once after control registration")
    t.connections[0].emit("connect")
    assert.equal(t.connections[0].text, "token fixture-only-token\nstop\n")
    child.line({event: "listening"})
    child.line({event: "model", state: "ready"})
    child.line({event: "partial", text: "late partial"})
    assert.deepEqual(phases(t), [])
    clock.advance(5000)
    assert.deepEqual(t.kills, [], "ASR still owns the explicit-stop budget")
    child.line({ok: true, text: "final draft"})
    child.line({ok: true, text: "duplicate"})
    child.end()
    assert.deepEqual(dictationEvents(t), [{sessionID: "chat-A", turnID: "turn-1", phase: "ready", text: "final draft", window: 1}])
    assert.equal(t.status().listening, false)
    assert.equal(clock.size, 0)
  } finally { t.cleanup() }
})

test("dictation lifecycle: silent stopped exit emits one error on exit zero or signal", async () => {
  for (const [code, signal] of [[0, null], [null, "SIGTERM"]]) {
    const clock = fakeClock()
    const t = fixture({clock})
    try {
      await t.dictate("start", "turn-1")
      await settleCapture()
      const [child] = t.children
      child.line({event: "starting"})
      child.line({event: "listening"})
      await t.dictate("stop", "turn-1")
      assert.deepEqual(child.signals, ["SIGUSR1"])
      child.end(code, signal)
      child.line({ok: true, text: "late"})
      clock.advance(100_000)
      assert.deepEqual(phases(t), ["listening", "error"])
      assert.match(dictationEvents(t).at(-1).detail, /before returning a final transcript/i)
      assert.equal(t.status().listening, false)
      assert.equal(clock.size, 0)
    } finally { t.cleanup() }
  }
})

test("dictation lifecycle: listening is unbounded; stop times out once without admitting a second capture", async () => {
  const clock = fakeClock()
  const t = fixture({clock})
  try {
    await t.dictate("start", "old")
    await settleCapture()
    const [old] = t.children
    old.line({event: "starting"})
    old.line({event: "listening"})
    clock.advance(180_000)
    assert.deepEqual(phases(t), ["listening"])
    assert.equal(clock.size, 0)
    await t.dictate("stop", "old")
    clock.advance(70_000)
    old.line({event: "transcribing"})
    old.line({event: "model", state: "ready"})
    clock.advance(4_999)
    assert.deepEqual(old.signals, ["SIGUSR1"])
    clock.advance(1)
    assert.deepEqual(phases(t), ["listening", "transcribing", "error"])
    assert.match(dictationEvents(t).at(-1).detail, /did not finish/i)
    assert.deepEqual(old.signals, ["SIGUSR1", "SIGTERM"])
    assert.equal(t.status().listening, false)
    await t.dictate("start", "new")
    await settleCapture()
    assert.equal(t.children.length, 1, "replacement waits for the old capture to close")
    old.line({ok: true, text: "stale"})
    old.end()
    await settleCapture()
    assert.equal(t.children.length, 2)
    assert.equal(t.status().listening, true)
    const fresh = t.children[1]
    fresh.line({ok: true, text: "current"})
    fresh.end()
    assert.deepEqual(phases(t), ["listening", "transcribing", "error", "ready"])
    assert.equal(dictationEvents(t).at(-1).turnID, "new")
    assert.equal(clock.size, 0)
  } finally { t.cleanup() }
})

test("dictation lifecycle: startup deadline bounds path lookup; abandon and owner checks do not signal another turn", async () => {
  const path = defer()
  const clock = fakeClock()
  const t = fixture({clock, delayedPath: path.promise})
  try {
    const start = t.dictate("start", "old")
    await settleCapture()
    assert.equal((await t.dictate("stop", "old", 2)).ok, false)
    assert.equal((await t.dictate("abandon", "old", 2)).ok, false)
    assert.equal((await t.dictate("start", "foreign", 2)).ok, false)
    t.closeWindow({id: 2})
    clock.advance(44_999)
    assert.deepEqual(phases(t), [])
    clock.advance(1)
    assert.deepEqual(phases(t), ["error"])
    assert.equal(t.status().listening, false)
    const cancelled = t.dictate("start", "cancelled")
    await t.dictate("abandon", "cancelled")
    path.resolve()
    await Promise.all([start, cancelled])
    await settleCapture()
    assert.equal(t.children.length, 0)
    await t.dictate("start", "new")
    await settleCapture()
    const [child] = t.children
    assert.equal((await t.dictate("stop", "old")).ok, false)
    assert.equal((await t.dictate("start", "old")).ok, false)
    assert.deepEqual(child.signals, [])
    t.closeWindow({id: 1})
    assert.deepEqual(child.signals, ["SIGTERM"])
    child.end()
    assert.deepEqual(phases(t), ["error", "idle"])
    assert.equal(dictationEvents(t).at(-1).turnID, "cancelled", "a closed window gets no terminal IPC")
    assert.equal(clock.size, 0)
  } finally { t.cleanup() }
})

test("dictation lifecycle: abandon a registered capture ignores late terminal output and retires its socket", async () => {
  const clock = fakeClock()
  const t = fixture({clock, platform: "win32"})
  try {
    await t.dictate("start", "old")
    await settleCapture()
    const [child] = t.children
    child.line({event: "starting", control: "fake-descriptor"})
    child.line({event: "listening"})
    await t.dictate("stop", "old")
    const [socket] = t.connections
    assert.ok(socket)
    await t.dictate("abandon", "old")
    socket.emit("connect")
    socket.emit("error", new Error("late"))
    assert.equal(socket.text, undefined)
    assert.equal(socket.destroyed, true)
    assert.deepEqual(t.kills, [String(child.pid)])
    child.line({ok: true, text: "stale"})
    child.end()
    assert.deepEqual(phases(t), ["listening", "idle"])
    assert.equal(clock.size, 0)
  } finally { t.cleanup() }
})

test("dictation lifecycle: source renderer deadlines and stale RPCs are scoped to the exact turn", {skip: !sourceProbe}, async () => {
  const source = readFileSync(new URL("../src/gui_renderer.tsx", import.meta.url), "utf8")
  const {createStallGuard} = await import("../src/stall_guard.ts")
  for (const draft of [false, true]) {
    const clock = fakeClock()
    const rpc = []
    const replies = []
    const finals = []
    const notices = []
    let handler
    let phase = "idle"
    const voice = {
      on(_, fn) { handler = fn },
      dictation(input) {
        rpc.push({...input})
        if (input.action === "start") {
          const response = defer()
          replies.push(response)
          return response.promise
        }
        return Promise.resolve({ok: true})
      },
    }
    const sandbox = {
      voice, createStallGuard: fn => createStallGuard(fn, clock),
      ctx: {signal: {aborted: false}},
      setPhase: value => { phase = value }, setListening() {}, setModelLoading() {}, setDetail() {}, setTranscript() {},
      notify: (...args) => notices.push(args), cleanTranscript: text => text,
      currentDraftEditor: () => "editor", applyDraftTurn: (_, text, final) => { if (final) finals.push(text) },
      deliver: text => finals.push(text), liveDictation() {},
      live: {reset() {}}, pending: {clear() {}},
    }
    const slice = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)))
    const lifecycle = slice("  const START_STALL_MS", "  onCleanup(() => stall.dispose())")
    const stop = slice("  async function stopDictationTurn", "  function startDraftTurn")
    const start = slice("  async function startDictationTurn", "  function applyDraftTurn")
    const event = slice('  voice.on("dictation"', '  voice.on("speech"')
    const run = runInNewContext(stripTypeScriptTypes(`
      let activeDictation, draftTurn, dictationSession, previewOwner, previewDetached, dictationDisposed;
      ${lifecycle}${stop}${start}${event};
      ({
        start(id, draft) {
          const turn = {id, sessionID: draft ? undefined : "chat-A", stage: "starting", editor: "editor"};
          if (draft) draftTurn = turn;
          return startDictationTurn(turn);
        },
        stop() { return stopDictationTurn(activeDictation); },
        cancel() { abandonDictation("cancel", true); }
      });
    `), sandbox)
    const input = (turnID, phase, text) => handler({turnID, sessionID: draft ? undefined : "chat-A", phase, text})
    const first = run.start("first", draft)
    assert.equal(phase, "starting")
    await run.stop()
    assert.equal(phase, "transcribing")
    run.cancel()
    assert.equal(rpc.at(-1).action, "abandon")
    assert.equal(rpc.at(-1).turnID, "first")
    const second = run.start("second", draft)
    replies[0].resolve({ok: false, error: "late failure"})
    await first
    input("first", "ready", "stale")
    assert.equal(phase, "starting")
    assert.deepEqual(finals, [])
    clock.advance(119_999)
    input("second", "ready-model")
    clock.advance(1)
    assert.equal(phase, "idle")
    assert.equal(rpc.at(-1).turnID, "second")
    replies[1].resolve({ok: true})
    await second
    const third = run.start("third", draft)
    replies[2].resolve({ok: true})
    await third
    input("third", "listening")
    clock.advance(250_000)
    assert.equal(phase, "listening")
    await run.stop()
    clock.advance(89_999)
    for (const late of ["listening", "partial", "transcribing", "ready-model"]) input("third", late)
    assert.equal(phase, "transcribing")
    clock.advance(1)
    assert.equal(phase, "idle")
    assert.equal(rpc.at(-1).turnID, "third")
    assert.equal(clock.size, 0)
    assert.equal(notices.length, 3)
  }
})

test("replacement waits for exit, skips superseded auditions and carries UTF-8 + resume chunk", async () => {
  const t = fixture()
  await t.speak("first")
  const [first] = t.children
  const second = t.speak("second")
  const latest = t.speak("latest", 1, 2)
  await Promise.resolve()
  assert.equal(first.stopRequested, true)
  assert.equal(t.children.length, 1)
  first.line({ ok: true })
  assert.ok(!t.events.some(([, event]) => event.requestID === "first" && event.phase === "ready"))
  first.end()
  await Promise.all([second, latest])
  assert.equal(t.children.length, 2)
  assert.equal(t.children[1].text, "こんにちは")
  assert.deepEqual(Array.from(t.children[1].args.slice(-2)), ["--start-chunk", "2"])
  t.children[1].line({ event: "playing", chunk: 2 })
  assert.equal(t.events.at(-1)[1].chunk, 2)
  t.stop("first")
  t.stop("latest", 2)
  assert.equal(t.children[1].stopRequested, undefined)
  t.stop("latest")
  assert.equal(t.children[1].stopRequested, true)
  t.children[1].end()
  t.cleanup()
})

test("stopping a preview while its helper path resolves never starts a player", async () => {
  const path = defer()
  const t = fixture({ delayedPath: path.promise })
  const pending = t.speak("pending")
  await Promise.resolve()
  t.stop("pending")
  path.resolve()
  await pending
  assert.equal(t.children.length, 0)
  t.cleanup()
})

test("window close stops only the owned job and replacement notifies the old window", async () => {
  const t = fixture()
  await t.speak("left", 1)
  t.closeWindow({ id: 2 })
  assert.equal(t.children[0].stopRequested, undefined)
  const right = t.speak("right", 2)
  assert.equal(t.events.at(-1)[1].sessionID, "session-1")
  assert.equal(t.events.at(-1)[2], 1)
  t.children[0].end()
  await right
  t.closeWindow({ id: 2 })
  assert.equal(t.children[1].stopRequested, true)
  t.children[1].end()
  t.cleanup()
})

test("a speech request without a request id fails cleanly and emits no invalid event", async () => {
  const t = fixture()
  const before = t.events.length
  const result = await t.speak(undefined)
  assert.equal(result.ok, false)
  assert.match(result.error, /request id/i)
  assert.equal(t.events.length, before, "no schema-invalid speech event was emitted")
  assert.equal(t.children.length, 0)
  t.cleanup()
})

test("a whitespace-only request id is rejected before any shared state is touched", async () => {
  const t = fixture()
  const result = await t.speak("   ")
  assert.equal(result.ok, false)
  assert.match(result.error, /request id/i)
  assert.equal(t.children.length, 0)
  assert.equal(t.events.length, 0)
  t.cleanup()
})

test("superseding a job from another window emits a schema-valid ready for the old window", async () => {
  const t = fixture()
  await t.speak("first", 1)
  const second = t.speak("second", 2)
  await Promise.resolve()
  const ready = t.events.find(([, event]) => event.sessionID === "session-1" && event.phase === "ready")
  assert.ok(ready, "the old window is notified that its speech was superseded")
  assert.equal(ready[2], 1)
  assert.equal(ready[1].requestID, "first")
  t.children[0].end()
  await second
  for (const [, event] of t.events) {
    if (event.phase !== undefined) {
      assert.equal(typeof event.requestID, "string")
      assert.ok(event.requestID.length > 0)
    }
  }
  t.cleanup()
})
