import test from "node:test"
import assert from "node:assert/strict"
import { capture } from "../rust/web/install/capture.mjs"
import { bindDraft } from "../rust/web/install/draft.mjs"
import { nativeDraft } from "../src/native_draft.ts"
import { draftRoute } from "../src/draft_route.ts"
import { draftChannel } from "../rust/web/install/channel.mjs"
import { voiceGrants } from "../src/voice_grants.ts"
import { browserConversation } from "../src/browser_conversation.ts"
import { LiveConversationController } from "../live_controller.ts"

function microphone() {
  const host = new EventTarget()
  const track = Object.assign(new EventTarget(), {
    readyState: "live", stop() { this.readyState = "ended" },
  })
  host.document = new EventTarget()
  host.navigator = { mediaDevices: { async getUserMedia() {
    return { getTracks: () => [track], getAudioTracks: () => [track] }
  } } }
  host.AudioContext = class extends EventTarget {
    state = "running"
    sampleRate = 16000
    audioWorklet = { async addModule() {} }
    async resume() {}
    async close() {}
    createMediaStreamSource() { return { connect(node) { host.port = node.port } } }
  }
  host.AudioWorkletNode = class {
    port = { postMessage() {}, close() {} }
    disconnect() {}
  }
  return { host, track }
}

for (const issue of ["permission","device","offline","service"]) {
  test(`Desktop reports only a safe recovery category: ${issue}`,async()=>{
    const {host,track}=microphone()
    const phases=[]
    let cancels=0
    if(issue==="permission")host.navigator.mediaDevices.getUserMedia=async()=>{
      throw Object.assign(Error("private driver information"),{name:"NotAllowedError"})
    }
    const action=bindDraft({VoiceEncoder:FixtureEncoder,draftState:(...args)=>phases.push(args)},
      async()=>({run:"7",turn:"8",desktop:true,async cancel(){cancels++},async push(){throw Error("private server details")}}),host)
    await action("live")
    if(issue==="device")track.dispatchEvent(new Event("ended"))
    if(issue==="offline")host.dispatchEvent(new Event("offline"))
    if(issue==="service")host.port.onmessage({data:new Float32Array(320).fill(.5)})
    await new Promise(resolve=>setImmediate(resolve))
    assert.deepEqual(phases.at(-1),["live-stopped","",issue])
    assert.equal(cancels,1)
    assert.doesNotMatch(JSON.stringify(phases),/private/)
  })
}

test("same-origin draft requests need native pairing on every frame", async t => {
  const base = new URL("https://example.test/apps/voice/")
  const owner = { origin: base.origin, principal: "paired" }
  let peer = owner
  const registry = nativeDraft(base.origin, (_, __, emit) => ({
    async write() {}, async cancel() {},
    async finish() { emit({ ok: true, text: "private draft" }) },
  }))
  t.after(() => registry.dispose())
  const route = draftRoute(base, registry)
  const connect = draftChannel(base, (url, init) => {
    assert.equal(url.search, "")
    assert.equal(init.redirect, "error")
    const request = new Request(url, init)
    request.headers.set("origin", base.origin)
    request.headers.set("content-length", String(init.body.length))
    return route(request, () => peer)
  })
  const link = await connect(new AbortController().signal)
  peer = undefined
  await assert.rejects(link.push(new Uint8Array(29)))
  peer = { ...owner, principal: "other" }
  await assert.rejects(link.push(new Uint8Array(29)))
  peer = owner
  await link.push(new Uint8Array(29))
  assert.equal(await link.finish(), "private draft")
  await assert.rejects(link.finish())
})

// Stand-in for the as-yet uncompiled WASM boundary, not a speech engine.
class FixtureEncoder {
  desktop() {}
  constructor(run, turn, rate) {
    assert.deepEqual([run, turn, rate], [7n, 8n, 16000])
  }
  push(samples) {
    assert.equal(samples[0], 0.5)
    return new Uint8Array(29).fill(1)
  }
  finish() { return new Uint8Array(29).fill(2) }
  free() {}
}

