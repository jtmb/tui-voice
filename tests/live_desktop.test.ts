import { test } from "node:test"
import { setTimeout as holdTestProcess, clearTimeout as releaseTestProcess } from "node:timers"
import assert from "node:assert/strict"
import { createDesktopLive, createDesktopLiveAdapter, LIVE_START_LOST_STOPPED, LIVE_MAIN_MISMATCH_STOPPED, LIVE_MAIN_MISMATCH_UNCONFIRMED, LIVE_MAIN_OUTDATED, LIVE_OFF_NOTICE, LIVE_START_NOTICE, LIVE_UNCONFIRMED_CLOSE, liveChatKey, liveConnection, liveModelPin, LiveDraftQueue } from "../src/live_desktop.ts"
import { LiveConversationMode } from "../live_mode.ts"
import { LIVE_SPEECH_PROTOCOL } from "../src/speech_progress.ts"

// Production timeout handles are deliberately unref'ed. Some Node runners
// have no other handle while a synthetic IPC hangs; keep only the test alive.
let keepAlive: ReturnType<typeof holdTestProcess> | undefined
test.beforeEach(() => { keepAlive = holdTestProcess(() => {}, 4_000) })
test.afterEach(() => releaseTestProcess(keepAlive))

// A fake Desktop GUI context shaped like @opencode/plugin 2.3.2
// (Sessions.current, Screen.current().composer.model, ServerRef.client/data).
function desktop() {
  let running = false
  let model: any = { providerID: "anthropic", modelID: "claude-sonnet" }
  const calls: any[] = []
  let autoDeliver = true
  let seq = 0
  // Messages still pending in the chat's inbox; empty means every turn was delivered.
  const pending: any[] = []
  const history: any[] = []
  const listeners = new Map<string, Set<(event: any) => void>>()
  const emit = (type: string, data: any, extra: any = {}) => {
    if (Number.isFinite(extra.durable?.seq)) seq = Math.max(seq, extra.durable.seq)
    for (const handler of listeners.get(type) ?? []) handler({ type, data, ...extra })
  }
  const durable = (type: string, data: any) => emit(type, {sessionID: "ses-a", ...data}, {durable: {seq: ++seq}})
  const deliverID = (id: string) => {
    const index = pending.findIndex(item => item.id === id)
    assert.ok(index >= 0, "delivery follows admission")
    const [item] = pending.splice(index, 1)
    history.push({id, text: item.payload.text, type: "user"})
    durable("session.inbox.delivered", {sessionID: item.sessionID, inboxID: id})
  }
  const stored: any = { id: "ses-a", location: { directory: "/repo" }, model: { id: "claude-sonnet", providerID: "anthropic" } }
  const makeClient = (tag: string) => ({
    session: {
      get: async ({ sessionID }: any) => { calls.push([tag, "get", sessionID]); return { ...stored, id: sessionID } },
      switchModel: async (input: any) => { calls.push([tag, "model", input]); stored.model = input.model },
      prompt: async (input: any) => {
        calls.push([tag, "prompt", input])
        if (input.id) {
          const item = {id: input.id, sessionID: input.sessionID, type: "user", payload: {text: input.text}}
          pending.push(item)
          durable("session.inbox.enqueued", {sessionID: input.sessionID, inboxID: input.id, item})
          if (autoDeliver && input.resume && !running) queueMicrotask(() => deliverID(input.id))
        }
        return { id: input.id ?? "user-1", sessionID: input.sessionID }
      },
      interrupt: async (input: any) => { calls.push([tag, "interrupt", input]); return { interrupted: running } },
      message: {get: async (input: any) => { calls.push([tag, "message.get", input]); return history.find(item => item.id === input.messageID) }},
      inbox: {
        list: async (input: any) => { calls.push([tag, "inbox.list", input]); return pending.slice() },
        cancel: async (input: any) => {
          calls.push([tag, "inbox.cancel", input])
          const index = pending.findIndex(item => item.id === input.inboxID)
          if (index < 0) throw new Error("not pending")
          pending.splice(index, 1)
        },
      },
    },
    provider: { get: async () => ({ data: { id: model.providerID, settings: {} } }) },
    model: { list: async () => ({ data: [{ id: model.modelID, providerID: model.providerID, enabled: true }] }) },
  })
  const server: any = {
    id: "sidecar",
    client: makeClient("first"),
    data: {
      session: { status: () => running ? "running" : "idle" },
      on: (type: string, handler: (event: any) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set())
        listeners.get(type)!.add(handler)
        return () => listeners.get(type)!.delete(handler)
      },
    },
  }
  const session = { id: "ses-a", server, visit: {}, tab: "tab-a", location: {directory: "/repo"} }
  let routed: any = session
  let tabs: any[] = [session]
  const host = {
    sessions: { current: () => routed, list: () => tabs },
    screen: { current: () => routed ? { composer: { model: () => model } } : undefined },
  }
  return {
    host, session, server, calls, listeners, pending, history, stored,
    route: (value: any) => { routed = value },
    tabs: (value: any[]) => { tabs = value },
    select: (value: any) => { model = value },
    running: (value: boolean) => { running = value },
    deliver: (value: boolean) => { autoDeliver = value },
    deliverID, durable,
    restartServer: () => { server.client = makeClient("second") },
    emit,
  }
}

test("desktop binding: snapshot uses the composer's model and reports a cloud endpoint", async () => {
  const d = desktop()
  const adapter = createDesktopLiveAdapter(d.host, d.session)
  assert.equal(adapter.currentSession(), "ses-a")
  const snapshot = await adapter.snapshot("ses-a")
  assert.deepEqual(snapshot, {
    sessionID: "ses-a", model: { providerID: "anthropic", modelID: "claude-sonnet" },
    location: { directory: "/repo" }, cloud: true,
  })
})

test("desktop binding: a turn is prompted into the open chat on its own server", async () => {
  const d = desktop()
  const adapter = createDesktopLiveAdapter(d.host, d.session)
  const snapshot = await adapter.snapshot("ses-a")
  assert.deepEqual(await adapter.prompt(snapshot, " What changed? "), { id: "user-1", sessionID: "ses-a" })
  assert.deepEqual(d.calls.filter(call => call[1] === "prompt"), [
    ["first", "prompt", { sessionID: "ses-a", text: "What changed?", delivery: "queue", resume: true }],
  ])
})

test("desktop binding: a restarted server's new client is used, never a stale one", async () => {
  const d = desktop()
  const adapter = createDesktopLiveAdapter(d.host, d.session)
  const snapshot = await adapter.snapshot("ses-a")
  d.restartServer()
  await adapter.prompt(snapshot, "Hello")
  assert.equal(d.calls.filter(call => call[1] === "prompt")[0][0], "second")
})

test("desktop binding: the same session ID on another server counts as a chat change", async () => {
  const d = desktop()
  const adapter = createDesktopLiveAdapter(d.host, d.session)
  const snapshot = await adapter.snapshot("ses-a")
  d.route({ id: "ses-a", server: { id: "http://other:4096" } })
  assert.equal(adapter.currentSession(), null)
  await assert.rejects(adapter.prompt(snapshot, "Must not send"), { code: "session-changed" })
  d.route(undefined)
  assert.equal(adapter.currentSession(), null)
  assert.equal(d.calls.filter(call => call[1] === "prompt").length, 0)
})

test("desktop binding: changing the composer model stops the next turn", async () => {
  const d = desktop()
  const adapter = createDesktopLiveAdapter(d.host, d.session)
  const snapshot = await adapter.snapshot("ses-a")
  d.select({ providerID: "openai", modelID: "gpt" })
  await assert.rejects(adapter.prompt(snapshot, "Must not send"), { code: "model-changed" })
})

test("desktop binding: a busy chat refuses to start, and no model selected fails clearly", async () => {
  const d = desktop()
  const adapter = createDesktopLiveAdapter(d.host, d.session)
  d.running(true)
  await assert.rejects(adapter.snapshot("ses-a"), { code: "session-busy" })
  d.running(false)
  d.select(undefined)
  await assert.rejects(adapter.snapshot("ses-a"), { code: "model-unavailable" })
})

test("desktop binding: events for this chat reach the handlers; other chats are ignored", () => {
  const d = desktop()
  const adapter = createDesktopLiveAdapter(d.host, d.session)
  const seen: any[] = []
  const stop = adapter.subscribe("ses-a", {
    onTextDelta: event => seen.push(["delta", event.delta, event.sequence]),
    onExecutionEnded: event => seen.push(["ended", event.outcome]),
  })
  d.emit("session.text.delta", { sessionID: "ses-a", assistantMessageID: "m1", ordinal: 0, delta: "Hi" }, { id: "e1", durable: { seq: 4 } })
  d.emit("session.text.delta", { sessionID: "ses-b", assistantMessageID: "m2", ordinal: 0, delta: "No" }, { id: "e2" })
  d.emit("session.execution.succeeded", { sessionID: "ses-a" }, { id: "e3" })
  stop()
  d.emit("session.text.delta", { sessionID: "ses-a", assistantMessageID: "m1", ordinal: 0, delta: "late" }, { id: "e4" })
  assert.deepEqual(seen, [["delta", "Hi", 4], ["ended", "succeeded"]])
})

