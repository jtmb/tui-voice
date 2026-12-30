import {mock, test} from "node:test"
import assert from "node:assert/strict"
import {LiveConversationMode} from "../live_mode.ts"
import {createOpenCodeLiveAdapter} from "../opencode_live.ts"

function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return {promise, resolve, reject}
}
const settled = () => new Promise<void>(resolve => setImmediate(resolve))

async function within<T>(promise: Promise<T>, ms = 2000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timed out")), ms)
    })])
  } finally { if (timer) clearTimeout(timer) }
}

function fixture(options: {drainTimeoutMs?: number; captureCancelEnds?: boolean} = {}) {
  let route = "chat-a"
  let running = false
  // When set, the chat status reads this instead of idle/running (e.g. unreadable).
  let statusOverride: string | undefined
  let beginCapture = () => {}
  let captureEvent: (event: any) => void = () => {}
  // The server acknowledges the id Live sent; with autoDeliver it also delivers it.
  let autoDeliver = true
  let admission = async (input: any) => ({id: input.id ?? "input-1", sessionID: input.sessionID})
  let captureDone = deferred()
  const heard: string[] = []
  const restored: [string, string][] = []
  const prompts: any[] = []
  const interrupted: string[] = []
  // Messages still pending in the chat's inbox; empty means every turn was delivered.
  const pending: any[] = []
  const cancelled: string[] = []
  const errors: any[] = []
  const states: string[] = []
  const active: boolean[] = []
  const destinations: any[] = []
  const views: [string, string][] = []
  let speechStopped = 0
  let captureStopped = 0
  let captureCancelled = 0
  let captures = 0
  const listeners = new Map<string, (event: any) => void>()
  const provider = {id: "local", settings: {baseURL: "http://localhost:8080/v1"}}
  const context = {
    ui: {router: {current: () => ({type: "session", sessionID: route})},
      model: {current: () => ({providerID: "local", modelID: "chat"})}},
    data: {session: {status: () => statusOverride ?? (running ? "running" : "idle")},
      on: (name: string, fn: (event: any) => void) => {
        listeners.set(name, fn)
        return () => listeners.delete(name)
      }},
    client: {
      session: {
        get: async () => ({id: "chat-a", location: {directory: "/project"}, model: {providerID: "local", id: "chat"}}),
        switchModel: async () => {},
        prompt: async (input: any) => {
          prompts.push(input); running = true
          if (autoDeliver && input.id) {
            queueMicrotask(() => listeners.get("session.inbox.delivered")?.({
              type: "session.inbox.delivered", data: {sessionID: input.sessionID, inboxID: input.id}, durable: {seq: 0},
            }))
          }
          return admission(input)
        },
        interrupt: async ({sessionID}: any) => { interrupted.push(sessionID); running = false; return {interrupted: true} },
        inbox: {
          list: async () => pending.slice(),
          cancel: async ({inboxID}: any) => {
            const index = pending.findIndex(item => item.id === inboxID)
            if (index < 0) throw new Error("not pending")
            cancelled.push(inboxID)
            pending.splice(index, 1)
          },
        },
        // Exact history, as the host keeps it: a prompted message that left the inbox without being cancelled
        // was delivered; anything else is a genuine missing-message answer.
        message: {
          get: async ({messageID}: any) => {
            if (prompts.some(item => item.id === messageID) && !pending.some(item => item.id === messageID) &&
                !cancelled.includes(messageID)) return {id: messageID, type: "user"}
            throw Object.assign(new Error("missing"), {_tag: "MessageNotFoundError", status: 404})
          },
        },
      },
      provider: {get: async () => ({data: provider})},
      model: {list: async () => ({data: [{providerID: "local", id: "chat", enabled: true}]})},
    },
  }
  const mode = new LiveConversationMode(createOpenCodeLiveAdapter(context), {
    listen: emit => {
      captures++
      // Unmute opens a new capture: each one has its own end.
      if (captures > 1) captureDone = deferred()
      const done = captureDone
      captureEvent = emit
      beginCapture()
      return {done: done.promise, stop: () => { captureStopped++ },
        cancel: () => { captureCancelled++; if (options.captureCancelEnds ?? true) done.resolve() }}
    },
    warm: () => {},
    speak: async text => { heard.push(text) },
    stopSpeech: () => { speechStopped++ },
  }, {
    active: value => active.push(value), state: value => states.push(value),
    error: error => errors.push(error), restoreDraft: (id, text) => restored.push([id, text]),
    destination: value => destinations.push(value),
    view: (_id, text, status) => views.push([text, status]),
  }, options)
  return {views, mode, prompts, heard, restored, errors, interrupted, pending, cancelled, listeners, states, active, destinations, provider, context,
    emit: (name: string, data: any, seq: number) => listeners.get(name)?.({type: name, data: {sessionID: "chat-a", ...data}, durable: {seq}}),
    capture: (event: string, turn_id: number, text?: string) => captureEvent({event, turn_id, text}),
    endCapture: () => captureDone.resolve(),
    failCapture: (error: Error) => captureDone.reject(error),
    captureStarted: (fn: () => void) => { beginCapture = fn },
    admit: (fn: typeof admission) => { admission = fn },
    deliver: (value: boolean) => { autoDeliver = value },
    status: (value: string | undefined) => { statusOverride = value },
    running: (value: boolean) => { running = value },
    route: (id: string) => { route = id },
    counts: () => ({captures, speechStopped, captureStopped, captureCancelled}),
  }
}

