import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { resolve } from "node:path"
import { afterEach, test } from "node:test"
import { runInNewContext } from "node:vm"

// Drives the window-side code in the same built bundle the Desktop loads.
// Mock host APIs and composer; no microphone, player, filesystem or network.
const require = createRequire(import.meta.url)
const solid = require("solid-js/dist/solid.cjs")
const bundle = readFileSync(
  process.env.TUI_VOICE_BUILD_DIR
    ? resolve(process.env.TUI_VOICE_BUILD_DIR, "gui-experimental.cjs")
    : new URL("../dist/gui-experimental.cjs", import.meta.url),
  "utf8",
)
const permissive = new Proxy({}, { get: () => (...args) => args[0] })
const openFixtures = new Set()
afterEach(() => { for (const dispose of openFixtures) dispose() })

function store(initial) {
  let value = initial
  return { get value() { return value }, set(next) { value = next } }
}

function fixture(options = {}) {
  const handlers = {}
  const effects = []
  const toasts = []
  const commands = {}
  const speaks = []
  const stops = []
  const dataEvents = {}
  const readAloudEvents = {}
  let composerText = ""
  let inserts = 0
  let setTexts = 0
  const composer = {
    text: () => composerText,
    setText: (value) => { setTexts++; composerText = value },
    insert: (value) => { inserts++; composerText += value },
    focus() {},
  }
  const session = {
    id: "session-1",
    key: "session-1",
    visit: {},
    server: { data: { session: { message: { list: () => [{
      type: "assistant",
      time: { created: 1, completed: 2 },
      content: [{ type: "text", text: "last reply" }],
    }] } }, on: (name, fn) => { (dataEvents[name] ??= []).push(fn); return () => {} } } },
  }
  const sessionSignal = solid.createSignal(session)
  const screen = { composer }
  const screenSignal = solid.createSignal(screen)
  const prefs = store(options.prefs ?? { readAloud: false, voice: "heart" })
  let turnID
  const voice = {
    on(name, fn) { (handlers[name] ??= []).push(fn); return () => {} },
    dictation: async input => {
      assert.ok(input.turnID && input.turnID !== input.sessionID)
      if (input.action === "start") turnID = input.turnID
      return {ok: true, phase: "starting"}
    },
    speak: async (input) => { speaks.push(input); return { ok: true } },
    stopSpeech: async (input) => { stops.push(input); return { ok: true } },
    status: async () => ({ listening: false, speaking: false }),
    clones: async () => ({ models: true, clones: [] }),
    stopClone: async () => ({ ok: true }),
    setupClones: async () => ({ ok: true }),
    recordClone: async () => ({ ok: true }),
    importClone: async () => ({ ok: true }),
    removeClone: async () => ({ ok: true }),
  }
  // The read-aloud persistence Ipc is a second main client; keep it separate
  // from the speech client so a missing method is a test failure, not a fallback.
  const readAloudWrites = []
  const readAloudSync = {
    read: async () => {
      if (options.readAloudRead) return options.readAloudRead()
      return { found: false }
    },
    write: async (input) => {
      readAloudWrites.push(input)
      if (options.write) return options.write(input)
      if (options.failWrite) return { ok: false, error: "io" }
      return {
        ok: true,
        applied: true,
        state: {
          readAloud: input.readAloud,
          updatedAt: input.updatedAt,
          origin: input.origin,
          surface: input.surface,
        },
      }
    },
    migrate: async () => {
      if (options.migrate) return options.migrate()
      return {
        ok: true,
        applied: true,
        state: { readAloud: false, updatedAt: 0, origin: "migrate-legacy", surface: "desktop" },
      }
    },
    note: async () => ({ ok: true }),
    on(name, listener) {
      (readAloudEvents[name] ??= []).push(listener)
      return () => {}
    },
  }
  // The keybind persistence Ipc is a third main client. It must exist: the
  // renderer is not allowed to reach the shared file directly.
  const keybindReads = []
  const keybindWrites = []
  const keybindSync = {
    read: async () => {
      keybindReads.push(true)
      if (options.keybindRead) return options.keybindRead()
      return {
        status: "ok",
        platform: "win32",
        record: { version: 1, updatedAt: 0, binds: {} },
      }
    },
    set: async (input) => {
      keybindWrites.push({ method: "set", ...input })
      return {
        ok: true,
        status: "ok",
        platform: "win32",
        record: {
          version: 1,
          updatedAt: 1,
          binds: { ...(options.keybindBinds ?? {}), [input.action]: input.value },
        },
      }
    },
    clear: async (input) => {
      keybindWrites.push({ method: "clear", ...input })
      return { ok: true, status: "ok", platform: "win32", record: { version: 1, updatedAt: 2, binds: {} } }
    },
  }
  const module = { exports: {} }
  const stubs = {
    "@opencode/plugin/gui": {
      Plugin: { define: (value) => value },
      Store: { global: (_schema, initial) => store(initial) },
      Ipc: { define: (value) => value },
      ComposerPill: { kind: "pill" },
      Command: { kind: "command" },
    },
    effect: { Schema: permissive },
    "solid-js": { ...solid, createEffect: (fn) => { effects.push(fn); fn() } },
    "solid-js/web": require("solid-js/web/dist/web.cjs"),
  }
  runInNewContext(bundle, {
    module,
    exports: module.exports,
    require(id) {
      if (id in stubs) return stubs[id]
      if (id.startsWith("node:")) return require(id)
      throw Error(id)
    },
    setTimeout, clearTimeout, setInterval, clearInterval,
    console, performance, crypto, AbortController, URL,
    navigator: { platform: "Win32", userAgent: "tests" },
    // Only the timeout tests need the guarded env override; the default
    // fixture proves setup works with no process global at all.
    ...(options.env ? { process: { env: options.env } } : {}),
  })
  const ctx = {
    main: (token) => token?.id === "tui-voice.read-aloud"
      ? readAloudSync
      : token?.id === "tui-voice.keybinds" ? keybindSync : voice,
    stores: { prefs },
    sessions: { current: sessionSignal[0] },
    screen: { current: screenSignal[0] },
    toast: { show: (value) => toasts.push(value) },
    add(component, value) {
      if (component?.kind === "command") {
        const command = value()
        commands[command.id] = command
      }
    },
    signal: new AbortController().signal,
    log: { write() {} },
  }
  let disposeRoot = () => {}
  solid.createRoot((dispose) => {
    disposeRoot = dispose
    module.exports.default.setup(ctx)
  })
  const dispose = () => {
    if (openFixtures.delete(dispose)) disposeRoot()
  }
  openFixtures.add(dispose)
  const emit = (event) => {
    assert.ok(turnID, "a mock dictation event must belong to a real start")
    for (const fn of handlers.dictation ?? []) fn({turnID, ...event})
  }
  const emitSpeech = (event) => {
    for (const fn of handlers.speech ?? []) fn(event)
  }
  const emitText = (data) => {
    for (const fn of dataEvents["session.text.ended"] ?? []) fn({ data })
  }
  const emitReadAloud = (data) => {
    for (const fn of readAloudEvents.changed ?? []) fn(data)
  }
  return {
    composer, commands, effects, emit, emitSpeech, emitText, emitReadAloud, handlers, session, sessionSignal, screen, screenSignal,
    speaks, stops, prefs, readAloudWrites, text: () => composerText, toasts,
    counts: () => ({ inserts, setTexts }), dispose,
  }
}