test("desktop binding drives the shared Live mode end to end: speak, barge-in, OFF restores unsent words", async () => {
  const d = desktop()
  const adapter = createDesktopLiveAdapter(d.host, d.session)
  let deliver!: (event: any) => void
  let finishCapture!: () => void
  const spoken: string[] = []
  const restored: string[] = []
  let stops = 0
  const mode = new LiveConversationMode(adapter, {
    warm: () => {},
    listen: emit => {
      deliver = emit
      const done = new Promise<void>(resolve => { finishCapture = resolve })
      return { done, stop: () => finishCapture(), cancel: () => finishCapture() }
    },
    speak: async text => { spoken.push(text) },
    stopSpeech: () => { stops++ },
  }, {
    active: () => {}, state: () => {}, error: error => { throw error },
    restoreDraft: (_id, text) => restored.push(text),
  })
  await mode.start("ses-a")
  const tick = () => new Promise<void>(resolve => setImmediate(resolve))
  deliver({ event: "speech_start", turn_id: 1 })
  deliver({ event: "speech_end", turn_id: 1 })
  deliver({ event: "turn", turn_id: 1, text: "What changed?" })
  await tick(); await tick()
  assert.deepEqual(d.calls.filter(call => call[1] === "prompt").map(call => call[2].text), ["What changed?"])
  d.running(true)
  d.emit("session.execution.started", { sessionID: "ses-a" }, { id: "x1", durable: { seq: 10 } })
  d.emit("session.step.started", { sessionID: "ses-a", assistantMessageID: "reply" }, { id: "x2", durable: { seq: 11 } })
  d.emit("session.text.delta", { sessionID: "ses-a", assistantMessageID: "reply", ordinal: 0, delta: "Two files changed.\n```ts\nx\n```\n" }, { id: "x3", durable: { seq: 12 } })
  await tick()
  assert.deepEqual(spoken, ["Two files changed.", "Code skipped."])
  assert.ok(mode.ownsMessage("reply"))
  // Barge-in (owner decision 2026-12-05): speaking again stops playback but
  // never cancels the running reply; the words wait for it.
  deliver({ event: "speech_start", turn_id: 2 })
  await tick(); await tick()
  assert.ok(stops >= 1)
  assert.ok(!d.calls.some(call => call[1] === "interrupt"), "the running reply is not interrupted")
  // OFF while the new turn is still being recognized: its words go back to the draft.
  deliver({ event: "speech_end", turn_id: 2 })
  const stopping = mode.stop()
  deliver({ event: "turn", turn_id: 2, text: "Actually wait" })
  await stopping
  assert.deepEqual(restored, ["Actually wait"])
  assert.equal(d.calls.filter(call => call[1] === "prompt").length, 1)
})

// ---- Desktop window controller (D5) -------------------------------------
// A fake `tui-voice.voice` Ipc that behaves like main: one microphone
// reservation, `live` turn events, `speech` ready events per request, and a
// terminal `ready` after a graceful stop (unless a test drives it by hand).
function fakeIpc() {
  const handlers = new Map<string, Set<(event: any) => void>>()
  const calls: any[] = []
  let reserved: string | undefined
  const emit = (name: string, event: any) => { for (const h of [...(handlers.get(name) ?? [])]) h(event) }
  const ipc = {
    calls,
    /** When true, a stop is answered with main's terminal `ready` (no final turn). */
    autoFinish: true,
    /** Simulate a broken Ipc: these actions reject. */
    reject: new Set<string>(),
    /** These actions never answer at all. */
    hang: new Set<string>(),
    /** These actions answer `ok: false` with this error (not "no longer active"). */
    refuse: new Map<string, string>(),
    /** A main process loaded before Live existed: no `live` capability, no echo. */
    outdatedMain: false,
    oldLiveSpeech: false,
    /** A main that reports the capability but starts a turn without the echo. */
    noEcho: false,
    /** Runs after main reserved a start but before its answer arrives. */
    beforeStartAnswer: undefined as undefined | ((turnID: string) => void),
    /** Main acknowledges an abandon at once, but the recorder keeps running until `releaseRecorder()`. */
    recorderLingers: false,
    lingering: undefined as string | undefined,
    releaseRecorder() { ipc.lingering = undefined },
    /** Main reserves and starts capture, then the start reply is rejected on the window's side. */
    rejectStartAfterReserve: false,
    /** After an abandon, status answers only after this many ms (`Infinity`: never). */
    statusDelayAfterAbandon: 0,
    abandoned: false,
    async status() {
      calls.push(["status"])
      if (ipc.abandoned && ipc.statusDelayAfterAbandon > 0) {
        if (ipc.statusDelayAfterAbandon === Infinity) return new Promise(() => {})
        await new Promise(resolve => setTimeout(resolve, ipc.statusDelayAfterAbandon))
      }
      const captureTurn = ipc.lingering ?? reserved
      return { listening: Boolean(reserved), speaking: false,
        ...(ipc.outdatedMain ? {} : {
           live: true, liveSpeechProtocol: ipc.oldLiveSpeech ? LIVE_SPEECH_PROTOCOL - 1 : LIVE_SPEECH_PROTOCOL,
          ...(captureTurn ? { captureTurn } : {}),
        }) }
    },
    get reserved() { return reserved },
    emit,
    on(name: string, handler: (event: any) => void) {
      if (!handlers.has(name)) handlers.set(name, new Set())
      handlers.get(name)!.add(handler)
      return () => handlers.get(name)!.delete(handler)
    },
    listenerCount(name: string) { return handlers.get(name)?.size ?? 0 },
    async dictation(input: any) {
      calls.push(["dictation", input])
      if (ipc.reject.has(input.action)) throw new Error("Ipc unavailable")
      if (input.action === "start" && ipc.rejectStartAfterReserve && !reserved) {
        // Main reserves and starts capture, but the reply fails on this side.
        reserved = input.turnID
        ipc.beforeStartAnswer?.(input.turnID)
        throw new Error("Ipc reply lost")
      }
      if (input.action === "start" && ipc.hang.has("start") && !reserved) {
        // Main reserves and starts capture, but its answer is lost.
        reserved = input.turnID
        ipc.beforeStartAnswer?.(input.turnID)
        return new Promise(() => {})
      }
      if (ipc.hang.has(input.action)) return new Promise(() => {})
      if (ipc.refuse.has(input.action)) return { ok: false, phase: "error", error: ipc.refuse.get(input.action) }
      if (input.action === "start") {
        if (reserved) return { ok: false, phase: "error", error: "A microphone turn is already active." }
        reserved = input.turnID
        ipc.beforeStartAnswer?.(input.turnID)
        // A current main echoes Live; one loaded before Live existed does not
        // (it dropped `conversation` and started plain dictation).
        return { ok: true, phase: "starting", ...(input.conversation && !ipc.outdatedMain && !ipc.noEcho ? { conversation: true } : {}) }
      }
      if (input.turnID !== reserved) return { ok: false, phase: "error", error: "This voice turn is no longer active in this window." }
      if (input.action === "abandon") {
        ipc.abandoned = true
        if (ipc.recorderLingers) ipc.lingering = reserved
        reserved = undefined
        return { ok: true, phase: "idle" }
      }
      if (ipc.autoFinish) setImmediate(() => ipc.finish())
      return { ok: true, phase: "transcribing" }
    },
    async speak(input: any) { calls.push(["speak", input]); return { ok: true } },
    async stopSpeech(input: any) { calls.push(["stopSpeech", input]); return { ok: true } },
    listenerTotal() { return [...handlers.values()].reduce((sum, set) => sum + set.size, 0) },
    listening() { emit("dictation", { turnID: reserved, sessionID: "ses-a", phase: "listening", detail: "Focusrite" }) },
    turn(id: number, text: string) {
      const turnID = reserved
      emit("live", { turnID, event: "speech_start", turn_id: id })
      emit("live", { turnID, event: "speech_end", turn_id: id })
      emit("live", { turnID, event: "turn", turn_id: id, text })
    },
    /** Main ends the helper after a graceful stop drained its final turn. */
    finish(finalText?: string, id = 99) {
      const turnID = reserved
      if (!turnID) return
      if (finalText) {
        emit("live", { turnID, event: "speech_start", turn_id: id })
        emit("live", { turnID, event: "speech_end", turn_id: id })
        emit("live", { turnID, event: "turn", turn_id: id, text: finalText })
      }
      reserved = undefined
      emit("dictation", { turnID, sessionID: "ses-a", phase: "ready", text: "" })
    },
    spokenTexts() { return calls.filter(call => call[0] === "speak").map(call => call[1].text) },
    finishSpeech() {
      for (const call of calls.filter(c => c[0] === "speak")) emit("speech", { requestID: call[1].requestID, sessionID: "ses-a", phase: "ready" })
    },
  }
  return ipc
}

function liveWindow(options: { cloud?: boolean; local?: boolean; drainTimeoutMs?: number; speechTimeoutMs?: number; keepAcrossChats?: boolean } = {}) {
  const d = desktop()
  if (options.cloud === false) {
    d.server.client.provider.get = async () => ({ data: { id: "anthropic", settings: { baseURL: "http://127.0.0.1:8080/v1" } } })
  }
  if (options.local !== undefined) d.server.local = options.local
  const ipc = fakeIpc()
  const notes: string[] = []
  const phases: string[] = []
  const active: boolean[] = []
  const drafts: [string, string][] = []
  const targets: unknown[] = []
  let destination: any = null
  let id = 0
  let prepared = 0
  let released = 0
  let beforeStart = async () => { prepared++ }
  const live = createDesktopLive({
    host: d.host, voice: ipc as any, voiceId: () => "heart", silence: () => 0.8,
    notify: (_title, message) => notes.push(message),
    onPhase: phase => phases.push(phase),
    onActive: value => active.push(value),
    keepAcrossChats: options.keepAcrossChats,
    onTarget: value => targets.push(value),
    onDestination: value => { destination = value },
    restoreDraft: (chatKey, text) => drafts.push([chatKey, text]),
    beforeStart: () => beforeStart(),
    newID: () => `id-${++id}`,
    drainTimeoutMs: options.drainTimeoutMs ?? 300,
    abandonTimeoutMs: 100,
    startTimeoutMs: 150,
    releaseTimeoutMs: 300,
    onReleased: () => { released++ },
    ...(options.speechTimeoutMs !== undefined ? { speechTimeoutMs: options.speechTimeoutMs } : {}),
  })
  return {
    d, ipc, live, notes, phases, active, drafts, targets,
    destination: () => destination, prepared: () => prepared, released: () => released,
    setBeforeStart: (fn: () => Promise<void>) => { beforeStart = fn },
  }
}