test("Live puts its spoken-reply note in the chat's instructions on start and removes it on stop", async () => {
  for (const failRemove of [false, true]) {
    const f = fixture({drainTimeoutMs: 200})
    const entries: string[] = []
    ;(f.context.client.session as any).instructions = {entry: {
      put: async (input: any) => { entries.push(`put ${input.sessionID} ${input.key}`) },
      remove: async (input: any) => {
        entries.push(`remove ${input.sessionID} ${input.key}`)
        if (failRemove) throw new Error("server refused")
      },
    }}
    await f.mode.start("chat-a")
    assert.deepEqual(entries, ["put chat-a tui-voice-live-reply-style"], "added once, before any turn")
    f.capture("speech_start", 1); f.capture("speech_end", 1); f.capture("turn", 1, "Hello there.")
    await settled()
    assert.equal(f.prompts.length, 1)
    assert.equal(f.prompts[0].files, undefined, "no attachment on the spoken message")
    const stopping = f.mode.stop()
    f.endCapture()
    await stopping
    assert.deepEqual(entries.at(-1), "remove chat-a tui-voice-live-reply-style")
    assert.equal(entries.filter(entry => entry.startsWith("put")).length, 1, "one put per Live run, not per turn")
    const reported = f.errors.map(error => String(error?.message ?? error)).filter(text => /spoken-reply note/.test(text))
    assert.equal(reported.length, failRemove ? 1 : 0, "a note left behind is reported once")
  }
})

test("a style write that never answers cannot hold Live's start or Off open", async () => {
  const f = fixture({drainTimeoutMs: 60})
  const calls: string[] = []
  ;(f.context.client.session as any).instructions = {entry: {
    put: (_input: any, options: any) => { calls.push("put"); return new Promise((_resolve, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("aborted")))) },
    remove: () => { calls.push("remove"); return new Promise(() => {}) },
  }}
  await within(f.mode.start("chat-a"), 2000) // start finishes despite a silent host
  f.capture("speech_start", 1); f.capture("speech_end", 1); f.capture("turn", 1, "Still works.")
  await settled()
  assert.equal(f.prompts.length, 1, "Live still sends the turn")
  const stopping = f.mode.stop()
  f.endCapture()
  await within(stopping, 2000) // Off finishes despite a silent host
  assert.deepEqual(calls, ["put", "remove"], "an unanswered write may have landed, so removal is still tried")
  assert.equal(f.errors.filter(error => /spoken-reply note/.test(String(error?.message ?? error))).length, 0,
    "a note that may never have been written is not reported as left behind")
})

