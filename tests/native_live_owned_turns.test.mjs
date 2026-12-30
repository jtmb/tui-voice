// Card my41zycr-cx-olykqd: in a working chat several spoken turns can be acknowledged and still waiting. Each one
// stays owned, End withdraws only exact owned pending IDs, and confirmed unsent words return once in speaking order.
import test from "node:test"
import assert from "node:assert/strict"
import { nativeLiveContext } from "../src/native_live_ctx.ts"
import { LiveConversationController } from "../live_controller.ts"
import { nativeLive } from "../src/native_live.ts"

const sessionID = "ses_demo", directory = "C:/demo"
const model = { providerID: "local", id: "chat" }
const tick = () => new Promise(resolve => setImmediate(resolve))
const missing = () => { throw Object.assign(Error("missing"), { _tag: "MessageNotFoundError", status: 404 }) }

function host({ stuck = new Set() } = {}) {
  // An unrelated item typed by someone else waits in the same inbox.
  const queue = new Map([["somebody-else", "typed"]]), history = new Map(), cancels = [], sent = []
  const waiters = [], events = []
  let closed = false
  const ctx = {
    session: {
      get: async () => ({ id: sessionID, location: { directory }, time: { created: 1, updated: 2, busy: 3 }, model }),
      active: async () => ({ [sessionID]: { type: "running" } }),
      async prompt(input) {
        assert.equal(input.delivery, "steer")
        sent.push(input.id)
        queue.set(input.id, input.text)
        return { id: input.id, sessionID, type: "user" }
      },
      inbox: {
        async list() { return [...queue.keys()].map(id => ({ type: "user", id })) },
        async cancel({ inboxID }) { cancels.push(inboxID); if (!stuck.has(inboxID)) queue.delete(inboxID) },
      },
      message: { async get({ messageID }) { return history.has(messageID) ? { id: messageID, type: "user" } : missing() } },
    },
    provider: { get: async () => ({ data: { id: "local", settings: { baseURL: "http://localhost:8080" } } }) },
    model: { list: async () => ({ data: [{ ...model, name: "Demo", enabled: true, variants: [] }] }) },
    event: { subscribe: ({ signal }) => ({ async *[Symbol.asyncIterator]() {
      while (!closed && !signal?.aborted) {
        if (events.length) { yield events.shift(); continue }
        const value = await new Promise(resolve => waiters.push(resolve))
        if (value !== undefined) yield value
      }
    } }) },
  }
  return {
    ctx, queue, history, cancels, sent,
    // The host delivered a waiting item: it leaves the inbox for history, then the event follows.
    deliver(id) {
      history.set(id, queue.get(id)); queue.delete(id)
      const event = { type: "session.inbox.delivered", id: `ev-${id}`, data: { sessionID, inboxID: id }, durable: { seq: history.size } }
      if (waiters.length) waiters.shift()(event); else events.push(event)
    },
    close() { closed = true; for (const wake of waiters.splice(0)) wake(undefined) },
  }
}

test("every acknowledged waiting turn stays owned: delivered, withdrawn and unconfirmed turns each get their own answer", async () => {
  const h = host({ stuck: new Set() })
  const lifetime = new AbortController()
  const live = await nativeLiveContext(h.ctx)(sessionID, directory, lifetime.signal, model)
  live.attach({ inboxDelivered() {}, inboxCancelled() {}, inboxEnqueued() {}, executionStarted() {}, executionEnded() {} })
  try {
    const ids = []
    for (const text of ["first", "second", "third"]) {
      const id = live.newInboxID()
      ids.push((await live.prompt(text, { id })).id)
    }
    const [first, second, third] = ids
    h.ctx.session.inbox.cancel = async ({ inboxID }) => { h.cancels.push(inboxID); if (inboxID !== third) h.queue.delete(inboxID) }
    // A late delivery event for the first turn, after the later turns were acknowledged.
    h.deliver(first)
    await tick(); await tick(); await tick()
    assert.equal(await live.isPending(second), true, "an earlier acknowledged turn is still Live's own")
    assert.equal(await live.cancelPending(first), "gone", "delivered words stay in the chat")
    assert.equal(await live.cancelPending(second), "cancelled")
    assert.equal(await live.cancelPending(third), "unknown", "a cancel that did not remove the item is not a withdrawal")
    assert.equal(await live.cancelPending(second), "unknown", "a withdrawn turn is no longer owned")
    assert.equal(await live.cancelPending("somebody-else"), "unknown", "an item Live never sent is never touched")
    assert.deepEqual(h.cancels, [second, third])
    assert.equal(h.queue.get("somebody-else"), "typed")
  } finally { lifetime.abort(); h.close() }
})