const tick = async (count = 4) => { for (let i = 0; i < count; i++) await new Promise<void>(resolve => setImmediate(resolve)) }
const CHAT_A = "sidecar\nses-a"
const timeoutNotes = (notes: string[]) => notes.filter(note => /did not finish closing|did not confirm/.test(note))

async function onAndListening(w: ReturnType<typeof liveWindow>) {
  await w.live.toggle()
  w.ipc.listening()
  await tick()
}

test("desktop Live: same-server switches and Home keep one microphone and the original destination", async () => {
  const w = liveWindow({keepAcrossChats: true})
  await onAndListening(w)
  w.d.route({id: "ses-b", server: w.d.server, tab: "tab-b"})
  w.live.checkRoute()
  w.ipc.turn(1, "From the next chat.")
  await tick()
  assert.equal(w.live.busy, true)
  assert.deepEqual(w.d.calls.filter(c => c[1] === "prompt").map(c => [c[2].sessionID, c[2].text]), [
    ["ses-a", "From the next chat."],
  ])
  assert.equal(w.d.calls.some(c => c[1] === "model"), false, "the background model is never written")
  reply(w, "original-reply", "Still your first chat.")
  w.d.emit("session.text.ended", {sessionID: "ses-a", assistantMessageID: "original-reply", ordinal: 0, text: "Still your first chat."})
  await tick()
  assert.deepEqual(w.ipc.spokenTexts(), ["Still your first chat."])
  w.d.route(undefined)
  w.live.checkRoute()
  assert.equal(w.live.busy, true, "Home still has the original tab")
  assert.deepEqual(w.ipc.calls.filter(c => c[0] === "dictation").map(c => c[1].action), ["start"])
  w.d.route(w.d.session)
  w.live.checkRoute()
  assert.equal(w.live.busy, true)
  await w.live.stop()
  assert.equal(w.targets.at(-1), null)
  assert.equal(w.d.listeners.get("session.model.selected")?.size, 0)
})

test("desktop Live: a reservation before Listening never survives a route switch or revives on a late event", async () => {
  const w = liveWindow({keepAcrossChats: true})
  w.ipc.autoFinish = false
  await w.live.toggle()
  await tick()
  const turnID = w.ipc.reserved
  assert.ok(turnID, "main confirmed the Live reservation")
  assert.notEqual(w.phases.at(-1), "listening", "the helper has not reported Listening")
  w.d.route({id: "ses-b", server: w.d.server})
  w.live.checkRoute()
  assert.equal(w.active.at(-1), false)
  w.ipc.listening()
  w.ipc.finish()
  await tick()
  assert.equal(w.live.busy, false)
  assert.notEqual(w.phases.at(-1), "listening")
  assert.deepEqual(w.ipc.calls.filter(c => c[0] === "dictation").map(c => c[1].action), ["start", "stop"])
  assert.equal(w.d.calls.some(c => c[1] === "prompt"), false)
  assert.equal(w.targets.at(-1), null)
})

for (const [description, change] of [
  ["original model differs", (w: ReturnType<typeof liveWindow>) => { w.d.stored.model = {providerID: "anthropic", id: "different"} }],
  ["original variant differs", (w: ReturnType<typeof liveWindow>) => { w.d.stored.model.variant = "high" }],
  ["original model is unknown", (w: ReturnType<typeof liveWindow>) => { w.d.stored.model = undefined }],
  ["original chat was archived", (w: ReturnType<typeof liveWindow>) => { w.d.stored.time = {archived: 1} }],
  ["original chat moved", (w: ReturnType<typeof liveWindow>) => { w.d.stored.location = {directory: "/other"} }],
] as const) {
  test(`desktop Live: background send fails safely when ${description}`, async () => {
    const w = liveWindow({keepAcrossChats: true})
    await onAndListening(w)
    w.d.route(undefined)
    w.live.checkRoute()
    change(w)
    w.ipc.turn(1, "Keep in the first draft.")
    await tick()
    assert.equal(w.live.busy, false)
    assert.deepEqual(w.drafts, [[CHAT_A, "Keep in the first draft."]])
    assert.equal(w.d.calls.some(c => ["prompt", "model", "interrupt"].includes(c[1])), false)
  })
}

test("desktop Live: rechecks the stored model after a slow background catalog lookup", async () => {
  const w = liveWindow({keepAcrossChats: true})
  await onAndListening(w)
  w.d.route(undefined)
  w.live.checkRoute()
  let resume!: () => void
  const wait = new Promise<void>(resolve => { resume = resolve })
  const list = w.d.server.client.model.list
  w.d.server.client.model.list = async () => { await wait; return list() }
  const beforeReads = w.d.calls.filter(c => c[1] === "get").length
  w.ipc.turn(1, "Do not send to the new model.")
  await tick()
  assert.equal(w.d.calls.filter(c => c[1] === "get").length, beforeReads + 1)
  w.d.stored.model = {providerID: "anthropic", id: "new"}
  resume()
  await tick()
  assert.equal(w.d.calls.filter(c => c[1] === "get").length, beforeReads + 2)
  assert.equal(w.d.calls.some(c => ["prompt", "model"].includes(c[1])), false)
  assert.deepEqual(w.drafts, [[CHAT_A, "Do not send to the new model."]])
  assert.equal(w.live.busy, false)
})

test("desktop Live: an endpoint update invalidates a background prompt during its final session read", async () => {
  const w = liveWindow({keepAcrossChats: true, cloud: false})
  await onAndListening(w)
  w.d.route(undefined)
  w.live.checkRoute()
  const baseGet = w.d.server.client.session.get
  let reads = 0
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  w.d.server.client.session.get = async (input: any) => {
    if (++reads === 2) await wait
    return baseGet(input)
  }
  w.ipc.turn(1, "Do not send to a changed endpoint.")
  await tick()
  assert.equal(reads, 2, "the first endpoint check is over, final session read is in flight")
  w.d.emit("provider.updated", {}, {location: {directory: "/different-location"}})
  assert.equal(w.active.at(-1), true, "other locations do not stop this run")
  w.d.server.client.provider.get = async () => ({data: {id: "anthropic", settings: {baseURL: "https://other.example/v1"}}})
  w.d.emit("provider.updated", {}, {location: {directory: "/repo"}})
  release()
  await tick()
  assert.equal(w.live.busy, false)
  assert.deepEqual(w.drafts, [[CHAT_A, "Do not send to a changed endpoint."]])
  assert.equal(w.d.calls.some(c => ["prompt", "model", "interrupt"].includes(c[1])), false)
  assert.equal(w.d.listeners.get("provider.updated")?.size, 0)
})

test("desktop Live: an original-chat model event stops background Live and keeps its queued words", async () => {
  const w = liveWindow({keepAcrossChats: true})
  await onAndListening(w)
  w.d.route({id: "ses-b", server: w.d.server})
  w.live.checkRoute()
  w.d.running(true)
  w.ipc.turn(1, "Still my first chat.")
  const changed = {providerID: "anthropic", id: "new"}
  w.d.emit("session.model.selected", {sessionID: "ses-b", model: changed})
  assert.equal(w.live.busy, true)
  w.d.emit("session.model.selected", {sessionID: "ses-a", model: changed})
  await tick()
  assert.equal(w.live.busy, false)
  assert.deepEqual(w.drafts, [[CHAT_A, "Still my first chat."]])
  assert.equal(w.d.calls.some(c => ["prompt", "interrupt"].includes(c[1])), false)
})

for (const [description, change] of [
  ["server disconnected", (w: ReturnType<typeof liveWindow>) => { w.d.server.connected = false }],
  ["server replaced its connection", (w: ReturnType<typeof liveWindow>) => { w.d.restartServer() }],
  ["original tab closed or replaced", (w: ReturnType<typeof liveWindow>) => { w.d.tabs([{...w.d.session, tab: "different"}]) }],
] as const) {
  test(`desktop Live: stops and preserves its draft when the ${description}`, async () => {
    const w = liveWindow({keepAcrossChats: true})
    await onAndListening(w)
    w.d.running(true)
    w.ipc.turn(1, "My unsent words.")
    w.d.route(undefined)
    w.live.checkRoute()
    assert.equal(w.live.busy, true)
    change(w)
    w.live.checkRoute()
    await tick()
    assert.equal(w.live.busy, false)
    assert.deepEqual(w.drafts, [[CHAT_A, "My unsent words."]])
    assert.equal(w.d.calls.some(c => ["prompt", "interrupt"].includes(c[1])), false)
  })
}