test("draft UI through verified native adapter returns only cleaned final words", async t => {
  const { host, track } = microphone()
  const origin = "https://voice.example"
  let peer = { origin, principal: "phone" }
  let launched, frames = 0
  const registry = nativeDraft(origin, (run, turn, emit) => {
    launched = [run, turn]
    return {
      async write() { frames++ },
      async finish() { emit({ ok: true, text: "[music] good morning", path: "private" }) },
      async cancel() {},
    }
  })
  t.after(() => registry.dispose())
  const signal = new AbortController().signal
  assert.throws(() => registry.connect(() => undefined, signal), /Pairing/)
  const states = []
  const action = bindDraft({
    VoiceEncoder: class extends FixtureEncoder {
      constructor(run, turn, hz) {
        super(7n, 8n, hz)
        assert.deepEqual([run, turn], launched)
      }
    },
    draftState: (...state) => states.push(state),
  }, signal => registry.connect(() => peer, signal), host)
  await action("start")
  assert.equal(states.at(-1)[0], "recording")
  assert.throws(() => registry.connect(() => peer, signal), /busy/)
  host.port.onmessage({ data: new Float32Array(320).fill(.5) })
  await action("finish")
  assert.equal(frames, 2)
  assert.equal(track.readyState, "ended")
  assert.deepEqual(states.at(-1), ["idle", "good morning"])
  const link = registry.connect(() => peer, signal)
  peer = { origin, principal: "other" }
  await assert.rejects(link.finish(), /Pairing ended/)
  await link.cancel()
})

test("synthetic microphone drains in order through one grant into an edited draft", async t => {
  const { host, track } = microphone()
  let draft = "Initial"
  const target = browserConversation({ mode: "draft", update: edit => { draft = edit(draft) } })
  const peer = { principal: "phone", origin: "https://voice.example" }
  const writes = []
  const grants = voiceGrants(peer.origin, (_, deliver) => ({
    async write(frame) { writes.push(frame[2]) },
    async finish() {
      deliver({ ok: true, text: "hello world" })
      deliver({ ok: true, text: "duplicate" })
    },
    async cancel() {},
  }))
  t.after(() => grants.dispose())
  const token = grants.issue(peer)
  grants.start(peer, token, "draft", target.begin())
  const mic = capture(FixtureEncoder, {
    run: 7n, turn: 8n,
    push: packet => grants.push(peer, token, packet),
    finish: () => grants.finish(peer, token),
    cancel: () => grants.revoke(peer, token),
  }, host)
  assert.equal(await mic.start(), true)
  host.port.onmessage({ data: new Float32Array(640).fill(.5) })
  draft = "Edited"
  await mic.finish()
  assert.equal(track.readyState, "ended")
  assert.deepEqual(writes, [1, 1, 2])
  assert.equal(draft, "Edited hello world")
  await mic.cancel()
  grants.start(peer, token, "draft", target.begin())
})

test("floating microphone releases its track, reopens on a fresh turn and cannot restart after End", async () => {
  const { host, track } = microphone()
  const second = microphone().track
  const first = host.navigator.mediaDevices.getUserMedia
  let openings = 0
  host.navigator.mediaDevices.getUserMedia = async () => ++openings === 1 ? first()
    : {getTracks:()=>[second],getAudioTracks:()=>[second]}
  let starts = 0, stops = 0
  const action = bindDraft({ VoiceEncoder: FixtureEncoder, draftState() {} }, async () => {
    starts++
    return { run:"7", turn:"8", desktop:true, async cancel() { stops++ },
      async pause(){assert.equal(track.readyState,"ended")},async resume(){return {run:"7",turn:"9"}} }
  }, host)
  assert.equal(await action("unmute"), false)
  await action("live")
  assert.equal(await action("mute"), true)
  assert.equal(track.readyState,"ended")
  assert.equal(await action("mute"),false)
  assert.equal(await action("unmute"), true)
  assert.equal(second.readyState,"live")
  assert.equal(openings,2)
  await action("end-live")
  assert.equal(track.readyState, "ended")
  assert.equal(second.readyState, "ended")
  assert.equal(await action("unmute"), false)
  assert.equal(starts, 1)
  assert.equal(stops, 1)
})