test("a rejected style write is not removed or reported on Off", async () => {
  const f = fixture({drainTimeoutMs: 200})
  const calls: string[] = []
  ;(f.context.client.session as any).instructions = {entry: {
    put: async () => { calls.push("put"); throw new Error("refused") },
    remove: async () => { calls.push("remove") },
  }}
  await f.mode.start("chat-a")
  const stopping = f.mode.stop()
  f.endCapture()
  await stopping
  assert.deepEqual(calls, ["put"])
  assert.equal(f.errors.length, 0)
})

test("muting the microphone closes capture while Live stays on; unmuting listens again", async () => {
  mock.timers.enable({apis: ["setInterval"]})
  try {
  const f = fixture({drainTimeoutMs: 500})
  const mic: boolean[] = []
  ;(f.mode as any).hooks.micMuted = (value: boolean) => mic.push(value)
  await f.mode.start("chat-a")
  f.capture("listening", 0)
  assert.equal(f.counts().captures, 1)
  f.capture("speech_start", 1); f.capture("speech_end", 1); f.capture("turn", 1, "Explain it.")
  await settled()
  assert.equal(f.prompts.at(-1)?.text, "Explain it.")
  const muting = f.mode.setMicMuted(true)
  await settled()
  assert.equal(f.counts().captureStopped, 1, "mute asks the helper to stop listening")
  f.endCapture()
  await muting
  assert.equal(f.mode.active, true, "Live stays on while muted")
  assert.equal(f.mode.micMuted, true)
  assert.deepEqual(mic, [true])
  assert.equal(f.errors.length, 0, "a muted microphone is not a failure")
  // Replies still play while muted.
  f.emit("session.execution.started", {}, 1)
  f.emit("session.step.started", {assistantMessageID: "assistant-1"}, 2)
  f.emit("session.text.delta", {assistantMessageID: "assistant-1", ordinal: 0, delta: "Still speaking. "}, 3)
  await settled()
  assert.deepEqual(f.heard, ["Still speaking."])
  await f.mode.setMicMuted(true)
  assert.equal(f.counts().captures, 1, "a repeated mute does nothing")
  await f.mode.setMicMuted(false)
  assert.equal(f.counts().captures, 2, "unmute opens a new capture")
  assert.equal(f.mode.micMuted, false)
  assert.deepEqual(mic, [true, false])
  f.emit("session.text.ended", {assistantMessageID: "assistant-1", ordinal: 0, text: "Still speaking."}, 4)
  f.emit("session.execution.ended", {outcome: "succeeded"}, 5)
  await settled()
  f.running(false)
  await settled()
  // A reopened helper numbers its turns from 1 again; Live must not treat them as old.
  f.capture("speech_start", 1); f.capture("speech_end", 1); f.capture("turn", 1, "Back again.")
  for (let i = 0; i < 3; i++) { mock.timers.tick(1000); await settled() }
  assert.equal(f.prompts.at(-1)?.text, "Back again.")
  const stopping = f.mode.stop()
  f.endCapture()
  await stopping
  assert.equal(f.errors.length, 0)
  } finally { mock.timers.reset() }
})