for (const [description, change] of [
  ["same-ID server reconnects", (w: ReturnType<typeof liveWindow>) => { w.d.restartServer() }],
  ["original tab is replaced while the old route still shows", (w: ReturnType<typeof liveWindow>) => {
    w.d.tabs([{...w.d.session, tab: "replacement"}])
  }],
  ["same-ID route is replaced", (w: ReturnType<typeof liveWindow>) => {
    w.d.route({...w.d.session, tab: "replacement"})
  }],
] as const) {
  test(`desktop Live: startup refuses capture when the ${description} during preparation`, async () => {
    const w = liveWindow({keepAcrossChats: true})
    w.setBeforeStart(async () => change(w))
    await w.live.toggle()
    assert.equal(w.live.busy, false)
    assert.equal(w.ipc.calls.some(c => c[0] === "dictation"), false)
    assert.equal(w.d.calls.length, 0, "replacement connection was not even inspected")
    assert.ok(w.notes.some(note => /open chat changed/i.test(note)))
  })
}

test("desktop Live: recovered words are bound to the old connection even when the IDs match", () => {
  const d = desktop()
  const original = liveConnection(d.session)!
  const drafts = new LiveDraftQueue()
  drafts.add(CHAT_A, "Original words", original)
  d.restartServer()
  const replacement = liveConnection(d.session)!
  assert.equal(drafts.take(CHAT_A, replacement), undefined)
  assert.equal(drafts.take(CHAT_A, undefined), undefined)
  drafts.add(CHAT_A, "Replacement words", replacement)
  assert.equal(drafts.take(CHAT_A, replacement), "Replacement words")
  assert.equal(drafts.take(CHAT_A, original), "Original words")
  assert.equal(drafts.take(CHAT_A, original), undefined)
})

/** Run a reply's events in the open chat as the server would stream them. */
function reply(w: ReturnType<typeof liveWindow>, id: string, text: string, seq = 10) {
  w.d.running(true)
  w.d.emit("session.step.started", { sessionID: "ses-a", assistantMessageID: id }, { id: `${id}-p`, durable: { seq: seq + 1 } })
  w.d.emit("session.text.delta", { sessionID: "ses-a", assistantMessageID: id, ordinal: 0, delta: text }, { id: `${id}-d`, durable: { seq: seq + 2 } })
}

function holdFirstReceipt(w: ReturnType<typeof liveWindow>) {
  const prompt = w.d.server.client.session.prompt
  let release!: () => void
  const waiting = new Promise<void>(resolve => { release = resolve })
  let first = true
  w.d.server.client.session.prompt = async (input: any) => {
    if (!first) return prompt(input)
    first = false
    // The server took the turn, but neither the durable event nor HTTP receipt
    // has reached the plugin. Keep the latter waiting until the test releases it.
    w.d.calls.push(["first", "prompt", input])
    w.d.pending.push({id: input.id, sessionID: input.sessionID, type: "user", payload: {text: input.text}})
    await waiting
    return {id: input.id, sessionID: input.sessionID}
  }
  return release
}

test("desktop Live: starts Off, a toggle opens one `listen` capture in the open chat and announces the cloud model", async () => {
  const w = liveWindow()
  assert.equal(w.live.busy, false)
  assert.equal(w.ipc.calls.length, 0, "nothing listens before the user turns Live on")
  await onAndListening(w)
  assert.equal(w.prepared(), 1, "manual dictation and ordinary speech are finished first")
  const start = w.ipc.calls.find(call => call[0] === "dictation" && call[1].action === "start")[1]
  assert.equal(start.conversation, true)
  assert.equal(start.sessionID, "ses-a")
  assert.equal(start.silence, 0.8)
  assert.equal(w.live.busy, true)
  assert.deepEqual(w.destination(), { cloud: true, providerID: "anthropic", modelID: "claude-sonnet" })
  assert.match(w.notes.at(-1)!, /anthropic\/claude-sonnet remotely/)
  assert.match(w.notes.at(-1)!, /Microphone audio, Whisper recognition and Kokoro speech stay on this machine/)
  await w.live.stop()
  assert.equal(w.live.busy, false)
  assert.equal(w.ipc.reserved, undefined)
  assert.deepEqual(timeoutNotes(w.notes), [], "a clean stop: main's terminal event, not the drain deadline")
})

test("desktop Live: a local model on the local server shows the ordinary start notice", async () => {
  const w = liveWindow({ cloud: false })
  await onAndListening(w)
  assert.equal(w.notes.at(-1), LIVE_START_NOTICE)
  assert.equal(w.destination().cloud, false)
  await w.live.stop()
  assert.deepEqual(timeoutNotes(w.notes), [])
})

test("desktop Live: a remote OpenCode server is cloud even when its model is on its own loopback, and the notice names it", async () => {
  const w = liveWindow({ cloud: false, local: false })
  await onAndListening(w)
  assert.equal(w.destination().cloud, true)
  assert.match(w.notes.at(-1)!, /Live uses anthropic\/claude-sonnet remotely/)
  // The adapter agrees, so the next prompt is not refused as a changed endpoint.
  w.ipc.turn(1, "Hello there")
  await tick()
  assert.deepEqual(w.d.calls.filter(call => call[1] === "prompt").map(call => call[2].text), ["Hello there"])
  await w.live.stop()
})

test("desktop Live: a spoken turn is sent to the chat and the reply is spoken as a summary", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.ipc.turn(1, "What changed in the build?")
  await tick()
  const prompts = w.d.calls.filter(call => call[1] === "prompt").map(call => call[2])
  // Live mints the message id before sending, in the server's own format, so it can
  // recognise exactly its own message later; the turn is queued, never a steer.
  assert.match(prompts[0].id, /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
  assert.deepEqual(prompts, [{ sessionID: "ses-a", id: prompts[0].id, text: "What changed in the build?", delivery: "queue", resume: true }])
  reply(w, "reply-1", "Two files changed.\n| file | note |\n| a | b |\nTests pass.\n")
  await tick()
  assert.deepEqual(w.ipc.spokenTexts(), ["Two files changed."])
  // One call plays at a time: the next starts only after the previous one finished, and
  // what was already waiting goes in that one call (one helper process prepares the next
  // sentence while the current one plays, so no start-up sits between sentences).
  w.ipc.finishSpeech(); await tick()
  assert.deepEqual(w.ipc.spokenTexts(), ["Two files changed.", "Table skipped. Tests pass."])
  w.ipc.finishSpeech(); await tick()
  assert.ok(w.live.ownsMessage(CHAT_A, "reply-1"), "ordinary read-aloud must not speak this reply again")
  assert.ok(w.ipc.calls.filter(call => call[0] === "speak").every(call => call[1].voice === "heart"))
  w.ipc.finishSpeech()
  await w.live.stop()
})

test("desktop Live: speaking over a reply silences it and submits without waiting or interrupting", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.ipc.turn(1, "Explain it")
  await tick()
  reply(w, "r", "A long answer starts here. ")
  await tick()
  const speakCall = w.ipc.calls.find(call => call[0] === "speak")
  assert.ok(speakCall)
  w.ipc.emit("live", { turnID: w.ipc.reserved, event: "speech_start", turn_id: 2 })
  await tick()
  assert.ok(w.ipc.calls.some(call => call[0] === "stopSpeech" && call[1].requestID === speakCall[1].requestID), "playback stopped")
  assert.ok(!w.d.calls.some(call => call[1] === "interrupt"), "the running reply is not interrupted")
  w.ipc.emit("live", { turnID: w.ipc.reserved, event: "speech_end", turn_id: 2 })
  w.ipc.emit("live", { turnID: w.ipc.reserved, event: "turn", turn_id: 2, text: "Also check the tests" })
  await tick()
  assert.deepEqual(w.d.calls.filter(call => call[1] === "prompt").map(call => [call[2].text, call[2].resume]),
    [["Explain it", true], ["Also check the tests", false]], "each turn reaches the server, and the busy turn cannot request a wake")
  assert.deepEqual(w.d.pending.map(item => item.payload.text), ["Also check the tests"])
  w.d.running(false)
  await w.live.stop()
})

test("desktop Live: both finished turns reach the same busy inbox in spoken order and stay separate", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.d.running(true)
  w.d.durable("session.execution.started", {})
  const capture = (event: string, turn_id: number, text?: string) =>
    w.ipc.emit("live", {turnID: w.ipc.reserved, event, turn_id, text})
  capture("speech_start", 1)
  capture("partial", 1, "Preview only")
  await tick()
  assert.equal(w.d.calls.filter(call => call[1] === "prompt").length, 0)
  capture("speech_end", 1)
  w.ipc.turn(2, "Second finished turn.")
  await tick()
  assert.equal(w.d.pending.length, 0, "the earlier turn's recognition has not finished")
  capture("turn", 1, "First finished turn.")
  capture("partial", 1, "Late preview")
  await tick()
  const prompts = w.d.calls.filter(call => call[1] === "prompt").map(call => call[2])
  assert.deepEqual(prompts.map(({text, delivery, resume}) => [text, delivery, resume]),
    [["First finished turn.", "queue", false], ["Second finished turn.", "queue", false]])
  assert.equal(new Set(prompts.map(({id}) => id)).size, 2)
  assert.deepEqual(w.d.pending.map(item => item.id), prompts.map(({id}) => id))
  assert.equal(w.d.history.length, 0, "the held reply has not released either message")
  w.d.deliverID(prompts[0].id)
  w.d.deliverID(prompts[1].id)
  w.d.running(false)
  await w.live.stop()
  assert.deepEqual(w.d.history.map(item => item.id), prompts.map(({id}) => id))
  assert.equal(w.d.calls.some(call => ["inbox.cancel", "interrupt"].includes(call[1])), false)
  assert.deepEqual(w.drafts, [])
})