test("End withdraws both acknowledged waiting phrases and returns their words once, in speaking order", async () => {
  const h = host()
  const lifetime = new AbortController()
  const live = await nativeLiveContext(h.ctx)(sessionID, directory, lifetime.signal, model)
  const restored = [], warnings = []
  const warn = error => warnings.push(error.message)
  const controller = new LiveConversationController({ ...live, onUnsent: value => restored.push(value), onError: warn,
    onCleanupError: warn }, { recoverOnClose: true, earlyAdmission: true, admissionTimeoutMs: 20000 })
  live.attach(controller)
  try {
    for (const [turn_id, text] of [[1, "phrase 1"], [2, "phrase 2"]]) {
      for (const event of ["speech_start", "speech_end", "turn"]) controller.capture({ turn_id, event, text })
    }
    for (let i = 0; i < 20 && h.sent.length < 2; i++) await tick()
    assert.equal(h.sent.length, 2)
    lifetime.abort()
    await controller.stop()
    controller.captureClosed()
    assert.deepEqual(h.cancels, h.sent, "each owned phrase is withdrawn by its exact ID")
    assert.deepEqual(h.sent.filter(id => h.queue.has(id)), [], "nothing of Live's is left waiting")
    assert.deepEqual(restored, ["phrase 1 phrase 2"])
    assert.deepEqual(warnings, [])
    assert.equal(h.queue.get("somebody-else"), "typed")
  } finally { lifetime.abort(); await controller.stop(); h.close() }
})

test("the HTTP binding keeps every acknowledged turn too, and withdraws each by its exact ID", async () => {
  const session = { id: "ses_one", location: { directory: "here" }, model: { providerID: "local", id: "one" } }
  const other = { type: "user", sessionID: session.id, id: "msg_unrelated" }
  let queue = [other]
  const deletes = [], sends = []
  const bind = nativeLive(async (path, signal, body, method) => {
    signal.throwIfAborted()
    if (method === "DELETE") {
      deletes.push(path)
      queue = queue.filter(item => !path.endsWith("/" + item.id))
      return new Response(null, { status: 204 })
    }
    if (body) {
      sends.push(body.id)
      queue.push({ ...other, id: body.id })
      return Response.json({ data: { id: body.id, sessionID: session.id } })
    }
    if (path.endsWith("/inbox")) return Response.json({ data: queue })
    if (path.includes("/message/")) return new Response(null, { status: 404 })
    const data = path.endsWith("/active") ? {} : path.includes("/provider/") ?
      { id: "local", settings: { baseURL: "http://localhost:8080" } } :
      path.startsWith("/api/model?") ? [session.model] : session
    return Response.json({ data })
  })
  const run = new AbortController()
  const live = await bind(session.id, "here", run.signal, session.model)
  const first = live.newInboxID(); await live.prompt("phrase 1", { id: first })
  const second = live.newInboxID(); await live.prompt("phrase 2", { id: second })
  run.abort()
  assert.equal(await live.cancelPending(other.id), "unknown")
  assert.equal(await live.cancelPending(first), "cancelled", "the earlier phrase is still Live's own")
  assert.equal(await live.cancelPending(second), "cancelled")
  assert.equal(await live.cancelPending(first), "unknown", "a withdrawn turn is no longer owned")
  assert.deepEqual(deletes, [`/api/session/ses_one/inbox/${first}`, `/api/session/ses_one/inbox/${second}`])
  assert.deepEqual(queue, [other])
})
