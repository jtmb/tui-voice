import {test} from "node:test"
import assert from "node:assert/strict"
import {createOpenCodeLiveAdapter, LIVE_SPOKEN_STYLE, LIVE_SPOKEN_STYLE_KEY, liveEndpoint, liveMessageID} from "../opencode_live.ts"

function fixture() {
  let route: any = {type: "session", sessionID: "chat-a"}
  let selection: any = {providerID: "local", modelID: "chat-model"}
  let running = false
  let getSession = async () => session
  const session: any = {id: "chat-a", location: {directory: "/project"}, model: {id: "old", providerID: "local"}}
  const provider: any = {id: "local", settings: {baseURL: "http://127.0.0.1:8080/v1"}}
  const definition: any = {
    id: "chat-model", modelID: "upstream-model-name", providerID: "local", enabled: true,
    variants: [{id: "fast", settings: {temperature: 0.2}}],
  }
  const calls: any[] = []
  // Messages still pending in the chat's inbox (not yet delivered).
  const pending: any[] = []
  // User messages the chat history holds (delivered), by id.
  const history = new Set<string>()
  const listeners = new Map<string, (event: any) => void>()
  const context = {
    ui: {router: {current: () => route}, model: {current: () => selection}},
    data: {
      session: {status: () => running ? "running" : "idle"},
      on: (type: string, handler: (event: any) => void) => {
        listeners.set(type, handler)
        return () => listeners.delete(type)
      },
    },
    client: {
      session: {
        get: async ({sessionID}: any) => { assert.equal(sessionID, "chat-a"); return getSession() },
        switchModel: async (input: any) => { calls.push(["model", input]); session.model = input.model },
        prompt: async (input: any) => { calls.push(["prompt", input]); return {id: input.id ?? "user-1", sessionID: input.sessionID} },
        interrupt: async (input: any) => { calls.push(["interrupt", input]); return {interrupted: running} },
        inbox: {
          list: async (input: any) => { calls.push(["inbox.list", input]); return pending.slice() },
          cancel: async (input: any) => {
            calls.push(["inbox.cancel", input])
            const index = pending.findIndex(item => item.id === input.inboxID)
            if (index < 0) throw new Error("not pending")
            pending.splice(index, 1)
          },
        },
        message: {
          get: async (input: any) => {
            calls.push(["message.get", input])
            if (history.has(input.messageID)) return {id: input.messageID, type: "user"}
            throw Object.assign(new Error("missing"), {_tag: "MessageNotFoundError", status: 404})
          },
        },
      },
      provider: {get: async (input: any) => {
        assert.deepEqual(input, {providerID: "local", location: {directory: "/project"}})
        return {location: {directory: "/project"}, data: provider}
      }},
      model: {list: async (input: any) => {
        assert.deepEqual(input, {location: {directory: "/project"}})
        return {location: {directory: "/project"}, data: [definition]}
      }},
    },
  }
  return {
    context, session, provider, definition, calls, listeners, pending, history,
    adapter: createOpenCodeLiveAdapter(context),
    route: (value: any) => { route = value },
    select: (value: any) => { selection = value },
    running: (value: boolean) => { running = value },
    get: (value: typeof getSession) => { getSession = value },
    emit: (type: string, data: any, extra: any = {}) => listeners.get(type)?.({type, data, ...extra}),
  }
}

test("live turn uses the selected catalog model in the existing OpenCode chat", async () => {
  const f = fixture()
  f.select({providerID: "local", modelID: "chat-model", variant: "fast"})
  const snapshot = await f.adapter.snapshot()
  assert.deepEqual(snapshot, {
    sessionID: "chat-a", model: {providerID: "local", modelID: "chat-model", variant: "fast"},
    location: {directory: "/project"}, cloud: false, baseURL: "http://127.0.0.1:8080/v1",
  })
  assert.deepEqual(f.calls, [])
  assert.deepEqual(await f.adapter.prompt(snapshot, "  Explain this function.  "), {id: "user-1", sessionID: "chat-a"})
  assert.deepEqual(f.calls, [
    ["model", {sessionID: "chat-a", model: {id: "chat-model", providerID: "local", variant: "fast"}}],
    ["prompt", {sessionID: "chat-a", text: "Explain this function.", delivery: "queue", resume: true}],
  ])
})