test("desktop Live: delivery before HTTP receipt owns speech, but a newer foreign delivery ends that ownership", async () => {
  const w = liveWindow()
  await onAndListening(w)
  let receipt!: () => void
  const wait = new Promise<void>(resolve => { receipt = resolve })
  const post = w.d.server.client.session.prompt
  w.d.server.client.session.prompt = async (input: any) => {
    const result = await post(input)
    await wait
    return result
  }
  w.d.running(true)
  w.ipc.turn(1, "Speak after delivery.")
  await tick()
  const id = w.d.pending[0].id
  reply(w, "old", "This reply belongs to the typed message.")
  assert.equal(w.live.ownsMessage(CHAT_A, "old"), false)
  w.d.deliverID(id)
  reply(w, "owned", "This reply belongs to Live. ", 20)
  await tick()
  const playback = w.ipc.calls.find(call => call[0] === "speak")?.[1]
  assert.ok(playback)
  assert.ok(w.live.ownsMessage(CHAT_A, "owned"))
  w.d.durable("session.inbox.delivered", {inboxID: "typed-steer"})
  receipt()
  w.d.emit("session.inbox.delivered", {sessionID: "ses-a", inboxID: id}, {durable: {seq: 14}})
  w.d.durable("session.text.ended", {assistantMessageID: "owned", ordinal: 1, text: "Late old audio."})
  reply(w, "foreign", "This new reply does not belong to Live.", 40)
  await tick()
  assert.equal(w.live.ownsMessage(CHAT_A, "foreign"), false)
  assert.deepEqual(w.ipc.spokenTexts(), ["This reply belongs to Live."])
  assert.ok(w.ipc.calls.some(call => call[0] === "stopSpeech" && call[1].requestID === playback.requestID))
  await w.live.stop()
  assert.deepEqual(w.drafts, [])
})

test("desktop Live: normal delivery rotates ownership without cutting a finished reply's local audio", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.d.running(true)
  w.ipc.turn(1, "First question.")
  w.ipc.turn(2, "Second question.")
  await tick()
  const [first, second] = w.d.pending.map(item => item.id)
  w.d.deliverID(first)
  reply(w, "first-reply", "First answer. First closing sentence. ")
  await tick()
  const playing = w.ipc.calls.find(call => call[0] === "speak")?.[1].requestID
  assert.ok(playing)
  w.d.durable("session.step.ended", {assistantMessageID: "first-reply", finish: "stop"})
  w.d.deliverID(second)
  w.d.durable("session.text.ended", {assistantMessageID: "first-reply", ordinal: 1, text: "Late words must not play."})
  reply(w, "second-reply", "Second answer. ", 20)
  await tick()
  assert.ok(!w.ipc.calls.some(call => call[0] === "stopSpeech" && call[1].requestID === playing))
  assert.deepEqual(w.ipc.spokenTexts(), ["First answer."])
  w.ipc.finishSpeech()
  await tick()
  assert.deepEqual(w.ipc.spokenTexts(), ["First answer.", "First closing sentence. Second answer."])
  assert.ok(w.live.ownsMessage(CHAT_A, "second-reply"))
  await w.live.stop()
})

test("desktop Live: Off checks exact pending IDs and leaves a delivery that wins the cancel race untouched", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.d.running(true)
  w.ipc.turn(1, "Won the delivery race.")
  w.ipc.turn(2, "Withdraw my words.")
  await tick()
  const [first, second] = w.d.pending.map(item => item.id)
  w.d.pending.push({id: "typed", payload: {text: "Withdraw my words."}})
  const cancel = w.d.server.client.session.inbox.cancel
  w.d.server.client.session.inbox.cancel = async (input: any) => {
    if (input.inboxID === first) w.d.deliverID(first)
    await cancel(input)
  }
  await w.live.stop()
  assert.deepEqual(w.d.pending.map(item => item.id), ["typed"])
  assert.deepEqual(w.d.history.map(item => item.id), [first])
  assert.deepEqual(w.d.calls.filter(call => call[1] === "inbox.cancel").map(call => call[2].inboxID), [first, second])
  assert.deepEqual(w.drafts, [[CHAT_A, "Withdraw my words."]])
  assert.equal(w.d.calls.some(call => call[1] === "interrupt"), false)
})

for (const result of ["pending", "delivered", "unknown"] as const) {
  test(`desktop Live: a lost admission receipt with ID lookup ${result} never resends or guesses`, async () => {
    const w = liveWindow()
    await onAndListening(w)
    w.d.running(true)
    let posted = ""
    w.d.pending.push({id: "typed", payload: {text: "Same exact words."}})
    w.d.server.client.session.prompt = async (input: any) => {
      w.d.calls.push(["first", "prompt", input])
      posted = input.id
      if (result === "pending") w.d.pending.push({id: input.id, payload: {text: input.text}})
      if (result === "delivered") w.d.history.push({id: input.id, text: input.text, type: "user"})
      throw new Error("The connection lost the HTTP reply.")
    }
    w.ipc.turn(1, "Same exact words.")
    await tick()
    assert.equal(w.live.busy, result !== "unknown")
    if (result === "delivered") {
      reply(w, "unverified", "History alone cannot own this voice.")
      assert.equal(w.live.ownsMessage(CHAT_A, "unverified"), false)
    }
    await w.live.stop()
    assert.equal(w.d.calls.filter(call => call[1] === "prompt").length, 1)
    assert.deepEqual(w.d.pending.map(item => item.id), ["typed"])
    assert.deepEqual(w.d.calls.filter(call => call[1] === "inbox.cancel").map(call => call[2].inboxID), result === "pending" ? [posted] : [])
    assert.deepEqual(w.drafts, result === "pending" ? [[CHAT_A, "Same exact words."]] : [])
    if (result !== "pending")
      assert.ok(w.d.calls.some(call => call[1] === "message.get" && call[2].messageID === posted))
    if (result === "unknown") assert.ok(w.notes.some(note => /did not confirm this spoken message/.test(note)))
  })
}

test("desktop Live: Stop interrupts preflight but cannot provoke a second dispatch", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.d.running(true)
  let proceed!: () => void
  const wait = new Promise<void>(resolve => { proceed = resolve })
  const models = w.d.server.client.model.list
  w.d.server.client.model.list = async () => { await wait; return models() }
  w.ipc.turn(1, "Preflight should not submit.")
  await tick()
  w.d.running(false)
  w.d.durable("session.execution.interrupted", {reason: "user"})
  proceed()
  await tick()
  assert.equal(w.live.busy, true, "new speech can still start a new intentional turn")
  assert.deepEqual(w.drafts, [[CHAT_A, "Preflight should not submit."]])
  assert.equal(w.d.calls.some(call => ["prompt", "interrupt"].includes(call[1])), false)
  await w.live.stop()
})

test("desktop Live: a busy turn reaching the server just after idle stays queued and never triggers a wake", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.d.running(true)
  const models = w.d.server.client.model.list
  w.d.server.client.model.list = async () => { w.d.running(false); return models() }
  w.ipc.turn(1, "Queue across the transition.")
  await tick()
  assert.equal(w.d.calls.find(call => call[1] === "prompt")?.[2].resume, false)
  assert.equal(w.d.pending.length, 1)
  assert.deepEqual(w.d.history, [])
  await w.live.stop()
})

test("desktop Live: a delayed first receipt does not let a second busy-origin final wake an idle chat", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.d.running(true)
  const release = holdFirstReceipt(w)
  w.ipc.turn(1, "First finalized behind the old reply.")
  w.ipc.turn(2, "Second finalized behind the old reply.")
  await tick()
  assert.equal(w.d.pending.length, 1, "the second final is behind the first receipt")
  w.d.running(false)
  w.d.durable("session.execution.succeeded", {})
  release()
  await tick()
  assert.deepEqual(w.d.calls.filter(call => call[1] === "prompt").map(call => call[2].resume), [false, false])
  assert.equal(w.d.history.length, 0)
  assert.equal(w.d.pending.length, 2)
  await w.live.stop()
})

test("desktop Live: Off recovers an earlier withdrawn turn before a later finalized but unsubmitted turn", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.d.running(true)
  const release = holdFirstReceipt(w)
  w.ipc.turn(1, "I spoke first.")
  w.ipc.turn(2, "Then I spoke again.")
  await tick()
  const id = w.d.pending[0].id
  const stopping = w.live.stop()
  assert.deepEqual(w.drafts, [], "recovery waits to put earlier words before these words")
  release()
  await stopping
  assert.deepEqual(w.d.calls.filter(call => call[1] === "inbox.cancel").map(call => call[2].inboxID), [id])
  assert.equal(w.d.calls.filter(call => call[1] === "prompt").length, 1)
  assert.deepEqual(w.drafts, [[CHAT_A, "I spoke first. Then I spoke again."]])
})

test("desktop Live: shutdown stops capture and recovers only known unsent and withdrawn words", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.d.running(true)
  w.ipc.turn(1, "Withdraw this pending turn.")
  await tick()
  w.ipc.emit("live", {turnID: w.ipc.reserved, event: "speech_start", turn_id: 2})
  w.ipc.autoFinish = false
  w.d.durable("session.execution.interrupted", {reason: "shutdown"})
  w.ipc.emit("live", {turnID: w.ipc.reserved, event: "turn", turn_id: 2, text: "Keep these unsent words."})
  w.ipc.finish()
  await tick()
  assert.equal(w.live.busy, false)
  assert.deepEqual(w.drafts, [[CHAT_A, "Withdraw this pending turn. Keep these unsent words."]])
  assert.equal(w.d.calls.filter(call => call[1] === "prompt").length, 1)
  assert.equal(w.d.pending.length, 0)
})

