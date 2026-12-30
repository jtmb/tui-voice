import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadVoiceRelease, releaseDirectory } from "../src/voice_release.ts"
import { resolveVoiceRuntime } from "../src/plugin_runtime.ts"
import { desktopChannel } from "../src/desktop_channel.ts"
import { desktopRpcHandlers } from "../src/desktop_rpc.ts"
import { createDesktopAuth } from "../src/desktop_auth.ts"
import { acquireDesktopRuntime, releaseDesktopRuntime } from "../src/desktop_runtime.ts"
import voicePlugin from "../src/index.ts"
import { nativeDraft } from "../src/native_draft.ts"
import { nativeLiveContext } from "../src/native_live_ctx.ts"

const sha = value => createHash("sha256").update(value).digest("hex")
const tick = () => new Promise(resolve => setImmediate(resolve))

function releaseFixture(t) {
  const root = mkdtempSync(join(tmpdir(), "voice-release-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const files = {
    "tui-voice-bridge.exe": Buffer.from("synthetic Windows bridge"),
    "tui-voice-bridge": Buffer.from("synthetic bridge"),
    "playback.wasm": Buffer.from("synthetic playback"),
    "web/index.html": Buffer.from("<p>Voice</p>"),
  }
  for (const [name, bytes] of Object.entries(files)) {
    const path = join(root, name)
    mkdirSync(join(path, ".."), { recursive: true })
    writeFileSync(path, bytes)
  }
  const sha256 = Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, sha(bytes)]))
  const receiptBytes = Buffer.from(JSON.stringify({ revision: "fixture", sha256, desktop: {} }))
  writeFileSync(join(root, "release.json"), receiptBytes)
  writeFileSync(join(root, "receipt.sha256"), sha(receiptBytes) + "\n")
  return { root, files, receiptBytes }
}

test("the Voice release is loaded only when its receipt pin and every file hash match", t => {
  const release = releaseFixture(t)
  const loaded = loadVoiceRelease({ TUI_VOICE_RELEASE: release.root }, "win32")
  assert.equal(loaded.bridge, join(release.root, "tui-voice-bridge.exe"))
  assert.equal(Buffer.from(loaded.playback).toString(), "synthetic playback")
  assert.equal(releaseDirectory({ XDG_DATA_HOME: "/data" }, "linux"), join("/data", "tui-voice", "release"))
  assert.equal(releaseDirectory({ LOCALAPPDATA: "C:/Local" }, "win32"), join("C:/Local", "tui-voice", "release"))

  writeFileSync(join(release.root, "playback.wasm"), "tampered")
  assert.throws(() => loadVoiceRelease({ TUI_VOICE_RELEASE: release.root }, "win32"), /does not match its receipt/)
  writeFileSync(join(release.root, "playback.wasm"), release.files["playback.wasm"])
  writeFileSync(join(release.root, "receipt.sha256"), "0".repeat(64) + "\n")
  assert.throws(() => loadVoiceRelease({ TUI_VOICE_RELEASE: release.root }, "win32"), /does not match its pin/)
})

test("a release receipt cannot name a file outside its directory or omit the platform bridge", t => {
  const release = releaseFixture(t)
  const unsafe = Buffer.from(JSON.stringify({ sha256: { "../outside": sha("x"), "playback.wasm": sha("y"), "tui-voice-bridge.exe": sha("z") } }))
  writeFileSync(join(release.root, "release.json"), unsafe)
  writeFileSync(join(release.root, "receipt.sha256"), sha(unsafe) + "\n")
  assert.throws(() => loadVoiceRelease({ TUI_VOICE_RELEASE: release.root }, "win32"), /Unsafe release file entry/)
  const missingBridge = Buffer.from(JSON.stringify({ sha256: { "tui-voice-bridge.exe": sha(release.files["tui-voice-bridge.exe"]) } }))
  writeFileSync(join(release.root, "release.json"), missingBridge)
  writeFileSync(join(release.root, "receipt.sha256"), sha(missingBridge) + "\n")
  assert.throws(() => loadVoiceRelease({ TUI_VOICE_RELEASE: release.root }, "linux"), /no capture bridge/)
})