test("the spoken reply style is a session instruction, never part of a message", async () => {
  const f = fixture()
  const entries: any[] = []
  ;(f.context.client.session as any).instructions = {entry: {
    put: async (input: any) => { entries.push(["put", input]) },
    remove: async (input: any) => { entries.push(["remove", input]) },
  }}
  f.select({providerID: "local", modelID: "chat-model", variant: "fast"})
  assert.equal(await f.adapter.spokenStyle("chat-a", true), true)
  await f.adapter.prompt(await f.adapter.snapshot(), "What changed?")
  assert.equal(await f.adapter.spokenStyle("chat-a", false), true)
  assert.deepEqual(entries, [
    ["put", {sessionID: "chat-a", key: LIVE_SPOKEN_STYLE_KEY, value: LIVE_SPOKEN_STYLE}],
    ["remove", {sessionID: "chat-a", key: LIVE_SPOKEN_STYLE_KEY}],
  ])
  const [, input] = f.calls.find(([kind]: any) => kind === "prompt")
  // Owner 2026-12-07: no file on every turn; the words are sent unchanged.
  assert.deepEqual(Object.keys(input).sort(), ["delivery", "resume", "sessionID", "text"])
  assert.equal(input.text, "What changed?")
  assert.match(LIVE_SPOKEN_STYLE, /read aloud/)
})

test("a host without session instructions leaves Live working without the note", async () => {
  const f = fixture()
  assert.equal(await f.adapter.spokenStyle("chat-a", true), false)
  // The experimental namespace is used when the stable alias is missing.
  const seen: any[] = []
  ;(f.context.client as any).experimental = {session: {instructions: {entry: {
    put: async (input: any) => { seen.push(input.key) }, remove: async () => {},
  }}}}
  assert.equal(await f.adapter.spokenStyle("chat-a", true), true)
  assert.deepEqual(seen, [LIVE_SPOKEN_STYLE_KEY])
})

test("the terminal/default adapter still queues regardless of the chat state", async () => {
  for (const [label, prepare] of [
    ["idle", (_f: any) => {}],
    ["running", (f: any) => f.running(true)],
    ["unreadable", (f: any) => { (f.context.data.session as any).status = () => "unknown" }],
  ] as const) {
    const f = fixture()
    f.session.model = {id: "chat-model", providerID: "local"}
    const snapshot = await f.adapter.snapshot()
    prepare(f)
    await f.adapter.prompt(snapshot, "Next question")
    const sent = f.calls.find(call => call[0] === "prompt")
    assert.equal(sent?.[1].delivery, "queue", label)
    assert.equal(sent?.[1].resume, true, label)
  }
})

test("busy reports the chat's execution state and keeps an unreadable status distinct from idle", async () => {
  const f = fixture()
  assert.equal(f.adapter.busy("chat-a"), false)
  f.running(true)
  assert.equal(f.adapter.busy("chat-a"), true)
  f.context.data.session.status = () => { throw new Error("no status") }
  assert.equal(f.adapter.busy("chat-a"), undefined, "unreadable is not idle")
  ;(f.context.data.session as any).status = () => "unknown"
  assert.equal(f.adapter.busy("chat-a"), undefined, "an unrecognised state is not idle")
})

test("cancelPending removes only Live's own pending message by its id", async () => {
  const f = fixture()
  f.pending.push({id: "typed", type: "user", payload: {text: "Stop"}})
  f.pending.push({id: "msg_own", type: "user", payload: {text: "Stop"}})
  assert.equal(await f.adapter.cancelPending("chat-a", "msg_own"), "cancelled")
  assert.deepEqual(f.pending.map(item => item.id), ["typed"], "the typed message with the same words stays")
  assert.deepEqual(f.calls.filter(call => call[0] === "inbox.cancel"), [["inbox.cancel", {sessionID: "chat-a", inboxID: "msg_own"}]])
  assert.equal(f.calls.some(call => call[0] === "interrupt"), false)
})