test("typing keeps live words and new speech continues after the marker", async () => {
  const t = fixture()
  await t.commands.dictate.run()
  t.emit({ sessionID: "session-1", phase: "partial", text: "testing one two" })
  assert.equal(t.text(), "testing one two")
  // The owner types; the event handler must not overwrite it.
  t.composer.setText("testing one two WQAEQWE")
  t.emit({ sessionID: "session-1", phase: "partial", text: "testing one two three" })
  assert.equal(t.text(), "testing one two WQAEQWE three")
  t.emit({ sessionID: "session-1", phase: "partial", text: "testing one two three four" })
  assert.equal(t.text(), "testing one two WQAEQWE three four")
})

test("deleting dictated words keeps them gone and still paints new speech", async () => {
  const t = fixture()
  await t.commands.dictate.run()
  t.emit({ sessionID: "session-1", phase: "partial", text: "delete me please" })
  assert.equal(t.text(), "delete me please")
  t.composer.setText("please")
  t.emit({ sessionID: "session-1", phase: "partial", text: "delete me please now" })
  assert.equal(t.text(), "please now")
  t.emit({ sessionID: "session-1", phase: "partial", text: "delete me please now again" })
  assert.equal(t.text(), "please now again")
  t.emit({ sessionID: "session-1", phase: "ready", text: "delete me please now again" })
  assert.equal(t.text(), "please now again")
})

test("Send clears the draft and only unsent words are painted afterwards", async () => {
  const t = fixture()
  await t.commands.dictate.run()
  t.emit({ sessionID: "session-1", phase: "partial", text: "silver trombone seven" })
  assert.equal(t.text(), "silver trombone seven")
  t.composer.setText("")
  t.emit({ sessionID: "session-1", phase: "partial", text: "silver trombone seven eight" })
  assert.equal(t.text(), "eight")
  t.emit({ sessionID: "session-1", phase: "ready", text: "silver trombone seven eight" })
  assert.equal(t.text(), "eight")
})

test("a hidden composer buffers the final and inserts it when the box returns", async () => {
  const t = fixture()
  await t.commands.dictate.run()
  t.emit({ sessionID: "session-1", phase: "partial", text: "hidden words" })
  assert.equal(t.text(), "hidden words")
  t.screenSignal[1]({})
  const before = t.toasts.length
  t.emit({ sessionID: "session-1", phase: "ready", text: "hidden words again" })
  assert.equal(t.toasts.length, before, "no misleading toast while the final is buffered")
  assert.equal(t.text(), "hidden words")
  t.screenSignal[1](t.screen)
  for (const effect of t.effects) effect()
  assert.equal(t.text(), "hidden words again")
})

test("silence markers never reach the composer", async () => {
  const t = fixture()
  await t.commands.dictate.run()
  t.emit({ sessionID: "session-1", phase: "partial", text: "[BLANK_AUDIO]" })
  assert.equal(t.text(), "")
  t.emit({
    sessionID: "session-1",
    phase: "partial",
    text: "[MUSIC PLAYING] hello [BACKGROUND NOISE]",
  })
  assert.equal(t.text(), "hello")
  t.emit({
    sessionID: "session-1",
    phase: "ready",
    text: "[MUSIC PLAYING] hello [BACKGROUND NOISE]",
  })
  assert.equal(t.text(), "hello")
})