test("a mute that closes the microphone mid-sentence never blocks later turns", async () => {
  mock.timers.enable({apis: ["setInterval"]})
  try {
    // Review 2026-12-07: a capture closed without its final left the open turn
    // in the controller, and every later turn waited behind it forever.
    const f = fixture({drainTimeoutMs: 500})
    await f.mode.start("chat-a")
    f.capture("listening", 0)
    f.capture("speech_start", 1)
    f.capture("partial", 1, "I was saying")
    const muting = f.mode.setMicMuted(true)
    await settled()
    f.endCapture() // closed with no final for turn 1
    await muting
    assert.deepEqual(f.restored, [["chat-a", "I was saying"]], "the unfinished words go back to the draft")
    await f.mode.setMicMuted(false)
    f.capture("speech_start", 1); f.capture("speech_end", 1); f.capture("turn", 1, "New question.")
    for (let i = 0; i < 3; i++) { mock.timers.tick(1000); await settled() }
    assert.deepEqual(f.prompts.map(prompt => prompt.text), ["New question."])
    const stopping = f.mode.stop()
    f.endCapture()
    await stopping
  } finally { mock.timers.reset() }
})

test("a capture that ends on its own while unmuted still fails Live", async () => {
  const f = fixture()
  await f.mode.start("chat-a")
  f.endCapture()
  await settled()
  assert.match(String(f.errors[0]?.message ?? f.errors[0]), /microphone stopped/)
})

test("the actual adapter, controller and mode wire capture to a local prompt and streamed speech", async () => {
  const f = fixture()
  await f.mode.start("chat-a")
  f.capture("speech_start", 1)
  f.capture("speech_end", 1)
  f.capture("turn", 1, "Explain the current function.")
  await settled()
  assert.equal(f.prompts[0].text, "Explain the current function.")
  f.emit("session.execution.started", {}, 1)
  f.emit("session.step.started", {assistantMessageID: "assistant-1"}, 2)
  f.emit("session.text.delta", {assistantMessageID: "assistant-1", ordinal: 0, delta: "It reads a file. "}, 3)
  await settled()
  assert.deepEqual(f.heard, ["It reads a file."])
  f.capture("speech_start", 2)
  await settled()
  assert.deepEqual(f.interrupted, [], "speaking never cancels the running reply (owner decision 2026-12-05)")
  f.emit("session.text.ended", {assistantMessageID: "assistant-1", ordinal: 0, text: "It reads a file. Old tail."}, 4)
  await settled()
  assert.deepEqual(f.heard, ["It reads a file."])
  const stopping = f.mode.stop()
  f.capture("speech_end", 2)
  f.capture("turn", 2, "Unsent final words")
  f.endCapture()
  await stopping
  assert.deepEqual(f.restored, [["chat-a", "Unsent final words"]])
  assert.equal(f.prompts.length, 1)
  assert.equal(f.mode.ownsMessage("assistant-1"), true,
    "ordinary read-aloud must continue suppressing a delayed final after Live is off")
  assert.equal(f.mode.busy, false)
  assert.equal(f.listeners.size, 0)
  assert.deepEqual(f.errors, [])
})

test("OFF while the spoken turn is still queued behind someone else's reply cancels only that message and returns its words once", async () => {
  const f = fixture()
  f.deliver(false)                       // a typed reply is running: the server only queues our turn
  await f.mode.start("chat-a")
  f.admit(async (input: any) => {
    f.pending.push({id: input.id, type: "user", payload: {text: input.text}})
    return {id: input.id, sessionID: input.sessionID}
  })
  f.capture("speech_start", 1); f.capture("speech_end", 1); f.capture("turn", 1, "Queued turn")
  await settled()
  assert.equal(f.prompts[0].delivery, "queue")
  assert.match(f.prompts[0].id, /^msg_/, "Live minted the id before sending")
  // The typed reply starts and ends while our message waits: it must not make it unreachable.
  f.emit("session.step.started", {assistantMessageID: "typed"}, 5)
  f.emit("session.execution.succeeded", {}, 6)
  const stopping = f.mode.stop()
  f.endCapture()
  await stopping
  assert.deepEqual(f.cancelled, [f.prompts[0].id], "the queued message was cancelled by its id")
  assert.deepEqual(f.interrupted, [], "the typed reply was never touched")
  assert.deepEqual(f.pending, [])
  assert.deepEqual(f.restored, [["chat-a", "Queued turn"]], "the words came back exactly once")
  assert.deepEqual(f.errors, [])
})