test("desktop Live: a full native queue restores its withdrawn words before the overflowing final", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.d.running(true)
  const older = Array.from({length: 32}, (_, i) => `Spoken turn ${i + 1}.`)
  for (const [i, text] of older.entries()) w.ipc.turn(i + 1, text)
  await tick()
  assert.equal(w.d.pending.length, older.length)
  let proceed!: () => void
  const waiting = new Promise<void>(resolve => { proceed = resolve })
  const cancel = w.d.server.client.session.inbox.cancel
  w.d.server.client.session.inbox.cancel = async (input: any) => { await waiting; return cancel(input) }
  w.ipc.autoFinish = false
  w.ipc.turn(33, "Keep this last turn.")
  await tick()
  assert.equal(w.active.at(-1), false)
  assert.deepEqual(w.drafts, [], "the overflow never jumps ahead of the confirmed withdrawals")
  w.ipc.emit("live", {turnID: w.ipc.reserved, event: "turn", turn_id: 33, text: "Keep this last turn."})
  proceed()
  w.ipc.finish()
  await tick()
  assert.equal(w.live.busy, false)
  assert.equal(w.d.pending.length, 0)
  assert.equal(w.d.calls.filter(call => call[1] === "prompt").length, older.length)
  assert.deepEqual(w.drafts, [[CHAT_A, [...older, "Keep this last turn."].join(" ")]])
})

test("desktop Live: Off on a same-ID replacement cannot mutate either connection even in foreground-only mode", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.d.running(true)
  w.ipc.turn(1, "Accepted by the original connection.")
  await tick()
  assert.ok(w.live.showsWordsIn(w.d.session))
  w.d.restartServer()
  assert.equal(w.live.showsWordsIn(w.d.session), false)
  await w.live.stop()
  assert.equal(w.d.calls.some(call => call[0] === "second" || call[1] === "inbox.cancel"), false)
  assert.equal(w.d.pending.length, 1)
  assert.deepEqual(w.drafts, [])
  assert.ok(w.notes.some(note => /did not confirm that Live's waiting message was cancelled/.test(note)))
})

test("desktop Live: OFF drains the last turn into that chat's draft (keyed by server and chat) and never sends it", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.ipc.autoFinish = false
  const stopping = w.live.toggle()
  assert.equal(w.notes.at(-1), LIVE_OFF_NOTICE)
  await tick()
  assert.ok(w.ipc.calls.find(call => call[0] === "dictation" && call[1].action === "stop"), "a graceful stop drains the final turn")
  w.ipc.finish("one more thing")
  await stopping
  assert.deepEqual(w.drafts, [[CHAT_A, "one more thing"]])
  assert.equal(w.d.calls.filter(call => call[1] === "prompt").length, 0)
  assert.equal(w.live.busy, false)
  assert.equal(w.active.at(-1), false)
  assert.equal(w.ipc.reserved, undefined, "the microphone reservation is released")
  assert.equal(w.ipc.listenerCount("live") + w.ipc.listenerCount("dictation"), 0, "no listener left behind")
  assert.deepEqual(timeoutNotes(w.notes), [])
})

test("desktop Live: switching chats stops Live and keeps unsent words for the original chat", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.ipc.autoFinish = false
  w.d.route({ id: "ses-b", server: w.d.server })
  w.live.checkRoute()
  await tick()
  w.ipc.finish("words for chat A")
  await tick(8)
  assert.equal(w.live.busy, false)
  assert.deepEqual(w.drafts, [[CHAT_A, "words for chat A"]])
  assert.match(w.notes.at(-1)!, /switched chats/)
  assert.equal(w.d.calls.filter(call => call[1] === "prompt").length, 0)
})

test("desktop Live: the same session ID on another server is a chat switch, and the words stay keyed to the first server", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.ipc.autoFinish = false
  w.d.route({ id: "ses-a", server: { id: "http://other:4096" } })
  w.live.checkRoute()
  await tick()
  w.ipc.finish("only for the sidecar chat")
  await tick(8)
  assert.equal(w.live.busy, false)
  assert.deepEqual(w.drafts, [[CHAT_A, "only for the sidecar chat"]])
  assert.match(w.notes.at(-1)!, /switched chats/)
})

for (const [name, next] of [
  ["a different model", { providerID: "openai", modelID: "gpt-5" }],
  ["a different variant of the same model", { providerID: "anthropic", modelID: "claude-sonnet", variant: "high" }],
  ["no model available any more", undefined],
] as const) {
  test(`desktop Live: ${name} stops Live with a message`, async () => {
    const w = liveWindow()
    await onAndListening(w)
    w.d.select(next)
    w.live.checkRoute()
    await tick(8)
    assert.equal(w.live.busy, false)
    assert.match(w.notes.at(-1)!, /selected model changed/)
    assert.deepEqual(timeoutNotes(w.notes), [])
  })
}

test("desktop Live: a `default` variant is the same selection as no variant", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.d.select({ providerID: "anthropic", modelID: "claude-sonnet", variant: "default" })
  w.live.checkRoute()
  await tick()
  assert.equal(w.live.busy, true)
  await w.live.stop()
})

test("desktop Live: a model change while Live is still starting refuses to start", async () => {
  const w = liveWindow()
  w.setBeforeStart(async () => { w.d.select({ providerID: "openai", modelID: "gpt-5" }) })
  await w.live.toggle()
  assert.equal(w.live.busy, false)
  assert.match(w.notes.at(-1)!, /model changed while Live was starting/)
  assert.equal(w.ipc.calls.filter(call => call[0] === "dictation").length, 0, "no microphone opened")
})

test("desktop Live: if the stop never reaches main, Live asks main to abandon and waits for its answer", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.ipc.reject.add("stop")
  await w.live.stop()
  const actions = w.ipc.calls.filter(call => call[0] === "dictation").map(call => call[1].action)
  assert.deepEqual(actions, ["start", "stop", "abandon"])
  assert.equal(w.ipc.reserved, undefined, "main confirmed the abandon and released the microphone")
  assert.equal(w.live.busy, false)
})

test("desktop Live: if neither stop nor abandon is confirmed, Live keeps listening for main until the deadline and says so", async () => {
  const w = liveWindow({ drainTimeoutMs: 50 })
  await onAndListening(w)
  w.ipc.reject.add("stop")
  w.ipc.reject.add("abandon")
  const started = Date.now()
  await w.live.stop()
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.ok(Date.now() - started >= 40, "it did not pretend the capture closed")
  assert.equal(w.live.busy, false)
  assert.ok(w.notes.some(note => note === LIVE_UNCONFIRMED_CLOSE), "the unconfirmed close is reported")
  assert.ok(!w.notes.some(note => /terminated the helper/.test(note)), "never claims a termination it did not see")
  assert.equal(w.ipc.listenerTotal(), 0, "the capture's listeners are removed")
})

test("desktop Live: an abandon that never answers still ends the capture after its bound, and says so", async () => {
  const w = liveWindow({ drainTimeoutMs: 50 })
  await onAndListening(w)
  w.ipc.hang.add("stop")
  w.ipc.hang.add("abandon")
  await w.live.stop()
  await new Promise(resolve => setTimeout(resolve, 200))
  assert.equal(w.live.busy, false)
  assert.equal(w.ipc.listenerTotal(), 0, "no listener left pending")
  assert.ok(w.notes.some(note => note === LIVE_UNCONFIRMED_CLOSE))
})

test("desktop Live: a stop refused for another reason is not taken as closed; Live asks main to abandon", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.ipc.refuse.set("stop", "The voice helper is busy.")
  await w.live.stop()
  const actions = w.ipc.calls.filter(call => call[0] === "dictation").map(call => call[1].action)
  assert.deepEqual(actions, ["start", "stop", "abandon"])
  assert.equal(w.ipc.reserved, undefined, "released only after main confirmed the abandon")
  assert.equal(w.ipc.listenerTotal(), 0)
})

test("desktop Live: replies of an earlier run stay Live's after a later start is refused", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.ipc.turn(1, "First")
  await tick()
  reply(w, "earlier-reply", "Answer. ")
  await tick()
  assert.ok(w.live.ownsMessage(CHAT_A, "earlier-reply"))
  w.ipc.finishSpeech()
  w.d.running(false)
  await w.live.stop()
  // A refused restart (busy chat) must not forget the earlier reply.
  w.d.running(true)
  await w.live.toggle()
  assert.equal(w.live.busy, false)
  assert.ok(w.live.ownsMessage(CHAT_A, "earlier-reply"), "a late text.ended for it is still recognised")
  assert.equal(w.live.ownsMessage(CHAT_A, "someone-elses-reply"), false)
  // The same message ID in another server's chat is an ordinary reply, not Live's.
  assert.equal(w.live.ownsMessage("http://other:4096\nses-a", "earlier-reply"), false)
  // Many refused starts own nothing new, so they cannot evict the record.
  for (let i = 0; i < 12; i++) await w.live.toggle()
  assert.equal(w.live.busy, false)
  assert.ok(w.live.ownsMessage(CHAT_A, "earlier-reply"), "still recognised after 12 refused starts")
})