test("plugin runtime resolves the configured interpreter and helper from the release", t => {
  const release = releaseFixture(t)
  const root = mkdtempSync(join(tmpdir(), "voice-root-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, "voice_helper.py"), "# helper\n")
  const config = resolveVoiceRuntime({
    root,
    platform: "win32",
    env: {
      TUI_VOICE_PYTHON: process.execPath,
      TUI_VOICE_RELEASE: release.root,
      TUI_VOICE_ORIGIN: "https://voice.invalid",
    },
  })
  assert.equal(config.python, process.execPath)
  assert.equal(config.helper, join(root, "voice_helper.py"))
  assert.equal(config.origin, "https://voice.invalid")
  assert.equal(config.release.root, release.root)
  assert.throws(() => resolveVoiceRuntime({
    root, platform: "win32",
    env: { TUI_VOICE_PYTHON: process.execPath, TUI_VOICE_RELEASE: release.root, TUI_VOICE_ORIGIN: "http://local" },
  }), /exact HTTPS origin/)
})

test("Desktop RPC carries the channel request and its status to the window", async t => {
  await releaseDesktopRuntime()
  t.after(() => releaseDesktopRuntime())
  const release = releaseFixture(t)
  const calls = []
  const runtimeConfig = {
    root: release.root, python: process.execPath, helper: join(release.root, "helper.py"),
    origin: "https://voice.invalid",
    release: { root: release.root, bridge: join(release.root, "tui-voice-bridge.exe"), playback: new Uint8Array([0]) },
  }
  const ctx = { session: { get() {}, prompt() {} }, provider: { get() {} }, model: { list() {} }, event: { subscribe() {} } }
  const auth = { verify: token => token === "fixture-token", ensure: async () => 4567, close: async () => {} }
  const handlers = desktopRpcHandlers({
    ctx,
    auth,
    resolve: () => runtimeConfig,
    create: () => ({
      channel: {
        async handle(body, live) {
          const chunks = []
          for await (const chunk of body) chunks.push(chunk)
          calls.push({ body: Buffer.concat(chunks).toString("utf8"), live: typeof live })
          const input = JSON.parse(calls.at(-1).body)
          if (input.op === "capabilities") return Response.json({ live: typeof live === "function" })
          if (input.op === "missing") return Response.json({ ok: false, error: "busy" }, { status: 409 })
          return Response.json({ ok: true })
        },
      },
      async close() {},
    }),
  })
  const sent = JSON.stringify({ op: "capabilities" })
  assert.deepEqual(JSON.parse(await handlers.request({ body: sent })), { status: 403, body: { error: "desktop-auth" } })
  assert.deepEqual(JSON.parse(await handlers.request({ body: sent, token: "wrong" })), { status: 403, body: { error: "desktop-auth" } })
  assert.equal(calls.length, 0)
  const ok = await handlers.request({ body: sent, token: "fixture-token" })
  assert.deepEqual(JSON.parse(ok), { status: 200, body: { live: true } })
  assert.equal(calls[0].body, sent)
  assert.equal(calls[0].live, "function")
  const refused = await handlers.request({ body: JSON.stringify({ op: "missing" }), token: "fixture-token" })
  assert.deepEqual(JSON.parse(refused), { status: 409, body: { ok: false, error: "busy" } })
  assert.deepEqual(JSON.parse(await handlers.request({ body: 7, token: "fixture-token" })), { status: 400, body: { error: "bad-request" } })
  assert.deepEqual(JSON.parse(await handlers.request({ body: "x".repeat(16385), token: "fixture-token" })), { status: 413, body: {} })
  const status = JSON.parse(await handlers.status())
  assert.equal(status.ready, true)
  assert.equal(status.live, true)
  assert.equal(status.desktopPort, 4567)
  assert.equal(status.features.sessionActive, false)
  assert.equal(status.features.events, true)
  await releaseDesktopRuntime()
  const unavailable = desktopRpcHandlers({
    auth,
    resolve: () => { throw Error("release missing") },
    create: () => { throw Error("unused") },
  })
  assert.deepEqual(JSON.parse(await unavailable.request({ body: sent, token: "fixture-token" })),
    { status: 503, body: { ok: false, error: "unavailable" } })
  assert.equal(JSON.parse(await unavailable.status()).live, false)
})

test("Desktop RPC withholds Live when the plugin context cannot bind it", async t => {
  await releaseDesktopRuntime()
  t.after(() => releaseDesktopRuntime())
  const release = releaseFixture(t)
  const runtimeConfig = {
    root: release.root, python: process.execPath, helper: join(release.root, "helper.py"),
    origin: "https://voice.invalid",
    release: { root: release.root, bridge: join(release.root, "tui-voice-bridge.exe"), playback: new Uint8Array([0]) },
  }
  const auth = { verify: token => token === "fixture-token", ensure: async () => 4567, close: async () => {} }
  let observed
  // Stock 2.6.5 ctx lacks session.active, session.inbox and session.message
  // (allowed), but never offers Live without the event stream.
  const ctx = { session: { get() {}, prompt() {} }, provider: { get() {} }, model: { list() {} } }
  assert.equal(nativeLiveContext(ctx), undefined)
  const handlers = desktopRpcHandlers({
    ctx,
    auth,
    resolve: () => runtimeConfig,
    create: () => ({
      channel: {
        async handle(body, live) {
          for await (const chunk of body) observed = { body: JSON.parse(Buffer.from(chunk).toString("utf8")), live: typeof live }
          return Response.json({ live: typeof live === "function" })
        },
      },
      async close() {},
    }),
  })
  const status = JSON.parse(await handlers.status())
  assert.equal(status.live, false)
  assert.equal(status.features.events, false)
  const caps = await handlers.request({ body: JSON.stringify({ op: "capabilities" }), token: "fixture-token" })
  assert.deepEqual(JSON.parse(caps), { status: 200, body: { live: false } })
  assert.equal(observed.live, "undefined")
})

test("the Desktop auth broker issues its token only to loopback without browser headers", async t => {
  const auth = createDesktopAuth()
  t.after(() => auth.close())
  const port = await auth.ensure()
  const url = `http://127.0.0.1:${port}/voice-token`
  const ok = await fetch(url)
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get("cache-control"), "no-store")
  const { token } = await ok.json()
  assert.match(token, /^[A-Za-z0-9_-]{43}$/)
  assert.equal(auth.verify(token), true)
  assert.equal(auth.verify("wrong"), false)
  assert.equal(auth.verify(undefined), false)
  for (const request of [
    { url, init: { headers: { origin: "http://evil.example" } } },
    { url, init: { headers: { "sec-fetch-site": "cross-site" } } },
    { url: `http://127.0.0.1:${port}/other`, init: {} },
    { url, init: { method: "POST" } },
  ]) {
    const response = await fetch(request.url, request.init)
    assert.equal(response.status, 403)
    assert.equal((await response.text()).includes(token), false)
  }
})

test("a Desktop channel accepts the live binding supplied by the RPC caller's location", async () => {
  const origin = "https://fixture.invalid"
  const drafts = nativeDraft(origin, () => ({ async cancel() {} }))
  const channel = desktopChannel(origin, drafts)
  const call = (body, live) => channel.handle([Buffer.from(JSON.stringify(body))], live)
  assert.equal(JSON.parse(await (await call({ op: "capabilities" })).text()).live, false)
  let bound = 0
  const live = async (session, directory, signal, model) => {
    bound++
    assert.deepEqual([session, directory, model], ["ses_demo", "C:/demo", { providerID: "local", id: "chat" }])
    assert.equal(signal.aborted, false)
    return { prompt: async () => {}, speak: async () => {}, stopSpeech() {} }
  }
  assert.equal(JSON.parse(await (await call({ op: "capabilities" }, live)).text()).live, true)
  const response = await call({ op: "live", session: "ses_demo", directory: "C:/demo", model: { providerID: "local", id: "chat" } }, live)
  assert.equal(response.status, 200)
  const started = await response.json()
  assert.match(started.run, /^\d+$/)
  assert.equal(bound, 1)
  await channel.close()
  await drafts.dispose()
})

function eventStream() {
  const queue = [], waiters = []
  let closed = false
  const push = value => {
    if (waiters.length) waiters.shift()(value)
    else queue.push(value)
  }
  return {
    push,
    close() { closed = true; for (const wake of waiters.splice(0)) wake(undefined) },
    async *iterate(signal) {
      while (!closed && !signal?.aborted) {
        if (queue.length) { yield queue.shift(); continue }
        const value = await new Promise(resolve => waiters.push(resolve))
        if (value !== undefined) yield value
      }
    },
  }
}

test("plugin-context Live sends a pinned spoken turn and reports delivery and completion", async () => {
  const sessionID = "ses_demo", directory = "C:/demo"
  const model = { providerID: "local", id: "chat" }
  const info = { id: sessionID, location: { directory }, time: { created: 1, updated: 1 }, model }
  const stream = eventStream()
  let subscribed
  const ready = new Promise(resolve => { subscribed = resolve })
  const prompts = []
  let active = {}
  let pending = []
  let cancelRemoves = true
  const ctx = {
    session: {
      async get({ sessionID: id }) { assert.equal(id, sessionID); return info },
      async active() { return active },
      async prompt(input) {
        prompts.push(input)
        return { id: input.id, sessionID, type: "user" }
      },
      inbox: {
        async list() { return pending },
        async cancel({ inboxID }) { if (cancelRemoves) pending = pending.filter(item => item.id !== inboxID) },
      },
      message: { async get() { throw Object.assign(Error("not found"), { _tag: "MessageNotFoundError", status: 404 }) } },
      instructions: { entry: { async put() {}, async remove() {} } },
      async switchModel() { assert.fail("Live must not switch the model") },
    },
    provider: { async get() { return { data: { id: "local", settings: { baseURL: "http://localhost:8080" } } } } },
    model: { async list() { return { data: [{ providerID: "local", id: "chat", name: "Chat", enabled: true, variants: [] }] } } },
    event: {
      subscribe(options) {
        assert.deepEqual(options.types.includes("session.inbox.delivered"), true)
        subscribed()
        return stream.iterate(options.signal)
      },
    },
  }
  const lifetime = new AbortController()
  const live = await nativeLiveContext(ctx)(sessionID, directory, lifetime.signal, model)
  assert.ok(live)
  await ready
  const controller = {
    calls: [],
    inboxDelivered(event) { this.calls.push(["delivered", event]) },
    inboxCancelled(event) { this.calls.push(["cancelled", event]) },
    inboxEnqueued() {},
    executionStarted(event) { this.calls.push(["started", event]) },
    executionEnded(event) { this.calls.push(["ended", event]) },
  }
  live.attach(controller)
  const id = live.newInboxID()
  assert.match(id, /^msg_[0-9a-f]{12}[0-9A-Za-z]{14}$/)
  pending = [{ id, type: "user" }]
  const receipt = await live.prompt("What changed?", { id })
  assert.deepEqual(receipt, { id, sessionID })
  assert.equal(prompts.length, 1)
  assert.deepEqual(prompts[0], { sessionID, id, text: "What changed?", delivery: "steer", resume: true })
  assert.equal(prompts[0].files, undefined)
  assert.equal(await live.isPending(id), true)
  stream.push({ type: "session.inbox.delivered", id: "ev-1", data: { sessionID, inboxID: id }, durable: { seq: 1 } })
  stream.push({ type: "session.execution.started", id: "ev-2", data: { sessionID }, durable: { seq: 2 } })
  stream.push({ type: "session.execution.succeeded", id: "ev-3", data: { sessionID }, durable: { seq: 3 } })
  await tick(); await tick(); await tick()
  assert.equal(controller.calls[0][0], "delivered")
  assert.equal(controller.calls[0][1].inboxID, id)
  assert.deepEqual(controller.calls[0][1], { inboxID: id, eventID: "ev-1", sequence: 1 })
  assert.equal(controller.calls.some(call => call[0] === "started"), true)
  const ended = controller.calls.find(call => call[0] === "ended")
  assert.deepEqual(ended[1], { outcome: "succeeded", eventID: "ev-3", sequence: 3 })
  assert.equal(await live.isPending(id), false)
  // A pending turn cancels through the same ctx inbox.
  const second = live.newInboxID()
  pending = [{ id: second, type: "user" }]
  await live.prompt("Second turn", { id: second })
  assert.equal(await live.isPending(second), true)
  assert.equal(await live.cancelPending(second), "cancelled")

  let sends = 0
  const signals = []
  ctx.session.inbox.list = async input => {
    assert.equal(input.sessionID, sessionID)
    signals.push(input)
    return pending
  }
  ctx.session.prompt = async input => {
    assert.equal(input.sessionID, sessionID)
    sends++
    throw Error("lost reply")
  }
  for (const outcome of ["pending", "delivered", "foreign", "ambiguous", "envelope", "unavailable"]) {
    const id = live.newInboxID()
    const reads = signals.length
    assert.equal(await live.readAdmission(id), "unknown")
    assert.equal(signals.length, reads)
    await assert.rejects(live.prompt("Lost", { id }))
    await assert.rejects(live.prompt("Again", { id }), /Unowned/)
    const queued = outcome === "pending" || outcome === "envelope"
    pending = queued ? [{id, sessionID}] :
      outcome === "foreign" ? [{id, sessionID:"elsewhere"}, {id:"other"}] : []
    ctx.session.message.get = async input => {
      assert.deepEqual(input, {sessionID, messageID:id})
      if (outcome === "pending") throw Object.assign(Error("missing"), { _tag:"MessageNotFoundError", status:404 })
      if (outcome === "envelope") return {error:"offline"}
      if (outcome === "ambiguous") throw Error("offline")
      return {id, type:"user", sessionID:outcome === "delivered" ? sessionID : "elsewhere"}
    }
    if (outcome === "unavailable") delete ctx.session.inbox.list
    assert.equal(await live.cancelPending(id), "unknown")
    assert.equal(await live.readAdmission(id), queued ? "pending" : outcome === "delivered" ? "delivered" : "unknown")
    if (queued) {
      assert.equal(await live.isPending(id), true)
      assert.equal(pending.length, 1)
      assert.equal(await live.cancelPending(id), outcome === "pending" ? "cancelled" : "unknown")
      assert.equal(pending.length, 0)
    }
  }
  assert.equal(sends, 6)
  assert.equal(pending.length, 0)
  lifetime.abort()
  stream.close()
})

test("plugin-context Live starts in a working chat, refuses an unreadable one and a changed model pin, and says why", async () => {
  const sessionID = "ses_demo", directory = "C:/demo", info = {
    id: sessionID, location: { directory }, time: { created: 1, updated: 1 },
    model: { providerID: "local", id: "chat" },
  }
  const base = {
    session: { get: async () => info, prompt: async () => ({}) },
    provider: { get: async () => ({ data: { id: "local", settings: { baseURL: "http://localhost:8080" } } }) },
    model: { list: async () => ({ data: [{ providerID: "local", id: "chat", name: "Chat", enabled: true }] }) },
    event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
  }
  const busyCtx = { ...base, session: { ...base.session, active: async () => ({ [sessionID]: { type: "running" } }) } }
  const working = await nativeLiveContext(busyCtx)(sessionID, directory, new AbortController().signal, info.model)
  assert.equal(working.chatBusy(), true)
  assert.equal(working.steersWhileBusy, true)
  const unreadable = { ...base, session: { ...base.session, active: async () => { throw Error("closed") } } }
  await assert.rejects(nativeLiveContext(unreadable)(sessionID, directory, new AbortController().signal, info.model), /could not say whether this chat is working/)
  const idleCtx = { ...base, session: { ...base.session, active: async () => ({}) } }
  await assert.rejects(nativeLiveContext(idleCtx)(sessionID, directory, new AbortController().signal, { providerID: "local", id: "other" }), /last used another model/)
  await assert.rejects(nativeLiveContext(idleCtx)(sessionID, directory, new AbortController().signal, undefined), /Choose a model/)
  await assert.rejects(nativeLiveContext(idleCtx)(sessionID, "C:/other", new AbortController().signal, info.model), /this computer's own server/)
  assert.equal(nativeLiveContext({ ...base, event: {} }), undefined)
  assert.equal(nativeLiveContext({ ...base, session: { get: base.session.get } }), undefined)
})

test("stock 2.6.5 Live context without active, inbox or history reads busy and idle from session timestamps", async () => {
  const sessionID = "ses_stock", directory = "C:/stock"
  const model = { providerID: "local", id: "chat" }
  const info = { id: sessionID, location: { directory }, time: { created: 1, updated: 1, idle: 500 }, model }
  const stream = eventStream()
  let subscribed
  const ready = new Promise(resolve => { subscribed = resolve })
  const prompts = []
  let current = info
  const ctx = {
    session: {
      async get({ sessionID: id }) { assert.equal(id, sessionID); return current },
      async prompt(input) {
        prompts.push(input)
        return { id: input.id, sessionID, type: "user" }
      },
      instructions: { entry: { async put() {}, async remove() {} } },
      async switchModel() { assert.fail("Live must not switch the model") },
    },
    provider: { async get() { return { data: { id: "local", settings: { baseURL: "http://localhost:8080" } } } } },
    model: { async list() { return { data: [{ providerID: "local", id: "chat", name: "Chat", enabled: true, variants: [] }] } } },
    event: {
      subscribe(options) {
        subscribed()
        return stream.iterate(options.signal)
      },
    },
  }
  const lifetime = new AbortController()
  const live = await nativeLiveContext(ctx)(sessionID, directory, lifetime.signal, model)
  assert.ok(live)
  await ready
  const controller = {
    calls: [],
    inboxDelivered(event) { this.calls.push(["delivered", event]) },
    inboxCancelled(event) { this.calls.push(["cancelled", event]) },
    inboxEnqueued() {},
    executionStarted(event) { this.calls.push(["started", event]) },
    executionEnded(event) { this.calls.push(["ended", event]) },
  }
  live.attach(controller)
  const id = live.newInboxID()
  const receipt = await live.prompt("Stock turn", { id })
  assert.deepEqual(receipt, { id, sessionID })
  assert.equal(prompts.length, 1)
  assert.deepEqual(prompts[0], { sessionID, id, text: "Stock turn", delivery: "steer", resume: true })
  assert.equal(await live.isPending(id), undefined)
  assert.equal(await live.readAdmission(id), "unknown")
  assert.equal(await live.cancelPending(id), "unknown")
  stream.push({ type: "session.inbox.delivered", id: "ev-1", data: { sessionID, inboxID: id }, durable: { seq: 1 } })
  stream.push({ type: "session.execution.started", id: "ev-2", data: { sessionID }, durable: { seq: 2 } })
  stream.push({ type: "session.execution.succeeded", id: "ev-3", data: { sessionID }, durable: { seq: 3 } })
  await tick(); await tick(); await tick()
  assert.deepEqual(controller.calls[0], ["delivered", { inboxID: id, eventID: "ev-1", sequence: 1 }])
  assert.equal(controller.calls.some(call => call[0] === "started"), true)
  assert.deepEqual(controller.calls.find(call => call[0] === "ended"),
    ["ended", { outcome: "succeeded", eventID: "ev-3", sequence: 3 }])
  lifetime.abort()
  stream.close()

  // Without the active map, the session's own busy/idle markers decide.
  const busy = { ...info, time: { created: 1, updated: 1, busy: 900, idle: 500 } }
  current = busy
  assert.equal((await nativeLiveContext(ctx)(sessionID, directory, new AbortController().signal, model)).chatBusy(), true)
  current = { id: sessionID, location: { directory }, model }
  await assert.rejects(nativeLiveContext(ctx)(sessionID, directory, new AbortController().signal, model), /could not say whether this chat is working/)
})

// The stock 2.6 host behind the real channel and controller: only the helper
// and the chat are stand-ins.
async function workingChat(t, { busy = true } = {}) {
  const sessionID = "ses_busy", directory = "C:/busy", model = { providerID: "local", id: "chat" }
  const chat = { busy, prompts: [], unreadable: false }
  const stream = eventStream()
  const ctx = {
    session: {
      async get() {
        return { id: sessionID, location: { directory }, model,
          time: chat.unreadable ? undefined : { created: 1, updated: 1, idle: 500, ...(chat.busy ? { busy: 900 } : {}) } }
      },
      async prompt(input) { chat.prompts.push(input); return { id: input.id, sessionID } },
    },
    provider: { async get() { return { data: { id: "local", settings: { baseURL: "http://localhost:8080" } } } } },
    model: { async list() { return { data: [{ providerID: "local", id: "chat", enabled: true, variants: [] }] } } },
    event: { subscribe: options => stream.iterate(options.signal) },
  }
  let emit
  const origin = "https://fixture.invalid"
  const drafts = nativeDraft(origin, (_run, _turn, send) => { emit = send; return { write() {}, async finish() {}, async cancel() {} } })
  const channel = desktopChannel(origin, drafts, undefined, nativeLiveContext(ctx))
  t.after(async () => { stream.close(); await channel.close(); await drafts.dispose() })
  const call = async body => {
    const answer = await channel.handle([Buffer.from(JSON.stringify(body))])
    const text = await answer.text()
    return { status: answer.status, body: text ? JSON.parse(text) : {} }
  }
  chat.start = () => call({ op: "live", capture: "helper", session: sessionID, directory, model })
  chat.call = call
  chat.say = (turn_id, text) => {
    emit({ event: "speech_start", turn_id }); emit({ event: "speech_end", turn_id }); emit({ event: "turn", turn_id, text })
  }
  let seq = 0
  chat.event = (type, data = {}) => stream.push({ type, id: "ev-" + ++seq, data: { sessionID, ...data }, durable: { seq } })
  return chat
}
const settled = async (check, what) => {
  for (let i = 0; i < 400; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 5)) }
  assert.fail("Timed out waiting for " + what)
}