test("OFF after the spoken turn was delivered cancels nothing and never interrupts the chat", async () => {
  const f = fixture()
  await f.mode.start("chat-a")
  f.capture("speech_start", 1); f.capture("speech_end", 1); f.capture("turn", 1, "Delivered turn")
  await settled()
  f.emit("session.execution.started", {}, 1)
  const stopping = f.mode.stop()
  f.endCapture()
  await stopping
  assert.deepEqual(f.interrupted, [], "stopping running work is the chat's own Stop control")
  assert.deepEqual(f.cancelled, [])
  assert.deepEqual(f.restored, [])
})

test("OFF with a lost acknowledgement cancels the message by its own id and returns its words once", async () => {
  const f = fixture()
  f.deliver(false)
  await f.mode.start("chat-a")
  const lost = deferred<any>()
  f.admit(async (input: any) => {
    f.pending.push({id: input.id, type: "user", payload: {text: input.text}})
    return lost.promise
  })
  f.capture("speech_start", 1); f.capture("speech_end", 1); f.capture("turn", 1, "Unconfirmed turn")
  await settled()
  const stopping = f.mode.stop()
  f.endCapture()
  lost.reject(Object.assign(new Error("Connection reset"), {code: "admission-uncertain"}))
  await within(stopping)
  assert.deepEqual(f.cancelled, [f.prompts[0].id])
  assert.deepEqual(f.interrupted, [])
  assert.deepEqual(f.restored, [["chat-a", "Unconfirmed turn"]], "exactly once, though two paths could return it")
})

test("an acknowledgement for a different message id makes Live stop, and only its own id is ever cancelled", async () => {
  const f = fixture()
  f.deliver(false)
  await f.mode.start("chat-a")
  f.pending.push({id: "someone-elses-message", type: "user", payload: {text: "Other words"}})
  f.admit(async (input: any) => ({id: "someone-elses-message", sessionID: input.sessionID}))
  f.capture("speech_start", 1); f.capture("speech_end", 1); f.capture("turn", 1, "Mine")
  await settled()
  const stopping = f.mode.stop()
  f.endCapture()
  await within(stopping)
  assert.deepEqual(f.cancelled, [], "the id the server returned is never cancelled")
  assert.deepEqual(f.pending.map(item => item.id), ["someone-elses-message"])
  assert.deepEqual(f.restored, [["chat-a", "Mine"]], "the words came back once")
  assert.ok(f.errors.length >= 1)
})

test("a full queue whose waiting message cannot be confirmed cancelled still warns the user", async () => {
  for (const [label, prepare, expected] of [
    ["unknown", (f: any) => {
      f.context.client.session.inbox.cancel = async () => { throw new Error("not pending") }
      f.context.client.session.inbox.list = async () => ({unexpected: true})
    }, /could not confirm that its waiting message was cancelled/],
    ["rejected", (f: any) => {
      f.context.client.session.inbox.cancel = async () => { throw new Error("Could not cancel the queued message") }
    }, /Could not cancel the queued message/],
  ] as const) {
    const f = fixture()
    f.deliver(false)
    f.admit(async (input: any) => {
      f.pending.push({id: input.id, type: "user", payload: {text: input.text}})
      return {id: input.id, sessionID: input.sessionID}
    })
    prepare(f)
    await f.mode.start("chat-a")
    f.capture("speech_start", 1); f.capture("speech_end", 1); f.capture("turn", 1, "Pending")
    await settled()
    for (let id = 2; id <= 34; id++) { f.capture("speech_start", id); f.capture("speech_end", id); f.capture("turn", id, `word ${id}`) }
    await settled()
    f.endCapture()
    await within(f.mode.stop())
    const messages = f.errors.map(error => error.message)
    assert.ok(messages.some(text => /Too many spoken turns/.test(text)), `${label}: the original error is shown`)
    assert.ok(messages.some(text => expected.test(text)), `${label}: the cleanup warning is shown too: ${messages.join(" | ")}`)
    assert.deepEqual(f.interrupted, [], label)
    assert.equal(f.mode.busy, false, label)
  }
})