test("End while unmute is pending cannot reopen a microphone",async()=>{
  const {host,track}=microphone()
  const resume=Promise.withResolvers(),entered=Promise.withResolvers()
  let opens=0
  const get=host.navigator.mediaDevices.getUserMedia
  host.navigator.mediaDevices.getUserMedia=()=>{opens++;return get()}
  const action=bindDraft({draftState(){}},async()=>({run:"7",turn:"1",desktop:true,
    async pause(){},async cancel(){},resume(){entered.resolve();return resume.promise}}),host)
  await action("live")
  assert.equal(await action("mute"),true)
  const pending=action("unmute")
  await entered.promise
  await action("end-live")
  resume.resolve({run:"7",turn:"2"})
  assert.equal(await pending,false)
  assert.equal(opens,1)
  assert.equal(track.readyState,"ended")
})

test("End after server unmute closes a late device without reporting Live again", async()=>{
  const {host}=microphone()
  const late=microphone().track
  const permission=Promise.withResolvers(), asked=Promise.withResolvers()
  const phases=[]
  const action=bindDraft({draftState:state=>phases.push(state)},async()=>({
    run:"7",turn:"1",desktop:true,async pause(){},async cancel(){},
    async resume(){return {run:"7",turn:"2"}},
  }),host)
  await action("live")
  await action("mute")
  host.navigator.mediaDevices.getUserMedia=()=>{asked.resolve();return permission.promise}
  const pending=action("unmute")
  await asked.promise
  await action("end-live")
  permission.resolve({getTracks:()=>[late],getAudioTracks:()=>[late]})
  assert.equal(await pending,false)
  assert.equal(late.readyState,"ended")
  assert.deepEqual(phases,["idle","opening","live","idle"])
})

test("a busy Desktop link coalesces waiting frames without losing the tail", async () => {
  const {host} = microphone()
  const sent = []
  class DesktopEncoder extends FixtureEncoder { desktop() {} }
  const mic = capture(DesktopEncoder, {
    desktop:true, run:7n, turn:8n,
    async push(...frames) { sent.push(frames.map(frame => frame[0])) },
    async finish() {}, async cancel() { assert.fail() },
  },host)
  await mic.start()
  for (let i=0; i<3; i++) host.port.onmessage({data:new Float32Array(320).fill(.5)})
  await mic.finish()
  assert.deepEqual(sent,[[1,1],[1,2]])
})

test("slow transport closes the microphone instead of buffering unbounded speech", async () => {
  const { host, track } = microphone()
  let cancelled = 0
  const mic = capture(FixtureEncoder, {
    run: 7n, turn: 8n,
    async push() { assert.fail("queued audio escaped cancellation") },
    async finish() { assert.fail("unexpected drain") },
    async cancel() { cancelled++ },
  }, host)
  await mic.start()
  for (let i = 0; i < 11; i++)
    host.port.onmessage({ data: new Float32Array(320).fill(.5) })
  await mic.cancel()
  assert.equal(cancelled, 1)
  assert.equal(track.readyState, "ended")
  await assert.rejects(mic.finish(), /closed/)
})

test("shared Live controller ignores stale capture and only admits finalized words", async t => {
  const prompts = []
  const controller = new LiveConversationController({
    async prompt(text) { prompts.push(text) },
    async speak() {}, stopSpeech() {},
  })
  t.after(() => controller.stop())
  const target = browserConversation({ mode: "live", controller })
  const old = target.begin()
  old({ event: "speech_start", turn_id: 1 })
  old({ event: "turn", turn_id: 1, text: "" })
  const next = target.begin()
  old({ event: "turn", turn_id: 2, text: "late words" })
  next({ event: "speech_start", turn_id: 1 })
  next({ event: "partial", turn_id: 1, text: "please" })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(prompts, [])
  next({ event: "speech_end", turn_id: 1 })
  next({ event: "turn", turn_id: 1, text: "please read the document" })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(prompts, ["please read the document"])
})