test("Live starts while the agent works and steers the spoken turn at once, without waking it", async t => {
  const chat = await workingChat(t)
  const started = await chat.start()
  assert.equal(started.status, 200)
  chat.say(1, "Please also check the tests")
  await settled(() => chat.prompts.length, "the spoken turn")
  assert.equal(chat.prompts[0].text, "Please also check the tests")
  assert.equal(chat.prompts[0].delivery, "steer")
  assert.equal(chat.prompts[0].resume, false)
  // Read by the running reply: nothing is sent again when that reply ends.
  chat.event("session.inbox.delivered", { inboxID: chat.prompts[0].id })
  chat.busy = false
  chat.event("session.execution.succeeded")
  await new Promise(resolve => setTimeout(resolve, 700))
  assert.equal(chat.prompts.length, 1)
})

test("a spoken turn the ending reply never read is woken once, with the same message", async t => {
  const chat = await workingChat(t)
  assert.equal((await chat.start()).status, 200)
  chat.say(1, "One more thing")
  await settled(() => chat.prompts.length === 1, "the spoken turn")
  chat.busy = false
  chat.event("session.execution.succeeded")
  await settled(() => chat.prompts.length === 2, "the wake")
  assert.deepEqual(chat.prompts[1], { ...chat.prompts[0], resume: true })
  chat.event("session.inbox.delivered", { inboxID: chat.prompts[0].id })
  await new Promise(resolve => setTimeout(resolve, 600))
  assert.equal(chat.prompts.length, 2)
})

