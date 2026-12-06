import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import { basename, resolve } from "node:path"
import { test } from "node:test"
import { spawnSync as nodeSpawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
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

function fixture({
  delayedPath, clock, platform = "linux", realSpawn,
  sourceBuild, startupTrace, rejectVoiceRegistration = false,
} = {}) {
  const children = []
  const events = []
  const connections = []
  const kills = []
  const killers = []
  let handlers, closeWindow, cleanup, definition
  const module = { exports: {} }
  function spawn(exe, args, options) {
    assert.equal(options.windowsHide, true)
    if (realSpawn) {
      // Real processes: taskkill runs for real; the helper is a harmless fixture.
      if (exe === "taskkill") {
        kills.push(args[1])
        const killer = realSpawn.spawn(exe, args, options)
        killers.push(killer)
        return killer
      }
      const [runtime, ...prefix] = realSpawn.helper.endsWith(".py") ? pythonCommand() ?? ["no-supported-python"] : [process.execPath]
      // The sandboxed main passes an empty environment; real interpreters need
      // the basics (SYSTEMROOT, PATH), and the stand-ins need nothing else.
      const child = realSpawn.spawn(runtime, [...prefix, realSpawn.helper, realSpawn.pidFile, realSpawn.mode ?? "normal"],
        { ...options, env: { ...process.env, ...options.env } })
      // Recorded at spawn: a helper that exits at once may close before a test
      // gets to wait for it.
      child.closed = new Promise(resolve => child.once("close", resolve))
      child.args = args
      children.push(child)
      return child
    }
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
    // `kill` only for the real-process tests: main's group signal needs it.
    process: { platform, env: {}, ...(realSpawn ? { kill: process.kill.bind(process) } : {}) },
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
    if (sourceBuild !== undefined) sandbox.__VOICE_BUILD__ = sourceBuild
    Object.assign(sandbox, {
      Schema: schema, Ipc: {define: x => x}, spawn, spawnSync: () => ({status: 0}),
      connect, readFileSync: readFileSyncMock, readdirSync: () => [],
      join: (...parts) => parts.join("/"), hostEnv: () => ({}), hostPlatformName: () => platform,
      // Real group signals only for the real-process tests; fakes keep child.kill.
      hostKillGroup: (pid, signal) => {
        if (!realSpawn || platform === "win32") return false
        try { process.kill(-pid, signal); return true } catch { return false }
      },
      // Fakes have no real processes: their recorder is always gone.
      hostAlive: (pid, group = false) => {
        if (!realSpawn) return false
        try { process.kill(group ? -pid : pid, 0); return true } catch (error) { return error?.code === "EPERM" }
      },
    })
    const ipc = readFileSync(new URL("../src/ipc.ts", import.meta.url), "utf8")
    const progress = readFileSync(new URL("../src/speech_progress.ts", import.meta.url), "utf8").replace(/^export /gm, "")
    const main = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8")
    const ipcBody = ipc.slice(ipc.indexOf("export const Voice")).replace("export const Voice", "const Voice")
    const mainBody = main.slice(main.indexOf("type Kind")).replace(/export (?=(?:const|function) )/g, "")
    runInNewContext(`${stripTypeScriptTypes(ipcBody + "\n" + progress + "\n" + mainBody)}\nmodule.exports = {main};`, sandbox)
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
        if (rejectVoiceRegistration) throw new Error("fixture Voice registration failed")
        definition = ipc
        handlers = methods
        startupTrace?.push(["provide", ipc.id])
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
    log: { write(...entry) { startupTrace?.push(entry) } },
  })
  const caller = (window) => ({ window, signal: new AbortController().signal })
  return {
    children, events, closeWindow, cleanup, connections, kills, killers,
    dictate: (action, turnID, window = 1, sessionID = "chat-A", signal) => handlers.dictation(
      {action, turnID, sessionID}, signal ? {window, signal} : caller(window)),
    live: (action, turnID, window = 1, extra = {}) => handlers.dictation(
      {action, turnID, sessionID: "chat-A", conversation: true, ...extra}, caller(window)),
    status: () => handlers.status(),
    speak: (requestID, window = 1, startChunk = 0) => handlers.speak({
      requestID, sessionID: `session-${window}`, voice: "blend-sakura", text: "ã“ã‚“ã«ã¡ã¯", startChunk,
    }, caller(window)),
    speakBatch: (requestID, text, phrases) => handlers.speak({
      requestID, sessionID: "session-1", voice: "blend-sakura", text, phrases,
    }, caller(1)),
    stop: (requestID, window = 1) => handlers.stopSpeech({ requestID }, caller(window)),
  }
}