test("a clean-up that is rejected after Live already failed is still shown to the user", async () => {
  const f = fixture()
  await f.mode.start("chat-a")
  // The controller's own stop rejects (it normally absorbs clean-up errors itself).
  ;(f.mode as any).run.controller.stop = async () => { throw new Error("The close-down was rejected") }
  f.failCapture(new Error("The microphone broke"))      // Live fails first, for another reason
  await settled()
  await within(f.mode.stop())
  const messages = f.errors.map(error => error.message)
  assert.ok(messages.some(text => /The microphone broke/.test(text)), "the original error is shown")
  assert.ok(messages.some(text => /The close-down was rejected/.test(text)), `the clean-up problem is shown too: ${messages.join(" | ")}`)
  assert.equal(f.mode.busy, false)
})

test("a full queue whose cancel never answers still warns that the waiting message may run", async () => {
  const f = fixture({drainTimeoutMs: 60})
  f.deliver(false)
  f.admit(async (input: any) => {
    f.pending.push({id: input.id, type: "user", payload: {text: input.text}})
    return {id: input.id, sessionID: input.sessionID}
  })
  f.context.client.session.inbox.cancel = () => new Promise(() => {})      // never settles
  await f.mode.start("chat-a")
  f.capture("speech_start", 1); f.capture("speech_end", 1); f.capture("turn", 1, "Pending")
  await settled()
  for (let id = 2; id <= 34; id++) { f.capture("speech_start", id); f.capture("speech_end", id); f.capture("turn", id, `word ${id}`) }
  await settled()
  f.endCapture()
  await within(f.mode.stop())
  const messages = f.errors.map(error => error.message)
  assert.ok(messages.some(text => /Too many spoken turns/.test(text)), "the original error is shown")
  assert.ok(messages.some(text => /did not confirm that Live's waiting message was cancelled/.test(text)), `the timeout warning is shown too: ${messages.join(" | ")}`)
  assert.equal(messages.filter(text => /did not confirm that Live's waiting message was cancelled/.test(text)).length, 1, "once")
  assert.deepEqual(f.interrupted, [])
  assert.equal(f.mode.busy, false)
})

test("a typed message with the same words as a lost spoken one is never cancelled", async () => {
  const f = fixture()
  f.deliver(false)
  await f.mode.start("chat-a")
  const lost = deferred<any>()
  // Live's request never reaches the server; the user typed the same words meanwhile.
  f.pending.push({id: "typed-by-user", type: "user", payload: {text: "Stop"}})
  f.admit(async () => lost.promise)
  f.capture("speech_start", 1); f.capture("speech_end", 1); f.capture("turn", 1, "Stop")
  await settled()
  const stopping = f.mode.stop()
  f.endCapture()
  lost.reject(Object.assign(new Error("Connection reset"), {code: "admission-uncertain"}))
  await within(stopping)
  assert.deepEqual(f.cancelled, [], "nothing of Live's was pending, so nothing was cancelled")
  assert.deepEqual(f.pending.map(item => item.id), ["typed-by-user"], "the user's message is untouched")
  assert.deepEqual(f.interrupted, [])
})

test("an unreadable chat status is never treated as idle by the whole chain", async () => {
  mock.timers.enable({apis: ["setInterval"]})
  try {
    const f = fixture()
    await f.mode.start("chat-a")
    f.capture("speech_start", 1); f.capture("speech_end", 1); f.capture("turn", 1, "First")
    await settled()
    assert.equal(f.prompts.length, 1)
    // The start notice never comes, and the chat's state becomes unreadable.
    f.status("unknown")
    f.capture("speech_start", 2); f.capture("speech_end", 2); f.capture("turn", 2, "Second")
    await settled()
    for (let i = 0; i < 40; i++) { mock.timers.tick(1000); await settled() }
    assert.equal(f.prompts.length, 1, "unreadable is never two idle readings")
    // Once it reads idle twice, the stale reply is reconciled and the words go.
    f.status(undefined); f.running(false)
    mock.timers.tick(1000); await settled()
    assert.equal(f.prompts.length, 1, "one idle reading is not enough")
    mock.timers.tick(1000); await settled()
    assert.equal(f.prompts.length, 2)
    assert.equal(f.prompts[1].text, "Second")
    assert.deepEqual(f.interrupted, [])
    const stopping = f.mode.stop()
    f.endCapture()
    await stopping
  } finally { mock.timers.reset() }
})

test("OFF during dispatched admission waits for its ack, then cancels only Live's own pending message", async () => {
  const f = fixture()
  f.deliver(false)
  const entered = deferred()
  const release = deferred<{id: string; sessionID: string}>()
  let sentID = ""
  f.admit(async (input: any) => {
    sentID = input.id
    f.pending.push({id: input.id, type: "user", payload: {text: input.text}})
    entered.resolve()
    return release.promise
  })
  await f.mode.start("chat-a")
  f.capture("speech_start", 1)
  f.capture("speech_end", 1)
  f.capture("turn", 1, "A prompt in transit")
  await entered.promise
  const stopping = f.mode.stop()
  assert.equal(f.mode.active, false)
  release.resolve({id: sentID, sessionID: "chat-a"})
  f.endCapture()
  await stopping
  assert.deepEqual(f.cancelled, [sentID])
  assert.deepEqual(f.interrupted, [])
  assert.deepEqual(f.restored, [["chat-a", "A prompt in transit"]])
})

test("navigation stops live mode and restores unfinished words only to their original chat", async () => {
  const f = fixture()
  await f.mode.start("chat-a")
  f.capture("speech_start", 1)
  f.route("chat-b")
  f.mode.checkRoute()
  assert.equal(f.mode.active, false)
  f.capture("speech_end", 1)
  f.capture("turn", 1, "Keep these words")
  f.endCapture()
  await f.mode.stop()
  assert.deepEqual(f.restored, [["chat-a", "Keep these words"]])
  assert.deepEqual(f.prompts, [])
})

test("a cloud model starts, reports its destination and still captures locally", async () => {
  const f = fixture()
  f.provider.settings.baseURL = "https://api.example.com/v1"
  await f.mode.start("chat-a")
  assert.equal(f.mode.busy, true)
  assert.deepEqual(f.destinations, [{
    cloud: true, baseURL: "https://api.example.com/v1",
    providerID: "local", modelID: "chat",
  }])
  assert.equal(f.counts().captures, 1)
  assert.deepEqual(f.errors, [])
  f.capture("speech_start", 1)
  f.capture("speech_end", 1)
  f.capture("turn", 1, "A cloud turn")
  await settled()
  assert.equal(f.prompts[0].text, "A cloud turn")
})

test("a loopback model reports a local destination with no cloud flag", async () => {
  const f = fixture()
  await f.mode.start("chat-a")
  assert.deepEqual(f.destinations, [{
    cloud: false, baseURL: "http://localhost:8080/v1",
    providerID: "local", modelID: "chat",
  }])
  assert.equal(f.counts().captures, 1)
})

test("an invalid model endpoint still fails before any microphone capture or prompt", async () => {
  const f = fixture()
  f.provider.settings.baseURL = "not a URL"
  await f.mode.start("chat-a")
  assert.equal(f.mode.busy, false)
  assert.equal(f.counts().captures, 0)
  assert.equal(f.errors.length, 1)
  assert.deepEqual(f.prompts, [])
})

test("OFF during startup cannot open a late microphone", async () => {
  const f = fixture()
  const entered = deferred()
  const release = deferred()
  const original = f.context.client.session.get
  f.context.client.session.get = async () => { entered.resolve(); await release.promise; return original() }
  const starting = f.mode.start("chat-a")
  await entered.promise
  await f.mode.stop()
  release.resolve()
  await starting
  assert.equal(f.counts().captures, 0)
  assert.equal(f.mode.busy, false)
  assert.deepEqual(f.errors, [])
})

test("a final ASR failure during graceful OFF is reported instead of claiming draft recovery", async () => {
  const f = fixture()
  await f.mode.start("chat-a")
  f.capture("speech_start", 1)
  const stopped = f.mode.stop()
  f.failCapture(new Error("The final ASR request timed out"))
  await stopped
  assert.equal(f.errors.length, 1)
  assert.match(f.errors[0].message, /final ASR/)
  assert.equal(f.states.at(-1), "error")
  assert.equal(f.mode.busy, false)
  assert.deepEqual(f.prompts, [])
})

test("an OFF whose helper stop is never acknowledged ends and terminates the capture", async () => {
  // The fake capture ignores both the graceful stop and the cancel: this is
  // the undelivered-stop path OFF must not hang on.
  const f = fixture({drainTimeoutMs: 25, captureCancelEnds: false})
  await f.mode.start("chat-a")
  f.capture("speech_start", 1)
  const stopping = f.mode.stop()
  f.capture("speech_end", 1)
  f.capture("turn", 1, "Keep these words")
  await within(stopping)
  assert.equal(f.counts().captureStopped, 1)
  assert.equal(f.counts().captureCancelled, 1)
  assert.deepEqual(f.restored, [["chat-a", "Keep these words"]])
  assert.equal(f.errors.length, 1)
  assert.match(f.errors[0].message, /microphone did not finish closing/)
  assert.equal(f.states.at(-1), "error")
  assert.equal(f.mode.busy, false)
})

test("a failing cancel of Live's pending message during OFF remains visible", async () => {
  const f = fixture()
  f.deliver(false)
  f.admit(async (input: any) => {
    f.pending.push({id: input.id, type: "user", payload: {text: input.text}})
    return {id: input.id, sessionID: input.sessionID}
  })
  f.context.client.session.inbox.cancel = async () => { throw new Error("Could not cancel the queued message") }
  await f.mode.start("chat-a")
  f.capture("speech_start", 1)
  f.capture("speech_end", 1)
  f.capture("turn", 1, "Start a response")
  await settled()
  const stopped = f.mode.stop()
  f.endCapture()
  await stopped
  assert.equal(f.errors.length, 1)
  assert.match(f.errors[0].message, /Could not cancel/)
  assert.equal(f.states.at(-1), "error")
  assert.equal(f.mode.busy, false)
})

test("the words Live shows reach the surface, and a helper that ends after a visible preview returns them to the draft", async () => {
  const f = fixture()
  await f.mode.start("chat-a")
  f.capture("speech_start", 1)
  f.capture("partial", 1, "half of what I sa")
  assert.deepEqual(f.views.at(-1), ["half of what I sa", "saying"])
  const stopping = f.mode.stop()
  f.endCapture() // the helper ends without ever sending a final
  await stopping
  assert.equal(f.views.at(-1)?.[0], "")
  assert.deepEqual(f.restored, [["chat-a", "half of what I sa"]])
})

test("a helper that crashes after a visible preview returns the words and reports the failure", async () => {
  const f = fixture()
  await f.mode.start("chat-a")
  f.capture("speech_start", 1)
  f.capture("partial", 1, "words before the crash")
  f.failCapture(new Error("helper died"))
  await settled(); await settled()
  await f.mode.stop()
  assert.deepEqual(f.restored, [["chat-a", "words before the crash"]])
  assert.ok(f.errors.some(error => /helper died/.test(String(error?.message ?? error))))
})