test("Stop in the chat is never undone by a waiting spoken turn", async t => {
  const chat = await workingChat(t)
  assert.equal((await chat.start()).status, 200)
  chat.say(1, "Do not run this now")
  await settled(() => chat.prompts.length === 1, "the spoken turn")
  chat.busy = false
  chat.event("session.execution.interrupted", { reason: "user" })
  await new Promise(resolve => setTimeout(resolve, 1300))
  assert.equal(chat.prompts.length, 1)
})

test("an idle chat still starts work from a spoken turn", async t => {
  const chat = await workingChat(t, { busy: false })
  assert.equal((await chat.start()).status, 200)
  chat.say(1, "Start the build")
  await settled(() => chat.prompts.length === 1, "the spoken turn")
  assert.equal(chat.prompts[0].resume, true)
})

test("a refused start and a stopped call carry the reason to the window", async t => {
  const chat = await workingChat(t)
  chat.unreadable = true
  const refused = await chat.start()
  assert.equal(refused.status, 409)
  assert.match(refused.body.reason, /could not say whether this chat is working/)
  chat.unreadable = false
  const started = await chat.start()
  assert.equal(started.status, 200)
  chat.event("session.execution.failed", { error: { message: "Free usage limit reached" } })
  let answer
  for (let i = 0; i < 100 && !answer?.body.checkChat; i++) {
    await new Promise(resolve => setTimeout(resolve, 5))
    answer = await chat.call({ op: "listen", key: started.body.key })
  }
  assert.equal(answer.body.reason, "Free usage limit reached")
})

