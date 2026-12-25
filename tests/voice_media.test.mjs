import test from "node:test"
import assert from "node:assert/strict"
import { media } from "../rust/web/install/media.mjs"
import { playback } from "../rust/web/install/playback.mjs"

function fixture(getUserMedia) {
  const host = new EventTarget()
  host.document = new EventTarget()
  host.navigator = { mediaDevices: { getUserMedia } }
  const errors = []
  host.AudioContext = class extends EventTarget {
    state = "running"
    async resume() {}
    async close() { host.closed = true }
    async decodeAudioData() { return {} }
    createBufferSource() {
      return host.source = {
        start() { host.started.resolve() }, stop() { host.stopped = true },
        connect() {}, disconnect() {},
      }
    }
  }
  host.started = Promise.withResolvers()
  return { host, errors, session: media(message => errors.push(message), host) }
}

test("stop while permission is pending releases a late microphone", async () => {
  const permission = Promise.withResolvers()
  const { session, host } = fixture(() => permission.promise)
  const result = session.start(() => assert.fail())
  await Promise.resolve()
  session.close()
  let stopped = 0
  permission.resolve({ getTracks: () => [{ stop() { stopped++ } }] })
  assert.equal(await result, false)
  assert.equal(stopped, 1)
  assert.equal(host.closed, true)
})

test("permission denial closes the context and cannot restart silently", async () => {
  const { session, errors } = fixture(async () => { throw new DOMException("", "NotAllowedError") })
  assert.equal(await session.start(() => true), false)
  assert.deepEqual(errors, ["Microphone permission denied"])
  await assert.rejects(session.start(() => true))
})

test("disconnect wins over a late permission denial and stops concurrent playback once", async () => {
  const permission = Promise.withResolvers(), asked = Promise.withResolvers()
  const { session, host, errors } = fixture(() => { asked.resolve(); return permission.promise })
  const playing = session.play(Uint8Array.of(1))
  await host.started.promise
  let stops = 0
  host.source.stop = () => stops++
  const opening = session.start(() => assert.fail("unexpected audio"))
  await asked.promise
  host.dispatchEvent(new Event("offline"))
  permission.reject(new DOMException("", "NotAllowedError"))
  assert.equal(await opening, false)
  assert.equal(await playing, false)
  session.close()
  assert.equal(stops, 1)
  assert.equal(host.closed, true)
  assert.deepEqual(errors, ["Disconnected"])
})

test("unplug during audio module loading releases every track and never installs a processor", async () => {
  const loading = Promise.withResolvers(), loaded = Promise.withResolvers()
  const track = Object.assign(new EventTarget(), { readyState: "live" })
  const stops = [0, 0]
  track.stop = () => stops[0]++
  const tracks = [track, { stop() { stops[1]++ } }]
  const { session, host, errors } = fixture(async () => ({
    getTracks: () => tracks, getAudioTracks: () => [track],
  }))
  host.AudioContext.prototype.audioWorklet = {
    addModule() { loading.resolve(); return loaded.promise },
  }
  let processors = 0
  host.AudioWorkletNode = class { constructor() { processors++ } }
  const opening = session.start(() => assert.fail("unexpected audio"))
  await loading.promise
  track.readyState = "ended"
  track.dispatchEvent(new Event("ended"))
  assert.deepEqual(stops, [1, 1])
  assert.equal(host.closed, true)
  loaded.resolve()
  assert.equal(await opening, false)
  host.dispatchEvent(new Event("offline"))
  assert.equal(processors, 0)
  assert.equal(session.mute(false), false)
  assert.deepEqual(errors, ["Microphone disconnected"])
  assert.deepEqual(stops, [1, 1])
})

test("network loss stops playback without acknowledging it", async () => {
  const { session, host, errors } = fixture()
  const result = session.play(Uint8Array.of(1))
  await host.started.promise
  await assert.rejects(session.play(Uint8Array.of(2)))
  host.dispatchEvent(new Event("offline"))
  assert.equal(await result, false)
  assert.equal(host.stopped, true)
  assert.deepEqual(errors, ["Disconnected"])
})

const block = { event: "audio", chunk: 0, offset: 0, part: null, seconds: 1,
  last: true, wav: btoa("fixture") }

test("private playback waits for actual end before acknowledgement or reading ahead", async () => {
  const { host, session } = fixture()
  session.close()
  const seen = []
  const player = playback({
    events: (async function* () {
      yield { ...block, last: false, wav: btoa("x".repeat(24576)) }
      yield { ...block, offset: 24576 }
      seen.push("next")
    })(),
    async played(chunk, part) { seen.push([chunk, part]) },
    async cancel() { assert.fail("unexpected cancellation") },
  }, host)
  const result = player.run()
  await host.started.promise
  assert.deepEqual(seen, [])
  host.source.onended()
  assert.equal(await result, true)
  assert.deepEqual(seen, [[0, null], "next"])
})

test("stopping an active private reply suppresses late playback receipts", async () => {
  const { host, session } = fixture()
  session.close()
  let cancelled = 0
  const player = playback({
    events: [block], async played() { assert.fail() }, async cancel() { cancelled++ },
  }, host)
  const result = player.run()
  await host.started.promise
  await player.stop()
  host.source.onended()
  assert.equal(await result, false)
  assert.equal(cancelled, 1)
})

test("malformed and truncated speech never reach the player", async () => {
  for (const event of [{ ...block, offset: 4 }, { ...block, chunk: 1 },
    { ...block, last: false, wav: btoa("x".repeat(24576)) }]) {
    const { host, session } = fixture()
    session.close()
    let cancelled = 0
    const player = playback({
      events: [event], async played() { assert.fail() }, async cancel() { cancelled++ },
    }, host)
    await assert.rejects(player.run(), /speech/)
    assert.equal(cancelled, 1)
    assert.equal(host.source, undefined)
  }
})