test("a lost acknowledgement never makes Live cancel a typed message with the same words", async () => {
  const f = fixture()
  // Live's request never arrived; the user typed "Stop" at the same moment.
  f.pending.push({id: "typed", type: "user", payload: {text: "Stop"}})
  assert.equal(await f.adapter.cancelPending("chat-a", "msg_own"), "gone")
  assert.deepEqual(f.pending.map(item => item.id), ["typed"], "the user's message was not touched")
})

test("cancelPending reports unknown when the inbox cannot be read or does not exist", async () => {
  const none = fixture()
  delete (none.context.client.session as any).inbox
  assert.equal(await none.adapter.cancelPending("chat-a", "msg_own"), "unknown")
  const odd = fixture()
  ;(odd.context.client.session as any).inbox.cancel = async () => { throw new Error("not pending") }
  ;(odd.context.client.session as any).inbox.list = async () => ({unexpected: true})
  assert.equal(await odd.adapter.cancelPending("chat-a", "msg_own"), "unknown")
})

test("cancelPending re-reads when the cancel fails, and rethrows when the message is still pending", async () => {
  const raced = fixture()
  ;(raced.context.client.session as any).inbox.cancel = async () => { throw new Error("already delivered") }
  assert.equal(await raced.adapter.cancelPending("chat-a", "msg_own"), "gone")
  const stuck = fixture()
  stuck.pending.push({id: "msg_own", type: "user", payload: {text: "x"}})
  ;(stuck.context.client.session as any).inbox.cancel = async () => { throw new Error("server error") }
  await assert.rejects(() => stuck.adapter.cancelPending("chat-a", "msg_own"), /server error/)
})

test("a successful cancel answer returns the words only when the exact id is proven withdrawn", async () => {
  // Card my41zvq3-cv-2erlew: the host also answers success when delivery won the race.
  const setup = (cancel: (f: ReturnType<typeof fixture>) => void) => {
    const f = fixture()
    f.pending.push({id: "typed", type: "user", payload: {text: "Stop"}})
    f.pending.push({id: "msg_own", type: "user", payload: {text: "Stop"}})
    ;(f.context.client.session as any).inbox.cancel = async (input: any) => {
      f.calls.push(["inbox.cancel", input])
      cancel(f)
    }
    return f
  }
  const leave = (f: any, id: string) => f.pending.splice(f.pending.findIndex((item: any) => item.id === id), 1)
  // Consumed just before the answer: exact history holds it, so it was delivered.
  const delivered = setup(f => { leave(f, "msg_own"); f.history.add("msg_own") })
  assert.equal(await delivered.adapter.cancelPending("chat-a", "msg_own"), "gone")
  // Still waiting after the answer: not withdrawn.
  const waiting = setup(() => {})
  assert.equal(await waiting.adapter.cancelPending("chat-a", "msg_own"), "unknown")
  // Confirmed removal: off the inbox and a genuine missing-message answer.
  const removed = setup(f => leave(f, "msg_own"))
  assert.equal(await removed.adapter.cancelPending("chat-a", "msg_own"), "cancelled")
  // Off the inbox but history unreadable (server error, or no history read): unknown.
  const broken = setup(f => leave(f, "msg_own"))
  ;(broken.context.client.session as any).message.get = async () => { throw Object.assign(new Error("boom"), {status: 500}) }
  assert.equal(await broken.adapter.cancelPending("chat-a", "msg_own"), "unknown")
  const noHistory = setup(f => leave(f, "msg_own"))
  delete (noHistory.context.client.session as any).message
  assert.equal(await noHistory.adapter.cancelPending("chat-a", "msg_own"), "unknown")
  const sdkError = setup(f => leave(f, "msg_own"))
  ;(sdkError.context.client.session as any).message.get = async () => ({error: {status: 503}})
  assert.equal(await sdkError.adapter.cancelPending("chat-a", "msg_own"), "unknown")
  const unreadableInbox = setup(f => { leave(f, "msg_own"); (f.context.client.session as any).inbox.list = async () => { throw new Error("down") } })
  assert.equal(await unreadableInbox.adapter.cancelPending("chat-a", "msg_own"), "unknown")
  for (const f of [delivered, waiting, removed, broken, noHistory, sdkError, unreadableInbox]) {
    assert.ok(f.pending.some((item: any) => item.id === "typed"), "the other pending item stays")
    assert.deepEqual(f.calls.filter(call => call[0] === "inbox.cancel"), [["inbox.cancel", {sessionID: "chat-a", inboxID: "msg_own"}]])
    assert.equal(f.calls.some(call => call[0] === "interrupt"), false, "the chat is never stopped")
    for (const call of f.calls.filter(call => call[0] === "message.get")) assert.equal(call[1].messageID, "msg_own")
  }
})