test("desktop Live: a cancel of Live's pending message that never answers cannot hold OFF open", async () => {
  const w = liveWindow({ drainTimeoutMs: 50 })
  w.d.deliver(false)                       // the chat is busy: Live's turn is only queued
  await onAndListening(w)
  w.ipc.turn(1, "Go")
  await tick()
  assert.deepEqual(w.d.pending.map(item => item.payload.text), ["Go"])
  w.d.server.client.session.inbox.cancel = () => new Promise(() => {})
  const started = Date.now()
  await w.live.stop()
  assert.ok(Date.now() - started < 2000)
  assert.equal(w.live.busy, false)
  assert.ok(w.notes.some(note => /did not confirm that Live's waiting message was cancelled/.test(note)))
})

test("desktop Live: a phrase superseded by main's `ready` lets Live continue; a lost `ready` is bounded", async () => {
  const w = liveWindow({ speechTimeoutMs: 50 })
  await onAndListening(w)
  w.ipc.turn(1, "Go")
  await tick()
  reply(w, "r", "First phrase. Second phrase. ")
  await tick()
  assert.deepEqual(w.ipc.spokenTexts(), ["First phrase."])
  // Main ends a superseded request with `ready`; Live moves to its next phrase.
  w.ipc.emit("speech", { requestID: w.ipc.calls.find(c => c[0] === "speak")[1].requestID, sessionID: "ses-a", phase: "ready" })
  await tick()
  assert.deepEqual(w.ipc.spokenTexts(), ["First phrase.", "Second phrase."])
  // No terminal event at all: the phrase times out, that exact player is told
  // to stop, and Live reports it instead of hanging.
  const second = w.ipc.calls.filter(c => c[0] === "speak")[1][1].requestID
  await new Promise(resolve => setTimeout(resolve, 80))
  await tick()
  assert.ok(w.ipc.calls.some(c => c[0] === "stopSpeech" && c[1].requestID === second), "the timed-out playback was stopped")
  assert.ok(w.notes.some(note => /Local speech did not finish/.test(note)))
  assert.equal(w.live.busy, false)
})

test("desktop Live: one chunk playing past the base deadline completes normally", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const w = liveWindow()
  await onAndListening(w)
  w.ipc.turn(1, "Go")
  await tick()
  reply(w, "r", "One long sentence. ")
  await tick()
  const requestID = w.ipc.calls.find(call => call[0] === "speak")[1].requestID
  // Only two real progress records; the clip lasts 105 seconds, not 90 or less.
  w.ipc.emit("speech", { requestID, sessionID: "ses-a", phase: "playing", chunk: 0, seconds: 105 })
  t.mock.timers.tick(108_000)
  w.ipc.emit("speech", { requestID, sessionID: "ses-a", phase: "played", chunk: 0 })
  // 196s is past playing's deadline (195s); played is what keeps it alive.
  t.mock.timers.tick(88_000)
  await tick()
  assert.ok(!w.notes.some(note => /Local speech did not finish/.test(note)), "neither playback nor completion times out")
  assert.ok(!w.ipc.calls.some(c => c[0] === "stopSpeech"))
  assert.equal(w.live.busy, true)
  w.ipc.finishSpeech()
  await tick()
  await w.live.stop()
})
test("desktop Live: the window sends settled sentence boundaries alongside a batch", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.ipc.turn(1, "Go")
  await tick()
  reply(w, "r", "First. Second sentence. Third sentence. ")
  await tick()
  const spoken = () => w.ipc.calls.filter(c => c[0] === "speak").map(c => c[1])
  assert.deepEqual(spoken().map(s => s.text), ["First."])
  assert.equal(spoken()[0].phrases, undefined)
  w.ipc.finishSpeech()
  await tick()
  assert.deepEqual(spoken()[1].phrases, ["Second sentence.", "Third sentence."])
  assert.equal(spoken()[1].text, "Second sentence. Third sentence.")
  await w.live.stop()
})

test("desktop Live: a stuck player stops after its announced duration plus the base deadline", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const w = liveWindow()
  await onAndListening(w)
  w.ipc.turn(1, "Go")
  await tick()
  reply(w, "r", "One sentence that is long. ")
  await tick()
  const requestID = w.ipc.calls.find(call => call[0] === "speak")[1].requestID
  const emit = (extra: object) =>
    w.ipc.emit("speech", { requestID, sessionID: "ses-a", phase: "playing", chunk: 0, seconds: 105, ...extra })
  emit({})
  t.mock.timers.tick(194_999)
  assert.ok(!w.notes.some(note => /Local speech did not finish/.test(note)))
  emit({}) // duplicate start cannot extend the deadline
  emit({ sessionID: "ses-b", chunk: 1 })
  emit({ requestID: "old-request", chunk: 1 })
  emit({ phase: "played", chunk: 1 }) // unrelated completion
  t.mock.timers.tick(1)
  await tick()
  assert.ok(w.notes.some(note => /Local speech did not finish/.test(note)), "a stuck player is still caught")
  assert.ok(w.ipc.calls.some(call => call[0] === "stopSpeech" && call[1].requestID === requestID))
})

test("desktop Live: an implausible duration cannot prolong a stuck request", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const w = liveWindow()
  await onAndListening(w)
  w.ipc.turn(1, "Go")
  await tick()
  reply(w, "r", "One sentence. ")
  await tick()
  const requestID = w.ipc.calls.find(call => call[0] === "speak")[1].requestID
  w.ipc.emit("speech", { requestID, sessionID: "ses-a", phase: "playing", chunk: 0, seconds: 10000 })
  t.mock.timers.tick(90_000)
  await tick()
  assert.ok(w.ipc.calls.some(c => c[0] === "stopSpeech" && c[1].requestID === requestID))
})
test("desktop Live: a busy chat refuses to start and releases the microphone", async () => {
  const w = liveWindow()
  w.d.running(true)
  await w.live.toggle()
  await tick()
  assert.equal(w.live.busy, false)
  assert.ok(w.notes.some(note => /Wait for the current OpenCode response/.test(note)))
  assert.equal(w.ipc.calls.filter(call => call[0] === "dictation").length, 0, "no microphone opened")
})

test("desktop Live: no open chat means no Live and a plain hint", async () => {
  const w = liveWindow()
  w.d.route(undefined)
  await w.live.toggle()
  assert.equal(w.live.busy, false)
  assert.match(w.notes.at(-1)!, /Open a chat/)
})

test("desktop Live: the settings switch is idempotent and muting never sends a speak", async () => {
  const w = liveWindow()
  await w.live.set(false)
  assert.equal(w.ipc.calls.length, 0)
  await w.live.set(true)
  await w.live.set(true)
  assert.equal(w.ipc.calls.filter(call => call[0] === "dictation" && call[1].action === "start").length, 1)
  w.live.setMuted(true)
  w.ipc.listening()
  w.ipc.turn(1, "Quiet please")
  await tick()
  reply(w, "m", "Silent reply. ")
  await tick()
  assert.deepEqual(w.ipc.spokenTexts(), [])
  w.d.running(false)
  await w.live.set(false)
  assert.equal(w.live.busy, false)
})

test("desktop Live: a helper failure turns Live off with the helper's message", async () => {
  const w = liveWindow()
  await onAndListening(w)
  w.ipc.emit("dictation", { turnID: w.ipc.reserved, sessionID: "ses-a", phase: "error", detail: "Live Voice needs the local ASR worker." })
  await tick(8)
  assert.equal(w.live.busy, false)
  assert.ok(w.notes.some(note => /needs the local ASR worker/.test(note)))
})

test("desktop Live: a main process loaded before Live is refused by a read-only check before anything starts", async () => {
  // Owner report 2026-12-05: the renderer reloaded the new code, main kept the
  // old one, which ran plain dictation while the pill said "listening".
  const w = liveWindow()
  w.ipc.outdatedMain = true
  await w.live.toggle()
  await tick(8)
  assert.equal(w.live.busy, false, "Live does not stay on")
  assert.deepEqual(w.ipc.calls.map(call => call[0]), ["status"], "only the read-only check ran: no capture, no speech")
  assert.equal(w.prepared(), 0, "dictation and read-aloud were not touched")
  assert.ok(!w.phases.includes("listening"))
  assert.ok(w.notes.includes(LIVE_MAIN_OUTDATED), "the toast names the version mismatch and the restart")
  assert.equal(w.d.calls.filter(call => call[1] === "prompt").length, 0, "nothing is sent")
  assert.equal(w.released(), 1, "the speaker and microphone are reported free once")
})

test("desktop Live: a main that can listen but drops the new speech fields is refused before capture", async () => {
  const w = liveWindow()
  w.ipc.oldLiveSpeech = true
  await w.live.toggle()
  assert.equal(w.prepared(), 0)
  assert.equal(w.ipc.calls.filter(c => c[0] === "dictation").length, 0)
  assert.equal(w.live.busy, false)
  assert.ok(w.notes.some(note => /different versions.*Nothing was recorded or sent/.test(note)))
})

test("desktop Live: capture events are held until main confirms Live; an early `listening` never shows before that", async () => {
  const w = liveWindow()
  let phasesAtAnswer: string[] = []
  w.ipc.beforeStartAnswer = () => { w.ipc.listening(); phasesAtAnswer = [...w.phases] }
  await w.live.toggle()
  await tick(8)
  assert.ok(!phasesAtAnswer.includes("listening"), "not shown while the start answer is pending")
  assert.ok(w.phases.includes("listening"), "delivered once main confirmed Live")
  assert.equal(w.live.busy, true)
  await w.live.stop(false)
})