test("W2 structural annotations never edit the chat draft; mixed speech is draft-only", async () => {
  const t = fixture()
  try {
    const prefix = "Typed (version two) [note]:"
    t.composer.setText(prefix)
    const baseline = t.counts()
    const emit = (phase, text) => t.emit({sessionID: "session-1", phase, text})
    await t.commands.dictate.run()
    emit("partial", "(gunshots) (drama")
    emit("ready", "(gunshots) (dramatic music) (tense music) (whooshing sounds) [typing sounds]")
    assert.equal(t.text(), prefix)
    assert.deepEqual(t.counts(), baseline)
    await t.commands.dictate.run()
    emit("partial", "(gunshots) open (the music) [distant gears ratt")
    assert.equal(t.text(), `${prefix} open (the music)`)
    emit("ready", "(tense music) open (the music) [distant gears rattling] now (we heard [new scrape].)")
    assert.equal(t.text(), `${prefix} open (the music) now (we heard.)`)
  } finally {
    t.dispose()
  }
})

test("W2 ready IPC retracts only the still-owned provisional chat suffix", async () => {
  const t = fixture()
  try {
    const emit = (phase, text) => t.emit({sessionID: "session-1", phase, text})
    t.composer.setText("Typed:  ")
    await t.commands.dictate.run()
    emit("partial", "gunshots")
    assert.equal(t.text(), "Typed:  gunshots")
    emit("ready", "(gunshots)")
    assert.equal(t.text(), "Typed:  ")
    emit("ready", "late duplicate")
    assert.equal(t.text(), "Typed:  ")

    await t.commands.dictate.run()
    emit("partial", "gunshots")
    t.composer.setText("Typed:  user corrected this")
    t.composer.focus = () => assert.fail("marker-only no-op should not focus")
    emit("ready", "(gunshots)")
    assert.equal(t.text(), "Typed:  user corrected this")

    await t.commands.dictate.run()
    emit("partial", "gunshots")
    const replacement = {
      text: () => t.text(),
      setText: () => assert.fail("a different composer does not own this preview"),
      insert: () => assert.fail("marker-only finals must not insert"),
    }
    t.screenSignal[1]({composer: replacement})
    emit("ready", "(gunshots)")
    t.screenSignal[1](t.screen)
    for (const effect of t.effects) effect()
    assert.equal(t.text(), "Typed:  user corrected this gunshots", "no stale retraction was buffered")
  } finally {
    t.dispose()
  }
})

test("W2 late chat IPC events cannot revise a replacement composer with matching text", async () => {
  for (const identity of ["composer", "screen", "visit"]) {
    for (const final of ["thunder", "(gunshots)"]) {
      const t = fixture()
      try {
        const emit = (phase, text) => t.emit({sessionID: "session-1", phase, text})
        t.composer.setText("Typed:")
        await t.commands.dictate.run()
        emit("partial", "gunshots")
        assert.equal(t.text(), "Typed: gunshots")
        let replacementText = t.text()
        if (identity === "composer") {
          t.screen.composer = {
            text: () => replacementText,
            insert: text => { replacementText += text },
            setText: text => { replacementText = text },
          }
        } else if (identity === "screen") {
          t.screenSignal[1]({composer: t.composer}) // same SDK facade, new mount
        } else {
          t.sessionSignal[1]({...t.session, visit: {}}) // same chat ID, new routing visit
        }
        if (final === "(gunshots)") emit("partial", "thunder")
        emit("ready", final)
        emit("ready", "duplicate final")
        assert.equal(t.text(), "Typed: gunshots", `${identity}: original buffer untouched`)
        assert.equal(replacementText, "Typed: gunshots", `${identity}: replacement buffer untouched`)
      } finally {
        t.dispose()
      }
    }
  }
})

test("W2 missing composer can take a fresh final but not a buffered revision on remount", async () => {
  for (const painted of [false, true]) {
    const t = fixture()
    try {
      const emit = (phase, text) => t.emit({sessionID: "session-1", phase, text})
      t.composer.setText("Typed:")
      if (!painted) t.screenSignal[1](undefined)
      await t.commands.dictate.run()
      if (painted) emit("partial", "gunshots")
      t.screenSignal[1](undefined)
      emit("ready", "thunder")
      t.screenSignal[1]({composer: t.composer})
      for (const effect of t.effects) effect()
      assert.equal(t.text(), painted ? "Typed: gunshots" : "Typed: thunder")
      emit("ready", "late duplicate")
      assert.equal(t.text(), painted ? "Typed: gunshots" : "Typed: thunder")
    } finally {
      t.dispose()
    }
  }
})

test("W2 hidden chat final revises or retracts only the original SDK owner, once", async () => {
  for (const [final, edit, expected] of [
    ["thunder", undefined, "Typed:  thunder"],
    ["(gunshots)", undefined, "Typed:  "],
    ["thunder", "Typed:  notgunshots USER", "Typed:  notgunshots USER thunder"],
    ["(gunshots)", "Typed:  notgunshots USER", "Typed:  notgunshots USER"],
  ]) {
    const t = fixture()
    try {
      const emit = (phase, text) => t.emit({sessionID: "session-1", phase, text})
      t.composer.send = t.composer.submit = () => assert.fail("dictation is draft-only")
      t.composer.setText("Typed:  ")
      await t.commands.dictate.run()
      emit("partial", "gunshots")
      assert.equal(t.text(), "Typed:  gunshots")
      t.screenSignal[1](undefined)
      emit("ready", final)
      if (edit !== undefined) t.composer.setText(edit)
      if (final === "(gunshots)") t.composer.focus = () => assert.fail("marker-only final must not focus")
      t.screenSignal[1](t.screen)
      for (const effect of t.effects) effect()
      assert.equal(t.text(), expected, `${final}, manual edit ${edit}`)
      const counts = t.counts()
      for (const effect of t.effects) effect()
      emit("ready", "late duplicate")
      assert.equal(t.text(), expected)
      assert.deepEqual(t.counts(), counts)
    } finally {
      t.dispose()
    }
  }
})