test("an acknowledgement for a different message id is refused, never adopted", async () => {
  const f = fixture()
  f.session.model = {id: "chat-model", providerID: "local"}
  const snapshot = await f.adapter.snapshot()
  f.context.client.session.prompt = async (input: any) => ({id: "someone-elses-message", sessionID: input.sessionID})
  await assert.rejects(() => f.adapter.prompt(snapshot, "Mine", {id: "msg_own"}), {code: "admission-uncertain"})
  // Without an id of its own (a host that cannot take one), the acknowledgement is taken as before.
  assert.deepEqual(await f.adapter.prompt(snapshot, "Plain"), {id: "someone-elses-message", sessionID: "chat-a"})
})

test("isPending reads Live's own message in the inbox and never changes it", async () => {
  const f = fixture()
  f.pending.push({id: "typed", type: "user", payload: {text: "x"}})
  assert.equal(await f.adapter.isPending("chat-a", "msg_own"), false)
  f.pending.push({id: "msg_own", type: "user", payload: {text: "x"}})
  assert.equal(await f.adapter.isPending("chat-a", "msg_own"), true)
  ;(f.context.client.session as any).inbox.list = async () => ({unexpected: true})
  assert.equal(await f.adapter.isPending("chat-a", "msg_own"), undefined)
  ;(f.context.client.session as any).inbox.list = async () => { throw new Error("offline") }
  assert.equal(await f.adapter.isPending("chat-a", "msg_own"), undefined)
  delete (f.context.client.session as any).inbox
  assert.equal(await f.adapter.isPending("chat-a", "msg_own"), undefined)
  assert.equal(f.calls.some(call => call[0] === "inbox.cancel"), false)
})