test("Live history read failures stay unknown while a genuine 404 proves cancellation", async () => {
  const sessionID = "ses_history", directory = "C:/history"
  const model = { providerID: "local", id: "chat" }
  const info = { id: sessionID, location: { directory }, time: { created: 1, updated: 1, busy: undefined, idle: 10 }, model }
  let pending = []
  let message = () => { throw Error("socket closed") }
  const signals = []
  const ctx = {
    session: {
      async get() { return info },
      async active() { return {} },
      async prompt(input) { return { id: input.id, sessionID, type: "user" } },
      inbox: {
        async list(_input, options) { signals.push(options?.signal); return pending },
        async cancel({ inboxID }) { pending = pending.filter(item => item.id !== inboxID) },
      },
      message: { async get(input, options) { signals.push(options?.signal); return message(input) } },
    },
    provider: { async get() { return { data: { id: "local", settings: { baseURL: "http://localhost:8080" } } } } },
    model: { async list() { return { data: [{ providerID: "local", id: "chat", name: "Chat", enabled: true, variants: [] }] } } },
    event: { subscribe: () => ({ async *[Symbol.asyncIterator]() {} }) },
  }
  const live = await nativeLiveContext(ctx)(sessionID, directory, new AbortController().signal, model)
  assert.ok(live)
  const first = live.newInboxID()
  await live.prompt("First", { id: first })
  pending = []
  assert.equal(await live.readAdmission(first), "unknown")
  message = () => ({ type: "user", id: first })
  assert.equal(await live.readAdmission(first), "delivered")
  message = () => { throw Error("socket closed") }
  // isPending and readAdmission always pass a live AbortSignal to the client.
  pending = [{ id: first, type: "user" }]
  assert.equal(await live.isPending(first), true)
  assert.equal(await live.readAdmission(first, new AbortController().signal), "pending")
  assert.ok(signals.length > 0 && signals.every(signal => signal instanceof AbortSignal))
  // An aborted admission read fails safe and returns immediately.
  pending = []
  message = () => new Promise(() => {})
  assert.equal(await live.readAdmission(first, AbortSignal.abort()), "unknown")
  // Ambiguous history read after inbox withdrawal is unknown.
  pending = [{ id: first, type: "user" }]
  message = () => { throw Error("socket closed") }
  assert.equal(await live.cancelPending(first), "unknown")
  assert.equal(pending.length, 0)
  // A genuine missing-message answer proves cancellation.
  const second = live.newInboxID()
  pending = [{ id: second, type: "user" }]
  await live.prompt("Second", { id: second })
  message = () => { throw Object.assign(Error("missing"), { _tag: "MessageNotFoundError", status: 404 }) }
  assert.equal(await live.cancelPending(second), "cancelled")
})