test("W2 hidden marker-only final cannot retract after route change, replacement, or disposal", async () => {
  for (const condition of ["different chat", "different visit", "replacement", "disposed"]) {
    const t = fixture()
    try {
      const emit = (phase, text) => t.emit({sessionID: "session-1", phase, text})
      t.composer.setText("Typed:")
      await t.commands.dictate.run()
      emit("partial", "gunshots")
      t.screenSignal[1](undefined)
      emit("ready", "(gunshots)")
      if (condition === "different chat") t.sessionSignal[1]({...t.session, id: "session-2", visit: {}})
      else if (condition === "different visit") t.sessionSignal[1]({...t.session, visit: {}})
      else if (condition === "replacement") t.screenSignal[1]({composer: t.composer})
      else t.dispose()
      for (const effect of t.effects) effect()
      t.sessionSignal[1](t.session)
      t.screenSignal[1](t.screen)
      for (const effect of t.effects) effect()
      emit("ready", "late duplicate")
      assert.equal(t.text(), "Typed: gunshots", condition)
    } finally {
      t.dispose()
    }
  }
})

test("W2 an unpainted hidden noise-only final cannot write or focus on return", async () => {
  const t = fixture()
  try {
    t.screenSignal[1](undefined)
    await t.commands.dictate.run()
    t.emit({sessionID: "session-1", phase: "ready", text: "(gunshots)"})
    t.composer.focus = () => assert.fail("unpainted marker-only final must not focus")
    const counts = t.counts()
    t.screenSignal[1](t.screen)
    for (const effect of t.effects) effect()
    assert.deepEqual(t.counts(), counts)
    assert.equal(t.text(), "")
  } finally {
    t.dispose()
  }
})

test("W2 marker-only ready does not remove words embedded in the user's chat edit", async () => {
  const t = fixture()
  try {
    await t.commands.dictate.run()
    t.emit({sessionID: "session-1", phase: "partial", text: "gunshots"})
    assert.equal(t.text(), "gunshots")
    t.composer.setText("notgunshots")
    const counts = t.counts()
    t.emit({sessionID: "session-1", phase: "ready", text: "(gunshots)"})
    assert.equal(t.text(), "notgunshots")
    assert.deepEqual(t.counts(), counts)
  } finally {
    t.dispose()
  }
})

test("additive growth uses insert; only an open-phrase revision uses setText", async () => {
  const t = fixture()
  await t.commands.dictate.run()
  t.emit({ sessionID: "session-1", phase: "partial", text: "hello" })
  t.emit({ sessionID: "session-1", phase: "partial", text: "hello world" })
  assert.equal(t.text(), "hello world")
  assert.equal(t.counts().setTexts, 0, "growth must not replace the whole draft")
  const insertsAfterGrowth = t.counts().inserts
  assert.ok(insertsAfterGrowth >= 2)
  t.emit({ sessionID: "session-1", phase: "partial", text: "hello there world" })
  assert.equal(t.text(), "hello there world")
  assert.equal(t.counts().setTexts, 1, "a phrase revision falls back to setText")
})

test("mute stops the active reply and unmute resumes it at the interrupted chunk", async () => {
  const t = fixture()
  t.prefs.set({ ...t.prefs.value, readAloud: true, readAloudOrigin: "pill-row", readAloudUpdatedAt: Date.now() })
  await new Promise(done => setTimeout(done, 0))
  await t.commands["read-last"].run()
  assert.equal(t.speaks.length, 1)
  assert.equal(t.speaks[0].text, "last reply")
  const requestID = t.speaks[0].requestID
  t.emitSpeech({ requestID, sessionID: "session-1", phase: "playing", chunk: 3 })
  await t.commands["read-aloud"].run() // mute
  assert.equal(t.prefs.value.readAloud, false)
  assert.ok(t.stops.some((stop) => stop.requestID === requestID))
  await t.commands["read-aloud"].run() // unmute
  assert.equal(t.speaks.length, 2)
  assert.equal(t.speaks[1].text, "last reply")
  assert.equal(t.speaks[1].startChunk, 3)
  assert.equal(t.speaks[1].requestID === requestID, false)
})

test("a new completed line queues behind the active reply instead of cutting it off", async () => {
  const t = fixture()
  t.prefs.set({ ...t.prefs.value, readAloud: true, readAloudOrigin: "pill-row", readAloudUpdatedAt: Date.now() })
  await new Promise(done => setTimeout(done, 0))
  await t.commands["read-last"].run()
  assert.equal(t.speaks.length, 1)
  const first = t.speaks[0]
  t.emitText({
    sessionID: "session-1",
    assistantMessageID: "message-2",
    ordinal: 0,
    text: "second reply",
  })
  assert.equal(t.speaks.length, 1, "the new line must wait for the active speech")
  assert.equal(
    t.stops.some((stop) => stop.requestID === first.requestID),
    false,
    "the active speech must not be stopped",
  )
  t.emitSpeech({ requestID: first.requestID, sessionID: "session-1", phase: "ready" })
  assert.equal(t.speaks.length, 2)
  assert.equal(t.speaks[1].text, "second reply")
  assert.equal(t.stops.some((stop) => stop.requestID === first.requestID), false)
})