test("Desktop main logs its build and Live speech protocol after registering Voice", () => {
  const startupTrace = []
  const t = fixture({ startupTrace })
  try {
    assert.equal(startupTrace.length, 2, "one startup log follows Voice registration")
    const [, [, message]] = startupTrace
    const protocol = t.status().liveSpeechProtocol
    const build = sourceProbe ? "dev" : message.match(/build=(.+) liveSpeechProtocol=/)?.[1]
    assert.ok(build, "the startup marker includes the build identifier")
    assert.deepEqual(startupTrace, [
      ["provide", "tui-voice.voice"],
      ["info", `tui-voice Desktop main ready: build=${build} liveSpeechProtocol=${protocol}`],
    ])
    assert.equal(t.children.length, 0)
    assert.equal(t.connections.length, 0)
    assert.equal(t.events.length, 0)
  } finally {
    t.cleanup()
  }
})

test("Desktop main uses the injected build identifier", { skip: !sourceProbe }, () => {
  const startupTrace = []
  const t = fixture({ startupTrace, sourceBuild: "fixture-voice-build" })
  try {
    assert.deepEqual(startupTrace[1], [
      "info", `tui-voice Desktop main ready: build=fixture-voice-build liveSpeechProtocol=${t.status().liveSpeechProtocol}`,
    ])
  } finally {
    t.cleanup()
  }
})

test("Desktop main does not log readiness if Voice registration fails", () => {
  const startupTrace = []
  assert.throws(() => fixture({ startupTrace, rejectVoiceRegistration: true }), /fixture Voice registration failed/)
  assert.deepEqual(startupTrace, [])
})

const settleCapture = async () => { for (let count = 0; count < 10; count++) await Promise.resolve() }
const dictationEvents = t => t.events.filter(([name]) => name === "dictation").map(([, event, window]) => ({...event, window}))
const phases = t => dictationEvents(t).map(event => event.phase)