test("liveMessageID makes unique ids in the server's own format", () => {
  const ids = Array.from({length: 2000}, () => liveMessageID())
  assert.equal(new Set(ids).size, ids.length, "unique even within one millisecond")
  for (const id of ids) assert.match(id, /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
  const earlier = liveMessageID(1_700_000_000_000)
  const later = liveMessageID(1_700_000_000_001)
  assert.ok(later > earlier, "ids sort by time, like the server's")
  // Within one millisecond the counter keeps them ordered, whatever the random tail.
  for (let pair = 0; pair < 25; pair++) {
    const now = 1_700_000_100_000 + pair
    const first = liveMessageID(now)
    const second = liveMessageID(now)
    assert.ok(second > first, `ids made in the same millisecond still sort in order (pair ${pair})`)
  }
})

test("the prompt carries the id Live minted, and the adapter exposes no interrupt", async () => {
  const f = fixture()
  f.session.model = {id: "chat-model", providerID: "local"}
  const snapshot = await f.adapter.snapshot()
  await f.adapter.prompt(snapshot, "With an id", {id: "msg_own"})
  const sent = f.calls.find(call => call[0] === "prompt")
  assert.equal(sent?.[1].id, "msg_own")
  assert.equal(sent?.[1].delivery, "queue")
  await f.adapter.prompt(snapshot, "Without an id")
  assert.equal("id" in f.calls.filter(call => call[0] === "prompt")[1][1], false)
  assert.equal("interrupt" in f.adapter, false, "Live never interrupts the chat: that is the chat's Stop control")
})

test("subscribe reports the server's inbox delivery and cancellation for a message", async () => {
  const f = fixture()
  const got: any[] = []
  const stop = f.adapter.subscribe("chat-a", {
    onInboxDelivered: event => got.push(["delivered", event]),
    onInboxCancelled: event => got.push(["cancelled", event]),
  })
  f.emit("session.inbox.delivered", {sessionID: "chat-a", inboxID: "msg_a"}, {id: "e1", durable: {seq: 7}})
  f.emit("session.inbox.cancelled", {sessionID: "chat-a", inboxID: "msg_b"}, {id: "e2", durable: {seq: 8}})
  f.emit("session.inbox.delivered", {sessionID: "other", inboxID: "msg_c"}, {id: "e3", durable: {seq: 9}})
  assert.deepEqual(got, [
    ["delivered", {sessionID: "chat-a", eventID: "e1", sequence: 7, inboxID: "msg_a"}],
    ["cancelled", {sessionID: "chat-a", eventID: "e2", sequence: 8, inboxID: "msg_b"}],
  ])
  stop()
})

test("endpoint classification uses effective model and variant settings and allows a cloud model", async () => {
  const missing = fixture()
  missing.provider.settings = {}
  const inherited = await missing.adapter.snapshot()
  assert.equal(inherited.cloud, true)
  assert.equal("baseURL" in inherited, false)

  const cloud = fixture()
  cloud.definition.settings = {baseURL: "https://api.example.com/v1"}
  const cloudSnapshot = await cloud.adapter.snapshot()
  assert.equal(cloudSnapshot.cloud, true)
  assert.equal(cloudSnapshot.baseURL, "https://api.example.com/v1")

  const variant = fixture()
  variant.select({providerID: "local", modelID: "chat-model", variant: "fast"})
  variant.provider.settings = {}
  variant.definition.settings = {}
  variant.definition.variants[0].settings.baseURL = "https://api.example.com/v1"
  assert.equal((await variant.adapter.snapshot()).cloud, true)

  // Model/variant settings still override the provider, so a local model wins.
  const local = fixture()
  local.provider.settings.baseURL = "https://api.example.com/v1"
  local.definition.settings = {baseURL: "http://localhost:1234/v1"}
  const localSnapshot = await local.adapter.snapshot()
  assert.equal(localSnapshot.cloud, false)
  assert.equal(localSnapshot.baseURL, "http://localhost:1234/v1")
})

test("URL classification accepts loopback locally, private LAN only by opt-in, and public or missing endpoints as cloud", () => {
  for (const url of ["http://localhost:8080/v1", "http://127.0.0.2:8000/v1", "http://[::1]:8080/v1"]) {
    assert.deepEqual(liveEndpoint(url), {cloud: false, baseURL: new URL(url).href})
  }
  assert.deepEqual(liveEndpoint("http://192.168.0.4:8080/v1", true), {cloud: false, baseURL: "http://192.168.0.4:8080/v1"})
  assert.deepEqual(liveEndpoint("http://[fd00::1]:8080/v1", true), {cloud: false, baseURL: "http://[fd00::1]:8080/v1"})
  for (const value of [undefined, null, "", "   "]) {
    assert.deepEqual(liveEndpoint(value), {cloud: true})
  }
  for (const url of ["https://api.example.com/v1", "https://localhost.evil.example/v1",
    "https://localhost@api.example.com/v1", "http://192.168.0.4:8080/v1", "http://0.0.0.0:8080/v1"]) {
    assert.deepEqual(liveEndpoint(url), {cloud: true, baseURL: new URL(url).href})
  }
  for (const url of ["file:///tmp/model", "not a URL", "${MODEL_URL}", "http://{env:MODEL_HOST}/v1"]) {
    assert.throws(() => liveEndpoint(url), {code: "invalid-model-endpoint"})
  }
})

test("a cloud model snapshot and prompt work without changing the endpoint or base", async () => {
  const f = fixture()
  f.provider.settings.baseURL = "https://api.example.com/v1"
  const snapshot = await f.adapter.snapshot()
  assert.equal(snapshot.cloud, true)
  assert.equal(snapshot.baseURL, "https://api.example.com/v1")
  assert.deepEqual(await f.adapter.prompt(snapshot, "Cloud turn"), {id: "user-1", sessionID: "chat-a"})
  assert.deepEqual(f.calls.filter(([kind]) => kind === "prompt"), [
    ["prompt", {sessionID: "chat-a", text: "Cloud turn", delivery: "queue", resume: true}],
  ])
})

test("a provider default with no baseURL is accepted as cloud", async () => {
  const f = fixture()
  f.provider.settings = {}
  const snapshot = await f.adapter.snapshot()
  assert.deepEqual(snapshot, {
    sessionID: "chat-a", model: {providerID: "local", modelID: "chat-model"},
    location: {directory: "/project"}, cloud: true,
  })
  assert.deepEqual(await f.adapter.prompt(snapshot, "Provider default turn"), {id: "user-1", sessionID: "chat-a"})
})

test("a disabled or mismatched selected model and a missing variant are still refused", async () => {
  for (const apply of [
    (f: ReturnType<typeof fixture>) => { f.definition.enabled = false },
    (f: ReturnType<typeof fixture>) => { f.provider.id = "other" },
    (f: ReturnType<typeof fixture>) => { f.definition.id = "not-selected" },
  ]) {
    const f = fixture()
    apply(f)
    await assert.rejects(f.adapter.snapshot(), {code: "model-unavailable"})
    assert.deepEqual(f.calls, [])
  }
  const f = fixture()
  f.select({providerID: "local", modelID: "chat-model", variant: "missing"})
  await assert.rejects(f.adapter.snapshot(), {code: "variant-unavailable"})
  assert.deepEqual(f.calls, [])
})

test("start refuses active manual work and send does not switch a running session model", async () => {
  const f = fixture()
  f.running(true)
  await assert.rejects(f.adapter.snapshot(), {code: "session-busy"})
  f.running(false)
  const snapshot = await f.adapter.snapshot()
  f.running(true)
  await assert.rejects(f.adapter.prompt(snapshot, "New turn"), {code: "session-busy"})
  assert.deepEqual(f.calls, [])
})

test("changed chat, selected model or endpoint prevents stale transcript submission", async () => {
  for (const apply of [
    (f: ReturnType<typeof fixture>) => f.route({type: "session", sessionID: "chat-b"}),
    (f: ReturnType<typeof fixture>) => f.select({providerID: "cloud", modelID: "chat-model"}),
    (f: ReturnType<typeof fixture>) => { f.definition.settings = {baseURL: "http://localhost:9999/v1"} },
  ]) {
    const f = fixture()
    const snapshot = await f.adapter.snapshot()
    apply(f)
    await assert.rejects(f.adapter.prompt(snapshot, "This must not send"), /changed/)
    assert.deepEqual(f.calls, [])
  }
  // A local run must not silently continue after the model becomes remote, and
  // a cloud run must not continue after its endpoint or default changes.
  const remote = fixture()
  const localSnapshot = await remote.adapter.snapshot()
  remote.provider.settings.baseURL = "https://api.example.com/v1"
  await assert.rejects(remote.adapter.prompt(localSnapshot, "This must not send"), /changed/)
  assert.deepEqual(remote.calls, [])

  const moved = fixture()
  moved.provider.settings.baseURL = "https://api.example.com/v1"
  const cloudSnapshot = await moved.adapter.snapshot()
  moved.provider.settings.baseURL = "https://api.example.com/v2"
  await assert.rejects(moved.adapter.prompt(cloudSnapshot, "This must not send"), /changed/)

  const defaulted = fixture()
  defaulted.provider.settings.baseURL = "https://api.example.com/v1"
  const explicit = await defaulted.adapter.snapshot()
  defaulted.provider.settings = {}
  await assert.rejects(defaulted.adapter.prompt(explicit, "This must not send"), /changed/)
  assert.deepEqual(defaulted.calls, [])

  const f = fixture()
  const snapshot = await f.adapter.snapshot()
  f.get(async () => { f.route({type: "home"}); return f.session })
  await assert.rejects(f.adapter.prompt(snapshot, "This must not send"), {code: "session-changed"})
  assert.deepEqual(f.calls, [])
})

test("stopping during preflight prevents admission even when the host ignores the abort signal", async () => {
  const f = fixture()
  const snapshot = await f.adapter.snapshot()
  const controller = new AbortController()
  let entered!: () => void
  let release!: () => void
  const waiting = new Promise<void>(resolve => { entered = resolve })
  const barrier = new Promise<void>(resolve => { release = resolve })
  f.get(async () => { entered(); await barrier; return f.session })
  const pending = f.adapter.prompt(snapshot, "This must not send", {signal: controller.signal})
  await waiting
  controller.abort()
  release()
  await assert.rejects(pending, {code: "cancelled"})
  assert.deepEqual(f.calls, [])
})


test("OFF after prompt dispatch preserves the admission acknowledgement", async () => {
  const f = fixture()
  const snapshot = await f.adapter.snapshot()
  const controller = new AbortController()
  let entered!: () => void
  let release!: () => void
  const dispatched = new Promise<void>(resolve => { entered = resolve })
  const reply = new Promise<void>(resolve => { release = resolve })
  f.context.client.session.prompt = async (input: any, options?: {signal?: AbortSignal}) => {
    f.calls.push(["prompt", input])
    entered()
    await new Promise<void>((resolve, reject) => {
      options?.signal?.addEventListener("abort", () => reject(new Error("HTTP request aborted")), {once: true})
      void reply.then(resolve)
    })
    return {id: "admitted-while-stopping", sessionID: input.sessionID}
  }
  const pending = f.adapter.prompt(snapshot, "An admitted turn", {signal: controller.signal})
  await dispatched
  controller.abort()
  release()
  assert.deepEqual(await pending, {id: "admitted-while-stopping", sessionID: "chat-a"})
})

test("only a dispatched prompt failure is marked as uncertain admission", async () => {
  const f = fixture()
  const snapshot = await f.adapter.snapshot()
  f.context.client.session.prompt = async (input: any) => {
    f.calls.push(["prompt", input])
    throw new Error("Connection lost")
  }
  await assert.rejects(f.adapter.prompt(snapshot, "Potentially admitted"), {code: "admission-uncertain"})
  assert.equal(f.calls.filter(([kind]) => kind === "prompt").length, 1)

  const before = fixture()
  const initial = await before.adapter.snapshot()
  before.context.client.provider.get = async () => { throw new Error("Configuration unavailable") }
  await assert.rejects(before.adapter.prompt(initial, "Never dispatched"), error => {
    assert.equal((error as any).code, undefined)
    assert.match((error as Error).message, /Configuration unavailable/)
    return true
  })
  assert.deepEqual(before.calls, [])
})

test("subscriptions forward live identities, isolate chats, deduplicate and dispose", () => {
  const f = fixture()
  const events: any[] = []
  const close = f.adapter.subscribe("chat-a", {
    onStepStarted: e => events.push(["step", e]),
    onTextDelta: e => events.push(["delta", e]),
    onTextEnded: e => events.push(["ended", e]),
    onExecutionEnded: e => events.push(["execution", e]),
    onError: e => events.push(["error", e.message]),
  })
  const part = {sessionID: "chat-a", assistantMessageID: "answer-1", ordinal: 0}
  f.emit("session.step.started", part, {id: "step-1", created: 50, durable: {seq: 12}})
  f.emit("session.text.delta", {...part, delta: "Hello"}, {id: "delta-1"})
  f.emit("session.text.delta", {...part, delta: "Hello"}, {id: "delta-1"})
  f.emit("session.text.delta", {...part, sessionID: "chat-b", delta: "Other chat"}, {id: "other"})
  f.emit("session.text.ended", {...part, text: "Hello."}, {id: "ended-1", durable: {seq: 13}})
  f.emit("session.execution.failed", {sessionID: "chat-a", error: {message: "Local model stopped"}}, {id: "failure"})
  assert.deepEqual(events, [
    ["step", {sessionID: "chat-a", eventID: "step-1", created: 50, sequence: 12, assistantMessageID: "answer-1"}],
    ["delta", {sessionID: "chat-a", eventID: "delta-1", assistantMessageID: "answer-1", ordinal: 0, delta: "Hello"}],
    ["ended", {sessionID: "chat-a", eventID: "ended-1", sequence: 13, assistantMessageID: "answer-1", ordinal: 0, text: "Hello."}],
    ["error", "Local model stopped"],
    ["execution", {sessionID: "chat-a", eventID: "failure", outcome: "failed"}],
  ])
  close()
  close()
  assert.equal(f.listeners.size, 0)
  f.emit("session.text.delta", {...part, delta: "Too late"})
  assert.equal(events.length, 5)
})