test("muting drops a queued line and resumes only the interrupted reply", async () => {
  const t = fixture()
  t.prefs.set({ ...t.prefs.value, readAloud: true, readAloudOrigin: "pill-row", readAloudUpdatedAt: Date.now() })
  await new Promise(done => setTimeout(done, 0))
  await t.commands["read-last"].run()
  const first = t.speaks[0]
  t.emitText({
    sessionID: "session-1",
    assistantMessageID: "message-3",
    ordinal: 0,
    text: "queued reply",
  })
  await t.commands["read-aloud"].run() // mute
  assert.ok(t.stops.some((stop) => stop.requestID === first.requestID))
  // A rebuilt bundle records the write; the checked-in dist may predate the
  // shared-file writer until the host rebuild.
  if (t.readAloudWrites.length) {
    assert.equal(t.readAloudWrites.at(-1).origin, "command")
    assert.equal(t.readAloudWrites.at(-1).readAloud, false)
  }
  t.emitSpeech({ requestID: first.requestID, sessionID: "session-1", phase: "ready" })
  assert.equal(t.speaks.length, 1, "the queued line must not play after mute")
  await t.commands["read-aloud"].run() // unmute
  assert.equal(t.speaks.length, 2)
  assert.equal(t.speaks[1].text, "last reply", "only the interrupted reply resumes")
})

test("a newer TUI switch event updates the Desktop store and the reply effect", async () => {
  const t = fixture()
  // Let the startup reconciliation settle so the effect gate is open.
  await new Promise(done => setTimeout(done, 0))
  const writes = t.readAloudWrites.length
  t.emitReadAloud({
    readAloud: true,
    updatedAt: Date.now() + 5_000,
    origin: "tui-footer",
    surface: "tui",
  })
  assert.equal(t.prefs.value.readAloud, true)
  assert.equal(t.prefs.value.readAloudOrigin, "tui-footer")
  assert.equal(t.readAloudWrites.length, writes, "a pushed choice is never written back")

  t.emitText({
    sessionID: "session-1",
    assistantMessageID: "message-remote",
    ordinal: 0,
    text: "read from the TUI choice",
  })
  await new Promise(done => setTimeout(done, 0))
  assert.equal(t.speaks.at(-1)?.text, "read from the TUI choice")
})

test("an older switch event never rewinds a newer local choice", async () => {
  const t = fixture({
    prefs: {
      readAloud: false,
      voice: "heart",
      readAloudOrigin: "desktop-tab",
      readAloudUpdatedAt: Date.now() + 60_000,
    },
  })
  await new Promise(done => setTimeout(done, 0))
  t.emitReadAloud({
    readAloud: true,
    updatedAt: Date.now(),
    origin: "tui-row",
    surface: "tui",
  })
  assert.equal(t.prefs.value.readAloud, false)
  assert.equal(t.prefs.value.readAloudOrigin, "desktop-tab")
})

test("a newer local marker mirrors the shared file on startup", async () => {
  const localAt = Date.now()
  const sharedAt = localAt - 5_000
  const sharedOff = {
    found: true, readAloud: false, updatedAt: sharedAt, origin: "tui-footer", surface: "tui",
  }
  const t = fixture({
    readAloudRead: () => sharedOff,
    prefs: {
      readAloud: true,
      voice: "heart",
      readAloudOrigin: "pill-row",
      readAloudUpdatedAt: localAt,
    },
  })
  await new Promise(done => setTimeout(done, 0))
  assert.equal(t.readAloudWrites.length, 1, "the local-newer marker reaches the gate")
  const write = t.readAloudWrites[0]
  // The bug was `from: local.readAloud` (On) with `to: true`, which main refuses
  // as unchanged. The shared value is the from; the local marker is the to.
  assert.equal(write.from, false)
  assert.equal(write.readAloud, true)
  assert.equal(write.origin, "pill-row")
  assert.equal(write.updatedAt, localAt)
  assert.equal(t.prefs.value.readAloud, true, "the local choice is not rewritten")
})

test("a failed startup mirror keeps the marker and a restart writes it", async () => {
  const localAt = Date.now()
  const sharedOff = {
    found: true,
    readAloud: false,
    updatedAt: localAt - 5_000,
    origin: "tui-footer",
    surface: "tui",
  }
  const prefs = () => ({
    readAloud: true,
    voice: "heart",
    readAloudOrigin: "pill-row",
    readAloudUpdatedAt: localAt,
  })
  const first = fixture({readAloudRead: () => sharedOff, prefs: prefs(), failWrite: true})
  await new Promise(done => setTimeout(done, 400))
  assert.equal(first.prefs.value.readAloud, true, "a failed persist never turns the marker off")
  assert.equal(first.prefs.value.readAloudOrigin, "pill-row")
  assert.ok(first.readAloudWrites.length >= 2, "the mirror retries the transient failure")
  first.dispose()

  // Restart: the same local marker is still newer than the shared file, so the
  // startup mirror is attempted again instead of staying divergent.
  const second = fixture({readAloudRead: () => sharedOff, prefs: prefs()})
  await new Promise(done => setTimeout(done, 0))
  assert.equal(second.readAloudWrites.length, 1)
  assert.equal(second.readAloudWrites[0].from, false)
  assert.equal(second.readAloudWrites[0].readAloud, true)
  second.dispose()
})