// Card my51zxdy-1s-cfc9ru: OpenCode loads the plugin once per location and closes locations on their own (an idle
// project, or a watched plugin file rebuilding them one by one). Closing one location stopped the dictation another
// location's window was recording, because every instance released the shared runtime.
test("closing one location's plugin instance keeps the shared runtime and its dictation; the last one closes it", async t => {
  await releaseDesktopRuntime()
  t.after(() => releaseDesktopRuntime())
  const warn = console.warn
  console.warn = () => {}
  t.after(() => { console.warn = warn })
  const dispose = [await voicePlugin.setup({}), await voicePlugin.setup({})]
  let closed = 0
  const fake = { channel: {}, drafts: {}, preview: {}, async close() { closed++ } }
  assert.equal(await acquireDesktopRuntime(() => fake), fake)
  await dispose[0]()
  await dispose[0]()
  assert.equal(closed, 0, "one location closing must not stop the shared runtime")
  assert.equal(await acquireDesktopRuntime(() => { throw Error("must reuse the running runtime") }), fake)
  // A location rebuilt while the other still holds: the new instance shares the same runtime.
  const rebuilt = await voicePlugin.setup({})
  await dispose[1]()
  assert.equal(closed, 0)
  await rebuilt()
  assert.equal(closed, 1, "the last instance closes the runtime")
  const next = { channel: {}, drafts: {}, preview: {}, async close() {} }
  assert.equal(await acquireDesktopRuntime(() => next), next)
})
