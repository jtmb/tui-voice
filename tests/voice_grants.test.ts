import { test } from "node:test"
import assert from "node:assert/strict"
import { voiceGrants } from "../src/voice_grants.ts"

const origin = "https://voice.example"
const a = { origin, principal: "paired-a" }
const b = { origin, principal: "paired-b" }
const packet = new Uint8Array(29)
const ignore = () => {}

test("only the paired grant can feed or revoke its private pipe", async t => {
  const writes: Uint8Array[] = []
  let closed = 0
  const api = voiceGrants(origin, () => ({
    async write(frame) { writes.push(frame) },
    async finish() { assert.fail("unexpected drain") },
    async cancel() { closed++ },
  }))
  t.after(() => api.dispose())
  const first = api.issue(a)
  const second = api.issue(b)
  assert.throws(() => api.start({ ...a, origin: "null" }, first, "live", ignore))
  assert.throws(() => api.start(b, first, "live", ignore))
  assert.throws(() => api.start(a, first, "pc-mic" as "live", ignore))
  api.start(a, first, "draft", ignore)
  assert.throws(() => api.start(b, second, "live", ignore), /busy/)
  await assert.rejects(api.push(b, second, packet))
  await assert.rejects(api.revoke(b, first))
  await assert.rejects(api.push(a, first, new Uint8Array()))
  await assert.rejects(api.push(a, first, new Uint8Array(3228)))
  await api.push(a, first, packet)
  assert.deepEqual(writes, [Uint8Array.of(0, 29, ...packet)])
  await api.revoke(b, second)
  assert.equal(closed, 0)
  await api.revoke(a, first)
  assert.equal(closed, 1)
  assert.throws(() => api.start(a, first, "live", ignore))
})

test("expiry during a write keeps the reservation until cancellation confirms exit", async t => {
  let clock = 0
  const write = Promise.withResolvers<void>()
  const exit = Promise.withResolvers<void>()
  const api = voiceGrants(origin, () => ({
    write: () => write.promise,
    async finish() { assert.fail("unexpected drain") },
    cancel: () => exit.promise,
  }), () => clock)
  t.after(() => api.dispose())
  const first = api.issue(a)
  const release = api.start(a, first, "live", ignore)
  const pending = api.push(a, first, packet)
  await assert.rejects(api.push(a, first, packet), /backpressure/)
  clock = 900_000
  const second = api.issue(b)
  let settled = false
  const closed = release().then(() => { settled = true })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(settled, false)
  assert.throws(() => api.start(b, second, "draft", ignore), /busy/)
  write.resolve()
  exit.resolve()
  await assert.rejects(pending, /authorization/)
  await closed
  api.start(b, second, "draft", ignore)
  await release()
  assert.throws(() => api.start(b, second, "draft", ignore), /busy/)
  await api.dispose()
  assert.throws(() => api.issue(b))
})

test("only the owner can drain once, and a disconnect supersedes a pending finish", async t => {
  let drains = 0
  let cancels = 0
  const pending = Promise.withResolvers<void>()
  const api = voiceGrants(origin, () => ({
    async write() {},
    async finish() { if (++drains === 2) await pending.promise },
    async cancel() { cancels++ },
  }))
  t.after(() => api.dispose())
  const first = api.issue(a)
  const second = api.issue(b)
  api.start(a, first, "draft", ignore)
  await assert.rejects(api.finish(b, second))
  await api.finish(a, first)
  await assert.rejects(api.finish(a, first))
  api.start(b, second, "live", ignore)
  const end = api.finish(b, second)
  await assert.rejects(api.push(b, second, packet))
  await assert.rejects(api.finish(b, second))
  await api.revoke(b, second)
  pending.resolve()
  await assert.rejects(end, /authorization/)
  assert.equal(drains, 2)
  assert.equal(cancels, 1)
})

test("late responses never cross a revocation or new owner", async t => {
  const send: Array<(event: Record<string, unknown>) => void> = []
  const api = voiceGrants(origin, (_, deliver) => {
    send.push(deliver)
    return { async write() {}, async finish() {}, async cancel() {} }
  })
  t.after(() => api.dispose())
  const first = api.issue(a)
  const second = api.issue(b)
  const seen: unknown[] = []
  api.start(a, first, "draft", e => seen.push(e.id))
  send[0]({ id: 1 })
  await api.revoke(a, first)
  api.start(b, second, "draft", e => seen.push(e.id))
  send[0]({ id: 2 })
  send[1]({ id: 3 })
  await api.dispose()
  send[1]({ id: 4 })
  assert.deepEqual(seen, [1, 3])
})