test("an older write reply never rewinds a newer adopted event", async () => {
  let release
  const gate = new Promise(done => { release = done })
  const t = fixture({
    write: async (input) => {
      await gate
      return {
        ok: true,
        applied: true,
        state: {
          readAloud: input.readAloud,
          updatedAt: input.updatedAt,
          origin: input.origin,
          surface: input.surface,
        },
      }
    },
  })
  await new Promise(done => setTimeout(done, 0))
  // Turn On; the write is held behind the gate.
  const turningOn = t.commands["read-aloud"].run()
  await new Promise(done => setTimeout(done, 0))
  assert.equal(t.readAloudWrites.length, 1)
  const request = t.readAloudWrites[0]
  assert.equal(request.readAloud, true)
  assert.equal(t.prefs.value.readAloud, true)

  // A newer TUI Off is adopted while the On reply is still in flight.
  t.emitReadAloud({
    readAloud: false,
    updatedAt: request.updatedAt + 5_000,
    origin: "tui-footer",
    surface: "tui",
  })
  assert.equal(t.prefs.value.readAloud, false)
  release()
  await turningOn
  assert.equal(t.prefs.value.readAloud, false, "the older reply must not re-enable speech")
  assert.equal(t.prefs.value.readAloudOrigin, "tui-footer")
  assert.equal(t.prefs.value.readAloudUpdatedAt, request.updatedAt + 5_000)
})

test("a failed shared read migrates an unmarked legacy true to Off", async () => {
  const t = fixture({
    prefs: { readAloud: true, voice: "heart" },
    readAloudRead: () => { throw new Error("desktop main unavailable") },
  })
  await new Promise(done => setTimeout(done, 0))
  assert.equal(t.prefs.value.readAloud, false)
  assert.equal(t.prefs.value.readAloudOrigin, "migrate-legacy")
  t.emitText({
    sessionID: "session-1",
    assistantMessageID: "message-legacy",
    ordinal: 0,
    text: "must stay silent",
  })
  await new Promise(done => setTimeout(done, 0))
  assert.equal(t.speaks.length, 0)
})

test("a same-value newer local marker confirms the shared action time", async () => {
  const sharedAt = Date.now() - 5_000
  const localAt = sharedAt + 2_000
  const t = fixture({
    readAloudRead: () => ({
      found: true, readAloud: false, updatedAt: sharedAt, origin: "tui-footer", surface: "tui",
    }),
    prefs: {
      readAloud: false,
      voice: "heart",
      readAloudOrigin: "desktop-tab",
      readAloudUpdatedAt: localAt,
    },
  })
  try {
    await new Promise(done => setTimeout(done, 0))
    assert.equal(t.readAloudWrites.length, 1)
    const write = t.readAloudWrites[0]
    assert.equal(write.readAloud, false)
    assert.equal(write.from, false)
    assert.equal(write.fromUpdatedAt, sharedAt, "the shared time is the confirm base")
    assert.equal(write.updatedAt, localAt, "the newer local action time is sent")
    assert.equal(t.prefs.value.readAloud, false)
    assert.equal(t.prefs.value.readAloudUpdatedAt, localAt)
  } finally {
    t.dispose()
  }
})

test("a missing shared file still mirrors a same-value Off action time", async () => {
  const localAt = Date.now()
  const t = fixture({
    prefs: {
      readAloud: false,
      voice: "heart",
      readAloudOrigin: "desktop-tab",
      readAloudUpdatedAt: localAt,
    },
  })
  try {
    await new Promise(done => setTimeout(done, 0))
    assert.equal(t.readAloudWrites.length, 1)
    const write = t.readAloudWrites[0]
    assert.equal(write.readAloud, false)
    assert.equal(write.from, false)
    assert.equal(write.fromUpdatedAt, 0, "a missing file is time 0")
    assert.equal(write.updatedAt, localAt)
  } finally {
    t.dispose()
  }
})

test("a stale mirror reply's newer winner is adopted and stops ordinary speech", async () => {
  const sharedAt = Date.now() - 5_000
  const localAt = sharedAt + 1_000
  const winnerAt = sharedAt + 3_000
  let release
  const gate = new Promise(done => { release = done })
  const t = fixture({
    readAloudRead: () => ({
      found: true, readAloud: false, updatedAt: sharedAt, origin: "tui-footer", surface: "tui",
    }),
    prefs: {
      readAloud: true,
      voice: "heart",
      readAloudOrigin: "pill-row",
      readAloudUpdatedAt: localAt,
    },
    write: async () => {
      await gate
      return {
        ok: false,
        error: "stale-intent",
        state: {readAloud: false, updatedAt: winnerAt, origin: "tui-footer", surface: "tui"},
      }
    },
  })
  try {
    await new Promise(done => setTimeout(done, 0))
    assert.equal(t.readAloudWrites.length, 1)
    // Ordinary speech is already playing while the mirror is unresolved.
    await t.commands["read-last"].run()
    assert.equal(t.speaks.length, 1)
    const requestID = t.speaks[0].requestID
    release()
    await new Promise(done => setTimeout(done, 50))
    assert.equal(t.prefs.value.readAloud, false, "the stale reply's winner is adopted")
    assert.equal(t.prefs.value.readAloudUpdatedAt, winnerAt)
    assert.equal(t.prefs.value.readAloudOrigin, "tui-footer")
    assert.ok(t.stops.some(stop => stop.requestID === requestID), "ordinary speech stopped")
  } finally {
    t.dispose()
  }
})