test("dictation lifecycle: late startup hands an accepted stop its original deadline", async () => {
  for (const proof of ["registered-posix", "registered-windows", "transcribing", "no-registration", "no-ack", "original-deadline"]) {
    const clock = fakeClock()
    const t = fixture({clock, platform: ["registered-windows", "no-ack"].includes(proof) ? "win32" : "linux"})
    try {
      // Plain dictation never claims Live.
      assert.deepEqual({...await t.dictate("start", "turn-late")}, {ok: true, phase: "starting"})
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

const liveEvents = t => t.events.filter(([name]) => name === "live").map(([, event, window]) => ({...event, window}))

test("live capture: conversation runs `listen` with a clamped silence and forwards only valid turn events", async () => {
  const t = fixture({platform: "win32"})
  try {
    // The read-only capability the window checks before Live starts anything.
    assert.equal(t.status().live, true)
    assert.equal(t.status().liveSpeechProtocol, 2)
    assert.equal(t.children.length, 0, "status reports capability without spawning a helper")
    const started = await t.live("start", "live-1", 1, {silence: 99, threshold: -40, gain: 3, mic: "Focusrite"})
    // The echo the window requires: a main without Live would omit it.
    // (Copied into this realm: main runs in its own vm context.)
    assert.deepEqual({...started}, {ok: true, phase: "starting", conversation: true})
    await settleCapture()
    const [child] = t.children
    assert.deepEqual([...child.args], ["fixture/voice_helper.py", "listen", "--threshold", "-40", "--gain", "3",
      "--silence", "5", "--fast-preview", "--mic", "Focusrite"])
    child.line({event: "starting", control: "fake-descriptor"})
    child.line({event: "listening", device: "Focusrite"})
    child.line({event: "speech_start", turn_id: 1})
    child.line({event: "partial", turn_id: 1, text: "what chan"})
    child.line({event: "speech_end", turn_id: 1, reason: "silence"})
    child.line({event: "turn", turn_id: 1, text: "What changed?"})
    child.line({event: "partial", turn_id: 0, text: "invalid id"})
    child.line({event: "turn", turn_id: 0, text: "invalid id"})
    child.line({event: "turn", turn_id: "2", text: "string id"})
    child.line({event: "partial", text: "not a live event"})
    assert.deepEqual(liveEvents(t), [
      {turnID: "live-1", event: "speech_start", turn_id: 1, window: 1},
      {turnID: "live-1", event: "partial", turn_id: 1, text: "what chan", window: 1},
      {turnID: "live-1", event: "speech_end", turn_id: 1, reason: "silence", window: 1},
      {turnID: "live-1", event: "turn", turn_id: 1, text: "What changed?", window: 1},
    ])
    assert.deepEqual(phases(t), ["listening"])
    assert.equal(t.status().listening, true)
    // OFF drains: the helper's final turn after the stop is still forwarded,
    // then its ok result ends the capture exactly once.
    await t.live("stop", "live-1")
    t.connections[0].emit("connect")
    t.connections[0].emit("data", "stopped\n")
    child.line({event: "turn", turn_id: 2, text: "last words"})
    child.line({ok: true, turns: 2})
    child.end()
    assert.equal(liveEvents(t).at(-1).text, "last words")
    assert.deepEqual(phases(t), ["listening", "ready"])
    assert.equal(t.status().listening, false)
  } finally { t.cleanup() }
})

test("live capture: manual dictation is unchanged and Live shares its single microphone reservation", async () => {
  const t = fixture()
  try {
    await t.dictate("start", "manual")
    await settleCapture()
    assert.equal(t.children[0].args[1], "dictate")
    assert.ok(!t.children[0].args.some(arg => ["--silence", "--partials", "--fast-preview"].includes(arg)))
    t.children[0].line({event: "speech_start", turn_id: 1})
    assert.deepEqual(liveEvents(t), [], "manual dictation never emits Live turns")
    const refused = await t.live("start", "live-while-dictating")
    assert.equal(refused.ok, false)
    assert.match(refused.error, /already active/)
    assert.equal(t.children.length, 1)
  } finally { t.cleanup() }
})

test("live capture: cancel (abandon) kills the helper tree at once and ignores its late turns", async () => {
  const t = fixture({platform: "win32"})
  try {
    await t.live("start", "live-cancel")
    await settleCapture()
    const [child] = t.children
    child.line({event: "starting", control: "fake-descriptor"})
    child.line({event: "listening"})
    const result = await t.live("abandon", "live-cancel")
    assert.equal(result.ok, true)
    assert.deepEqual(t.kills, [String(child.pid)], "taskkill /T on the helper tree")
    child.line({event: "turn", turn_id: 1, text: "too late"})
    assert.deepEqual(liveEvents(t), [])
    assert.equal(t.status().listening, false)
    // The abandon is acknowledged, but the recorder is not gone yet: status
    // keeps naming the turn, so a window cannot take the answer as "stopped".
    assert.equal(t.status().captureTurn, "live-cancel")
    t.killers[0].emit("close", 0)
    child.end(1)
    await settleCapture()
    assert.equal(t.status().captureTurn, undefined, "cleared only once the capture closed")
    // The reservation is free again only after the original child closed.
    assert.equal((await t.live("start", "live-next")).ok, true)
  } finally { t.cleanup() }
})

test("live capture: a crashed helper ends Live with its last stderr line as the error", async () => {
  const t = fixture()
  try {
    await t.live("start", "live-crash")
    await settleCapture()
    const [child] = t.children
    child.line({event: "starting"})
    child.line({event: "listening"})
    child.stderr.emit("data", "Traceback...\nRuntimeError: Live Voice needs the local ASR worker. Run: setup\n")
    child.end(1)
    const last = dictationEvents(t).at(-1)
    assert.equal(last.phase, "error")
    assert.match(last.detail, /Live Voice needs the local ASR worker/)
    assert.equal(t.status().listening, false)
  } finally { t.cleanup() }
})

// Real processes, no microphone. The recorder stand-in outlives its helper
// exactly as ffmpeg would, so these tests tell a real cleanup from a lucky one.
async function realCapture(mode, { python = false } = {}) {
  const { spawn: nodeSpawn } = await import("node:child_process")
  const { mkdtempSync, readFileSync: readText, rmSync, existsSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const dir = mkdtempSync(resolve(tmpdir(), "tui-voice-live-tree-"))
  const pidFile = resolve(dir, "grandchild.pid")
  const script = python ? "./fixtures/fake_listen_helper.py" : "./fixtures/fake_listen_helper.mjs"
  const t = fixture({platform: process.platform === "win32" ? "win32" : "linux", realSpawn: {
    spawn: nodeSpawn, pidFile, mode,
    helper: fileURLToPath(new URL(script, import.meta.url)),
  }})
  const wait = ms => new Promise(r => setTimeout(r, ms))
  await t.live("start", `live-${mode}`)
  await settleCapture()
  // "crash-early" reports the recorder only through a side file.
  const known = mode === "crash-early" ? `${pidFile}.early` : pidFile
  for (let i = 0; i < 100 && !existsSync(known); i++) await wait(50)
  const grandchild = Number(readText(known, "utf8"))
  // The run's unique temp folder name: it appears in the grandchild's command
  // line as a whole argument (both fixtures pass it last) and has no characters
  // a command line escapes. stopExact matches whole arguments only.
  const token = basename(dir)
  return {
    t, grandchild, token, child: t.children[0], wait,
    async cleanup() {
      t.cleanup()
      const result = grandchild ? await stopExact(grandchild, token) : "gone"
      rmSync(dir, {recursive: true, force: true})
      // Never signal an unproven process, but never hide one either: fail the test.
      if (result === "unverified") throw new Error(`cleanup could not verify recorder stand-in ${grandchild}; nothing was signalled`)
    },
  }
}
const liveProcess = pid => { try { process.kill(pid, 0); return true } catch (error) { return error?.code === "EPERM" } }

/**
 * The Python 3 command (an argv prefix) for the real-process fixtures and
 * cleanup, probed once and reused: `TUI_VOICE_PYTHON` if set, then `python` or
 * the `py -3` launcher on Windows, `python3` or `python` elsewhere (INSTALL.md).
 * Null when none runs Python 3; callers then refuse rather than guess.
 */
let probedPython
function pythonCommand() {
  if (probedPython !== undefined) return probedPython
  const candidates = [
    ...(process.env.TUI_VOICE_PYTHON ? [[process.env.TUI_VOICE_PYTHON]] : []),
    ...(process.platform === "win32" ? [["python"], ["py", "-3"]] : [["python3"], ["python"]]),
  ]
  probedPython = null
  for (const [exe, ...prefix] of candidates) {
    const probe = nodeSpawnSync(exe, [...prefix, "-c", "import sys; sys.exit(0 if sys.version_info[0] == 3 else 1)"],
      { windowsHide: true, stdio: "ignore", timeout: 15_000 })
    if (probe.status === 0) { probedPython = [exe, ...prefix]; break }
  }
  return probedPython
}

/**
 * Test cleanup for a real fixture process: never signal a bare PID. Once the
 * fixture ends its PID can name an unrelated process, so `fixtures/stop_exact.py`
 * pins one process (a Windows handle, a Linux pidfd), proves from its command
 * line that it carries `token`, and only then ends it through that reference.
 * An unprovable identity ("unverified") signals nothing. Returns the result.
 */
async function stopExact(pid, token) {
  const python = pythonCommand()
  // No supported interpreter: identity cannot be proved, so nothing is signalled.
  if (!python) return "unverified"
  const run = nodeSpawnSync(python[0], [...python.slice(1), fileURLToPath(new URL("./fixtures/stop_exact.py", import.meta.url)), String(pid), token], {
    encoding: "utf8", windowsHide: true, timeout: 30_000,
  })
  try { return JSON.parse(run.stdout.trim().split("\n").at(-1)).result } catch { return "unverified" }
}

test("stopExact ends only its own fixture and leaves a process without the token alone (real processes)", async () => {
  const { spawn: nodeSpawn } = await import("node:child_process")
  const token = `voice-test-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
  const start = mark => nodeSpawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", mark], {stdio: "ignore", windowsHide: true})
  const own = start(token)
  const stranger = start(`${token}-other`)
  const closed = child => new Promise(resolve => child.exitCode !== null || child.signalCode ? resolve() : child.once("exit", resolve))
  try {
    await new Promise(r => setTimeout(r, 300))
    // The stranger's argument contains the token as a substring only: not a match.
    assert.equal(await stopExact(stranger.pid, token), "gone", "a partial match is never treated as identity")
    assert.equal(await stopExact(stranger.pid, `${token}-absent`), "gone", "a process without the token is never ended")
    assert.equal(stranger.exitCode, null, "the stranger keeps running")
    assert.equal(await stopExact(own.pid, token), "killed")
    await closed(own)
    assert.equal(await stopExact(own.pid, token), "gone", "an ended fixture is reported, not re-signalled")
    // A process whose identity cannot be checked (Windows: the System process,
    // which refuses to be opened) is reported as unverified, never as gone.
    if (process.platform === "win32") assert.equal(await stopExact(4, token), "unverified")
  } finally {
    // Both are held as live ChildProcess objects here, so this is not a bare PID.
    own.kill(); stranger.kill()
  }
})

test("live capture: a helper that crashes never leaves its recorder running, and the test never cleans up for it (real processes)", async () => {
  // Windows: a Python stand-in using the real `voice_helper.start_recorder`, so
  // the OS job object ends the recorder. POSIX: main's group SIGKILL ends it.
  const r = await realCapture("crash", { python: process.platform === "win32" })
  try {
    await r.child.closed
    assert.ok(phases(r.t).includes("error"), "the crash is reported")
    for (let i = 0; i < 80 && liveProcess(r.grandchild); i++) await r.wait(50)
    assert.equal(liveProcess(r.grandchild), false, "the recorder ended with its crashed helper")
    // Main frees the microphone only once it has seen the recorder gone.
    let next
    for (let i = 0; i < 30; i++) {
      next = await r.t.live("start", `live-after-${i}`)
      if (next.ok) break
      await r.wait(100)
    }
    assert.equal(next.ok, true, "the microphone is free once the recorder is gone")
  } finally { await r.cleanup() }
})

test("live capture: a helper that dies right after starting its recorder, before reporting it, still leaves nothing running (real processes)", async () => {
  // The boundary the owner cannot see: no capture event ever arrives. Windows:
  // the helper was contained before the recorder existed, so the OS job ends
  // it. POSIX: main's group SIGKILL ends it. The test never kills it.
  const r = await realCapture("crash-early", { python: process.platform === "win32" })
  try {
    await r.child.closed
    for (let i = 0; i < 80 && liveProcess(r.grandchild); i++) await r.wait(50)
    assert.equal(liveProcess(r.grandchild), false, "the unreported recorder ended with its helper")
    let next
    for (let i = 0; i < 30; i++) {
      next = await r.t.live("start", `live-early-after-${i}`)
      if (next.ok) break
      await r.wait(100)
    }
    assert.equal(next.ok, true)
  } finally { await r.cleanup() }
})

test("live capture: while a recorder outlives its helper the microphone stays reserved (real processes)",
  {skip: process.platform !== "win32" && "the unbound-recorder case is Windows; POSIX ends the group itself"}, async () => {
  // A stand-in with no job binding at all (the Node fixture): main must keep
  // the reservation, refusing new captures, for as long as that recorder runs.
  const r = await realCapture("crash")
  try {
    await r.child.closed
    assert.ok(liveProcess(r.grandchild))
    await r.wait(3300)
    const refused = await r.t.live("start", "live-too-soon")
    assert.equal(refused.ok, false, "no new capture while the old recorder runs")
    assert.match(refused.error, /did not close/)
    // The surviving recorder must be ended by cleanup through its verified identity.
    assert.equal(await stopExact(r.grandchild, r.token), "killed", "cleanup ends the surviving recorder")
  } finally { await r.cleanup() }
})

test("live capture: a recorder that ignores SIGTERM is still ended before the microphone is freed (real processes)",
  {skip: process.platform === "win32" && "taskkill /F cannot be ignored; the stubborn case is POSIX"}, async () => {
  const r = await realCapture("stubborn")
  try {
    for (let i = 0; i < 100 && phases(r.t).at(-1) !== "listening"; i++) await r.wait(20)
    assert.equal((await r.t.live("abandon", "live-stubborn")).ok, true)
    await r.child.closed
    for (let i = 0; i < 60 && liveProcess(r.grandchild); i++) await r.wait(50)
    assert.equal(liveProcess(r.grandchild), false, "SIGTERM was ignored, the group SIGKILL ended it")
    assert.equal((await r.t.live("start", "live-after-stubborn")).ok, true)
  } finally { await r.cleanup() }
})

// Windows: main's `taskkill /PID <pid> /T /F`. POSIX (Linux, WSL, macOS): main
// spawns the helper as a process-group leader and signals the whole group.
test("live capture: abandon really ends the helper's whole process tree (real processes, no microphone)", async () => {
  const { spawn: nodeSpawn } = await import("node:child_process")
  const { mkdtempSync, readFileSync: readText, rmSync, existsSync } = await import("node:fs")
  const { tmpdir } = await import("node:os")
  const dir = mkdtempSync(resolve(tmpdir(), "tui-voice-live-tree-"))
  const pidFile = resolve(dir, "grandchild.pid")
  const alive = liveProcess
  const t = fixture({platform: process.platform === "win32" ? "win32" : "linux", realSpawn: {
    spawn: nodeSpawn, pidFile, helper: fileURLToPath(new URL("./fixtures/fake_listen_helper.mjs", import.meta.url)),
  }})
  let grandchild
  try {
    await t.live("start", "live-tree")
    await settleCapture()
    const [child] = t.children
    for (let i = 0; i < 100 && !existsSync(pidFile); i++) await new Promise(r => setTimeout(r, 50))
    grandchild = Number(readText(pidFile, "utf8"))
    assert.ok(alive(child.pid) && alive(grandchild), "helper and its grandchild are running")
    for (let i = 0; i < 100 && phases(t).at(-1) !== "listening"; i++) await new Promise(r => setTimeout(r, 20))
    assert.equal(phases(t).at(-1), "listening")
    assert.equal((await t.live("abandon", "live-tree")).ok, true)
    await new Promise(resolve => child.once("close", resolve))
    for (let i = 0; i < 100 && alive(grandchild); i++) await new Promise(r => setTimeout(r, 50))
    assert.equal(alive(child.pid), false, "helper exited")
    assert.equal(alive(grandchild), false, "no orphaned grandchild")
    assert.equal(t.status().listening, false)
  } finally {
    t.cleanup()
    // Never a bare PID: end the grandchild only once it is proven to be this run's.
    const result = grandchild ? await stopExact(grandchild, basename(dir)) : "gone"
    rmSync(dir, {recursive: true, force: true})
    if (result === "unverified") throw new Error(`cleanup could not verify grandchild ${grandchild}; nothing was signalled`)
  }
})

test("live capture: closing the window ends Live silently and kills the helper tree", async () => {
  const t = fixture({platform: "win32"})
  try {
    await t.live("start", "live-close", 2)
    await settleCapture()
    const [child] = t.children
    child.line({event: "starting", control: "fake-descriptor"})
    child.line({event: "listening"})
    t.closeWindow({id: 2})
    assert.deepEqual(t.kills, [String(child.pid)])
    child.line({event: "turn", turn_id: 1, text: "after close"})
    assert.deepEqual(liveEvents(t), [], "a closed window receives no Live turns")
    assert.equal(t.status().listening, false)
    t.killers[0].emit("close", 0)
    child.end(1)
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
  // 2026-12-04: a request replaced in the same window is ended exactly once by
  // the supersede itself (Live waits for every phrase's terminal event); the
  // replaced player's own late result must not add a second one.
  const firstReady = () => t.events.filter(([, event]) => event.requestID === "first" && event.phase === "ready").length
  assert.equal(firstReady(), 1)
  first.line({ ok: true })
  assert.equal(firstReady(), 1)
  first.end()
  await Promise.all([second, latest])
  assert.equal(t.children.length, 2)
  assert.equal(t.children[1].text, "ã“ã‚“ã«ã¡ã¯")
  assert.deepEqual(Array.from(t.children[1].args.slice(-2)), ["--start-chunk", "2"])
  t.children[1].line({ event: "playing", chunk: 2 })
  assert.equal(t.events.at(-1)[1].chunk, 2)
  // The chunk finished: the window re-arms its no-progress bound on this too.
  t.children[1].line({ event: "played", chunk: 2 })
  assert.equal(t.events.at(-1)[1].phase, "played")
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

test("speech progress relays a valid duration and completion to the owning window, not bad durations", async () => {
  const t = fixture()
  try {
    await t.speak("duration", 2)
    const player = t.children[0]
    player.line({ event: "playing", chunk: 0, seconds: 105.125 })
    assert.equal(t.events.at(-1)[0], "speech")
    assert.equal(t.events.at(-1)[2], 2)
    assert.equal(t.events.at(-1)[1].requestID, "duration")
    assert.equal(t.events.at(-1)[1].sessionID, "session-2")
    assert.equal(t.events.at(-1)[1].phase, "playing")
    assert.equal(t.events.at(-1)[1].seconds, 105.125)
    player.line({ event: "played", chunk: 0, seconds: 105.125 })
    assert.equal(t.events.at(-1)[1].phase, "played")
    assert.equal(t.events.at(-1)[1].chunk, 0)
    assert.equal(t.events.at(-1)[1].seconds, undefined)

    for (const [index, seconds] of [0, -1, "105", 300.001, 1e30, null].entries()) {
      player.line({ event: "playing", chunk: index + 1, seconds })
      assert.equal(t.events.at(-1)[1].chunk, index + 1)
      assert.equal(t.events.at(-1)[1].seconds, undefined)
    }
    player.stdout.emit("data", '{"event":"playing","chunk":7,"seconds":1e999}\n')
    assert.equal(t.events.at(-1)[1].chunk, 7)
    assert.equal(t.events.at(-1)[1].seconds, undefined)
    player.line({ event: "playing", chunk: -1, seconds: 4 })
    assert.equal(t.events.at(-1)[1].chunk, 7)
    player.end()
  } finally {
    t.cleanup()
  }
})

test("Desktop Live sends validated sentence boundaries to the helper argv and stdin", async () => {
  const t = fixture()
  try {
    const phrases = ["First sentence.", "Second sentence."]
    const text = phrases.join(" ")
    assert.equal((await t.speakBatch("batch", text, phrases)).ok, true)
    const player = t.children[0]
    assert.ok(player.args.includes("--stdin-phrases"))
    assert.ok(!player.args.includes("--stdin"))
    assert.deepEqual(JSON.parse(player.text), phrases)
    for (const bad of [[], ["", "Second sentence."], ["A", "wrong"], ["A", "B".repeat(700)]]) {
      assert.equal((await t.speakBatch("invalid", text, bad)).ok, false)
    }
    assert.equal(t.children.length, 1)
    assert.equal(player.stopRequested, undefined, "an invalid batch does not stop current speech")
    player.end()
    assert.equal((await t.speak("ordinary")).ok, true)
    assert.ok(t.children[1].args.includes("--stdin"))
    assert.ok(!t.children[1].args.includes("--stdin-phrases"))
    t.children[1].end()
  } finally {
    t.cleanup()
  }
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