test("desktop Live: a start without the Live echo drops held events and ends the turn through the confirmed abandon", async () => {
  const w = liveWindow()
  w.ipc.noEcho = true
  w.ipc.beforeStartAnswer = () => w.ipc.listening()
  await w.live.toggle()
  await tick(12)
  assert.ok(!w.phases.includes("listening"), "the held `listening` is never shown")
  assert.ok(w.ipc.calls.some(([name, input]) => name === "dictation" && input.action === "abandon"))
  assert.equal(w.ipc.reserved, undefined, "main confirmed the turn was abandoned")
  assert.ok(w.notes.includes(LIVE_MAIN_MISMATCH_STOPPED))
  assert.ok(!w.notes.includes(LIVE_UNCONFIRMED_CLOSE))
  assert.equal(w.live.busy, false)
  assert.equal(w.d.calls.filter(call => call[1] === "prompt").length, 0)
})

test("desktop Live: an acknowledged abandon whose recorder keeps running is never reported as stopped", async () => {
  const w = liveWindow()
  w.ipc.noEcho = true
  w.ipc.recorderLingers = true // main answers abandon at once; the recorder never goes away
  await w.live.toggle()
  await new Promise(resolve => setTimeout(resolve, 450)) // past the 300 ms release bound
  await tick(8)
  assert.ok(w.ipc.calls.some(([name, input]) => name === "dictation" && input.action === "abandon"))
  assert.ok(w.notes.includes(LIVE_UNCONFIRMED_CLOSE))
  assert.ok(w.notes.includes(LIVE_MAIN_MISMATCH_UNCONFIRMED))
  assert.ok(!w.notes.includes(LIVE_MAIN_MISMATCH_STOPPED), "an acknowledgement alone is not proof the microphone stopped")
  assert.equal(w.live.busy, false)
})

test("desktop Live: an acknowledged abandon whose status check never answers still ends, reported as unconfirmed", async () => {
  const w = liveWindow()
  w.ipc.noEcho = true
  w.ipc.statusDelayAfterAbandon = Infinity // main acks abandon; every later status request hangs
  await w.live.toggle()
  await new Promise(resolve => setTimeout(resolve, 450)) // past the 300 ms release bound
  await tick(8)
  assert.ok(w.ipc.calls.some(([name, input]) => name === "dictation" && input.action === "abandon"))
  assert.equal(w.live.busy, false, "Live does not stay busy")
  assert.ok(w.notes.includes(LIVE_UNCONFIRMED_CLOSE))
  assert.ok(w.notes.includes(LIVE_MAIN_MISMATCH_UNCONFIRMED))
  assert.ok(!w.notes.includes(LIVE_MAIN_MISMATCH_STOPPED))
})

test("desktop Live: a release answer that arrives after the deadline is ignored", async () => {
  const w = liveWindow()
  w.ipc.noEcho = true
  w.ipc.statusDelayAfterAbandon = 500 // the recorder is gone, but the answer comes too late
  await w.live.toggle()
  await new Promise(resolve => setTimeout(resolve, 700))
  await tick(8)
  assert.equal(w.live.busy, false)
  assert.ok(w.notes.includes(LIVE_MAIN_MISMATCH_UNCONFIRMED), "decided at the deadline")
  assert.ok(!w.notes.includes(LIVE_MAIN_MISMATCH_STOPPED), "the late reply does not change it")
  assert.equal(w.notes.filter(note => note === LIVE_UNCONFIRMED_CLOSE).length, 1, "reported once")
})

test("desktop Live: an abandon is reported as stopped only after main shows the recorder gone", async () => {
  const w = liveWindow()
  w.ipc.noEcho = true
  w.ipc.recorderLingers = true
  await w.live.toggle()
  await tick(8)
  assert.ok(!w.notes.includes(LIVE_MAIN_MISMATCH_STOPPED), "not while the recorder still runs")
  setTimeout(() => w.ipc.releaseRecorder(), 100)
  await new Promise(resolve => setTimeout(resolve, 300))
  await tick(8)
  assert.ok(w.notes.includes(LIVE_MAIN_MISMATCH_STOPPED))
  assert.ok(!w.notes.includes(LIVE_UNCONFIRMED_CLOSE))
})

test("desktop Live: a start reply rejected after main reserved capture abandons that turn and verifies release", async () => {
  const w = liveWindow()
  w.ipc.rejectStartAfterReserve = true
  w.ipc.recorderLingers = true // the recorder is still running when the abandon is acknowledged
  w.ipc.beforeStartAnswer = () => w.ipc.listening()
  await w.live.toggle()
  await tick(8)
  const start = w.ipc.calls.find(([name, input]) => name === "dictation" && input.action === "start")
  const abandon = w.ipc.calls.find(([name, input]) => name === "dictation" && input.action === "abandon")
  assert.equal(abandon?.[1].turnID, start?.[1].turnID, "the exact turn is abandoned")
  assert.ok(!w.phases.includes("listening"), "the held `listening` is dropped")
  assert.ok(!w.notes.includes(LIVE_START_LOST_STOPPED), "not reported stopped while the recorder still runs")
  setTimeout(() => w.ipc.releaseRecorder(), 100)
  await new Promise(resolve => setTimeout(resolve, 300))
  await tick(8)
  assert.ok(w.notes.includes(LIVE_START_LOST_STOPPED), "stopped once the release is verified")
  assert.equal(w.live.busy, false)
  assert.equal(w.d.calls.filter(call => call[1] === "prompt").length, 0)
})

test("desktop Live: a start that records but never answers is bounded: held events are dropped and that turn is abandoned", async () => {
  const w = liveWindow()
  w.ipc.hang.add("start")
  w.ipc.beforeStartAnswer = () => w.ipc.listening() // main is capturing; its answer is lost
  await w.live.toggle()
  await tick(8)
  assert.ok(!w.phases.includes("listening"), "no listening while the start answer is missing")
  await new Promise(resolve => setTimeout(resolve, 300)) // past the 150 ms start bound
  await tick(8)
  const abandons = w.ipc.calls.filter(([name, input]) => name === "dictation" && input.action === "abandon")
  const start = w.ipc.calls.find(([name, input]) => name === "dictation" && input.action === "start")
  assert.equal(abandons[0]?.[1].turnID, start?.[1].turnID, "the specific turn is abandoned")
  assert.equal(w.ipc.reserved, undefined)
  assert.ok(w.notes.includes(LIVE_START_LOST_STOPPED))
  assert.ok(!w.phases.includes("listening"))
  assert.equal(w.live.busy, false)
  assert.equal(w.d.calls.filter(call => call[1] === "prompt").length, 0)
})

test("desktop Live: without the echo and without a confirmed abandon, the message says the stop is unconfirmed", async () => {
  const w = liveWindow()
  w.ipc.noEcho = true
  w.ipc.hang.add("abandon")
  await w.live.toggle()
  await tick(4)
  await new Promise(resolve => setTimeout(resolve, 150)) // the fake's abandon bound is 100 ms
  await tick(8)
  assert.ok(w.notes.includes(LIVE_UNCONFIRMED_CLOSE))
  assert.ok(w.notes.includes(LIVE_MAIN_MISMATCH_UNCONFIRMED))
  assert.ok(!w.notes.includes(LIVE_MAIN_MISMATCH_STOPPED), "never claims the microphone stopped")
  assert.equal(w.live.busy, false)
})

test("desktop Live: window teardown stops quietly and releases the microphone", async () => {
  const w = liveWindow()
  await onAndListening(w)
  const notes = w.notes.length
  await w.live.stop(false)
  assert.equal(w.notes.length, notes, "no OFF toast on window teardown")
  assert.equal(w.live.busy, false)
  assert.equal(w.ipc.reserved, undefined)
})

test("desktop Live draft queue keeps words per chat and joins later words", () => {
  const queue = new LiveDraftQueue()
  queue.add(CHAT_A, "first part")
  queue.add(CHAT_A, "second part")
  queue.add("http://other:4096\nses-a", "other server, same ID")
  queue.add("sidecar\nses-c", "   ")
  assert.equal(queue.take(CHAT_A), "first part second part")
  assert.equal(queue.take(CHAT_A), undefined)
  assert.equal(queue.has("http://other:4096\nses-a"), true)
  assert.equal(queue.has("sidecar\nses-c"), false)
})

test("liveChatKey and liveModelPin", () => {
  assert.equal(liveChatKey({ id: "ses-a", server: { id: "sidecar" } }), CHAT_A)
  assert.equal(liveChatKey(undefined), undefined)
  assert.deepEqual(liveModelPin({ providerID: "p", modelID: "m", variant: "default" }), { providerID: "p", modelID: "m" })
  assert.deepEqual(liveModelPin({ providerID: "p", modelID: "m", variant: "high" }), { providerID: "p", modelID: "m", variant: "high" })
  assert.equal(liveModelPin(undefined), undefined)
})

test("desktop Live: the speaker is reported released exactly once, after a refused start has fully ended", async () => {
  const w = liveWindow()
  // Hold the model check open, then refuse it (the model is disabled).
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const list = w.d.server.client.model.list
  w.d.server.client.model.list = async () => { await gate; return { data: [] } }
  const starting = w.live.toggle()
  await tick()
  assert.equal(w.live.busy, true, "still preparing while the model check is pending")
  assert.equal(w.released(), 0)
  release()
  await starting
  await tick()
  assert.equal(w.live.busy, false)
  assert.equal(w.released(), 1, "released once the refused start fully ended")
  w.d.server.client.model.list = list
  // A normal run and stop report it once more.
  await onAndListening(w)
  assert.equal(w.released(), 1)
  await w.live.stop()
  assert.equal(w.released(), 2)
})