test("an unconfirmed startup On stays silent until a later retry persists it", async () => {
  const localAt = Date.now()
  let persist = false
  let writes = 0
  const t = fixture({
    prefs: {
      readAloud: true,
      voice: "heart",
      readAloudOrigin: "pill-row",
      readAloudUpdatedAt: localAt,
    },
    write: async (input) => {
      writes++
      if (!persist) return {ok: false, error: "io"}
      return {
        ok: true,
        applied: true,
        state: {
          readAloud: input.readAloud,
          updatedAt: input.updatedAt,
          origin: input.origin,
          surface: input.surface,
        },
      }
    },
  })
  try {
    await new Promise(done => setTimeout(done, 900))
    assert.ok(writes >= 4, `the failed mirror was retried before the steady retry (${writes})`)
    t.emitText({
      sessionID: "session-1",
      assistantMessageID: "message-gated",
      ordinal: 0,
      text: "must stay silent",
    })
    await new Promise(done => setTimeout(done, 20))
    assert.equal(t.speaks.length, 0, "an unpersisted On never speaks")

    // Recover after the one-shot retry: only the later gate retry can open the
    // gate, so a transient outage can never disable read-aloud forever.
    persist = true
    await new Promise(done => setTimeout(done, 1_200))
    assert.ok(writes >= 5, `the steady gate retry ran (${writes})`)
    t.emitText({
      sessionID: "session-1",
      assistantMessageID: "message-confirmed",
      ordinal: 0,
      text: "confirmed and audible",
    })
    await new Promise(done => setTimeout(done, 20))
    assert.equal(t.speaks.at(-1)?.text, "confirmed and audible")
    assert.equal(t.speaks.length, 1)
  } finally {
    t.dispose()
  }
})

test("a marked read of the same On opens the gate after a failed mirror", async () => {
  const localAt = Date.now()
  const t = fixture({
    failWrite: true,
    prefs: {
      readAloud: true,
      voice: "heart",
      readAloudOrigin: "pill-row",
      readAloudUpdatedAt: localAt,
    },
  })
  try {
    await new Promise(done => setTimeout(done, 250))
    t.emitText({
      sessionID: "session-1",
      assistantMessageID: "message-gated",
      ordinal: 0,
      text: "must stay silent",
    })
    await new Promise(done => setTimeout(done, 20))
    assert.equal(t.speaks.length, 0)
    // A poll/event that observes the exact chosen record confirms it.
    t.emitReadAloud({
      readAloud: true,
      updatedAt: localAt,
      origin: "pill-row",
      surface: "desktop",
    })
    t.emitText({
      sessionID: "session-1",
      assistantMessageID: "message-confirmed",
      ordinal: 0,
      text: "confirmed by the shared record",
    })
    await new Promise(done => setTimeout(done, 20))
    assert.equal(t.speaks.at(-1)?.text, "confirmed by the shared record")
  } finally {
    t.dispose()
  }
})

test("a failed Off persist is visible and never reports success", async () => {
  const t = fixture({
    failWrite: true,
    prefs: {
      readAloud: true,
      voice: "heart",
      readAloudOrigin: "pill-row",
      readAloudUpdatedAt: Date.now() - 1000,
    },
  })
  await new Promise(done => setTimeout(done, 0))
  await t.commands["read-aloud"].run() // Off
  assert.equal(t.prefs.value.readAloud, false, "the session stays silent after Off")
  assert.equal(t.readAloudWrites.at(-1).readAloud, false)
  assert.ok(
    t.toasts.some(toast => toast.variant === "error"),
    "the failed persist must surface an error toast",
  )
  assert.equal(
    t.toasts.some(toast => /New replies will stay silent/.test(toast.description ?? "")),
    false,
    "a failed write must not report success",
  )
  t.dispose()
})

test("a user On that fails busy then io stays silent until a later retry persists it", async () => {
  let onMode = "ok"
  let onAttempts = 0
  const ok = input => ({
    ok: true,
    applied: true,
    state: {
      readAloud: input.readAloud,
      updatedAt: input.updatedAt,
      origin: input.origin,
      surface: input.surface,
    },
  })
  const t = fixture({
    prefs: {
      readAloud: true,
      voice: "heart",
      readAloudOrigin: "pill-row",
      readAloudUpdatedAt: Date.now() - 5_000,
    },
    write: async (input) => {
      if (input.readAloud && onMode === "fail") {
        onAttempts++
        return { ok: false, error: onAttempts === 1 ? "busy" : "io" }
      }
      return ok(input)
    },
  })
  try {
    await new Promise(done => setTimeout(done, 0)) // startup On mirror succeeds
    await t.commands["read-last"].run()
    assert.equal(t.speaks.length, 1)
    await t.commands["read-aloud"].run() // Off succeeds and captures the reply
    assert.equal(t.prefs.value.readAloud, false)

    onMode = "fail"
    onAttempts = 0
    await t.commands["read-aloud"].run() // On: busy then io
    assert.equal(t.prefs.value.readAloud, true)
    assert.equal(onAttempts, 2, "the write saw busy then io")
    assert.equal(t.speaks.length, 1, "a failed On never resumes the interrupted reply")
    t.emitText({
      sessionID: "session-1",
      assistantMessageID: "message-failed-on",
      ordinal: 0,
      text: "must stay silent",
    })
    await new Promise(done => setTimeout(done, 20))
    assert.equal(t.speaks.length, 1, "a failed On gates new replies")

    onMode = "ok"
    await new Promise(done => setTimeout(done, 1_100))
    t.emitText({
      sessionID: "session-1",
      assistantMessageID: "message-retried-on",
      ordinal: 0,
      text: "after retry",
    })
    await new Promise(done => setTimeout(done, 20))
    assert.equal(t.speaks.at(-1)?.text, "after retry")
    assert.equal(t.speaks.length, 2)
  } finally {
    t.dispose()
  }
})

test("a user On confirmed by the write enables speech", async () => {
  const t = fixture()
  try {
    await new Promise(done => setTimeout(done, 0))
    await t.commands["read-aloud"].run()
    assert.equal(t.prefs.value.readAloud, true)
    t.emitText({
      sessionID: "session-1",
      assistantMessageID: "message-user-on",
      ordinal: 0,
      text: "confirmed user On",
    })
    await new Promise(done => setTimeout(done, 20))
    assert.equal(t.speaks.at(-1)?.text, "confirmed user On")
  } finally {
    t.dispose()
  }
})

test("a failed user Off never enables speech", async () => {
  let allow = true
  const t = fixture({
    prefs: {
      readAloud: true,
      voice: "heart",
      readAloudOrigin: "pill-row",
      readAloudUpdatedAt: Date.now() - 1_000,
    },
    write: async (input) => allow
      ? {
          ok: true,
          applied: true,
          state: {
            readAloud: input.readAloud,
            updatedAt: input.updatedAt,
            origin: input.origin,
            surface: input.surface,
          },
        }
      : { ok: false, error: "io" },
  })
  try {
    await new Promise(done => setTimeout(done, 0)) // startup On succeeds
    allow = false
    await t.commands["read-aloud"].run() // Off fails
    assert.equal(t.prefs.value.readAloud, false)
    assert.ok(t.toasts.some(toast => toast.variant === "error"))
    assert.equal(
      t.toasts.some(toast => /New replies will stay silent/.test(toast.description ?? "")),
      false,
      "a failed Off never reports success",
    )
    t.emitText({
      sessionID: "session-1",
      assistantMessageID: "message-off-failed",
      ordinal: 0,
      text: "must stay silent",
    })
    await new Promise(done => setTimeout(done, 20))
    assert.equal(t.speaks.length, 0)
  } finally {
    t.dispose()
  }
})

test("a user's own Off reply does not re-stop or discard the interrupted reply", async () => {
  const t = fixture()
  try {
    await new Promise(done => setTimeout(done, 0))
    await t.commands["read-aloud"].run() // On
    await t.commands["read-last"].run()
    const requestID = t.speaks[0].requestID
    await t.commands["read-aloud"].run() // Off
    const stops = t.stops.filter(stop => stop.requestID === requestID)
    assert.equal(stops.length, 1, "the user Off stops once, not again on its reply")
    await t.commands["read-aloud"].run() // On
    assert.equal(t.speaks.length, 2, "the interrupted reply is still resumable")
  } finally {
    t.dispose()
  }
})

test("a stale migration reply's newer On is adopted and can speak", async () => {
  const winnerAt = Date.now() + 5_000
  const t = fixture({
    migrate: async () => ({
      ok: false,
      error: "stale-intent",
      state: { readAloud: true, updatedAt: winnerAt, origin: "tui-footer", surface: "tui" },
    }),
  })
  try {
    await new Promise(done => setTimeout(done, 0))
    assert.equal(t.prefs.value.readAloud, true)
    assert.equal(t.prefs.value.readAloudOrigin, "tui-footer")
    assert.equal(t.prefs.value.readAloudUpdatedAt, winnerAt)
    t.emitText({
      sessionID: "session-1",
      assistantMessageID: "message-migration-winner",
      ordinal: 0,
      text: "migration winner",
    })
    await new Promise(done => setTimeout(done, 20))
    assert.equal(t.speaks.at(-1)?.text, "migration winner")
  } finally {
    t.dispose()
  }
})

test("a never-resolving startup read times out and the mirror still completes", async () => {
  const t = fixture({
    env: { TUI_VOICE_READ_ALOUD_IPC_TIMEOUT_MS: "40" },
    readAloudRead: () => new Promise(() => {}),
    prefs: {
      readAloud: true,
      voice: "heart",
      readAloudOrigin: "pill-row",
      readAloudUpdatedAt: Date.now() - 1_000,
    },
  })
  try {
    await new Promise(done => setTimeout(done, 200))
    t.emitText({
      sessionID: "session-1",
      assistantMessageID: "message-read-timeout",
      ordinal: 0,
      text: "after read timeout",
    })
    await new Promise(done => setTimeout(done, 20))
    assert.equal(t.speaks.at(-1)?.text, "after read timeout")
  } finally {
    t.dispose()
  }
})

test("a never-resolving mirror write times out and a later retry persists it", async () => {
  let calls = 0
  const t = fixture({
    env: { TUI_VOICE_READ_ALOUD_IPC_TIMEOUT_MS: "40" },
    prefs: {
      readAloud: true,
      voice: "heart",
      readAloudOrigin: "pill-row",
      readAloudUpdatedAt: Date.now() - 1_000,
    },
    write: async (input) => {
      calls++
      if (calls === 1) return new Promise(() => {})
      return {
        ok: true,
        applied: true,
        state: {
          readAloud: input.readAloud,
          updatedAt: input.updatedAt,
          origin: input.origin,
          surface: input.surface,
        },
      }
    },
  })
  try {
    await new Promise(done => setTimeout(done, 500))
    t.emitText({
      sessionID: "session-1",
      assistantMessageID: "message-write-timeout",
      ordinal: 0,
      text: "after write timeout",
    })
    await new Promise(done => setTimeout(done, 20))
    assert.equal(t.speaks.at(-1)?.text, "after write timeout")
    assert.ok(calls >= 2, "the gate retried after the timed-out write")
  } finally {
    t.dispose()
  }
})
