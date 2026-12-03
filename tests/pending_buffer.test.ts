import {test} from "node:test"
import assert from "node:assert/strict"
import {PendingBuffer} from "../src/pending_buffer.ts"
import {applyDictation, LiveDictation} from "../src/live_dictation.ts"

test("a fresh pending final is cleaned and consumed at most once in its own chat", () => {
  const pending = new PendingBuffer()
  pending.set("A", "(gunshots) open the note")
  assert.deepEqual(pending.get(), {sessionID: "A", text: "open the note"})
  assert.equal(pending.take("A"), "open the note")
  assert.equal(pending.take("A"), undefined)
  pending.set("A", "(gunshots)")
  assert.equal(pending.get(), undefined)
})

test("an owner-bound final survives a hidden composer with an independent writer snapshot", () => {
  for (const [final, expected] of [["thunder", "Typed: thunder"], ["(gunshots)", "Typed:"]]) {
    const owner = {}
    const pending = new PendingBuffer<{owner: object; writer: LiveDictation}>()
    const live = new LiveDictation()
    live.start("Typed:")
    let value = live.partial("Typed:", "gunshots")!
    pending.setPreview("A", final, {owner, writer: live.fork()})
    live.reset()
    const entry = pending.takeEntry("A")
    assert.equal(entry?.preview?.owner, owner)
    assert.equal(entry?.text, final)
    assert.equal(pending.takeEntry("A"), undefined)
    const composer = {
      text: () => value,
      setText: (next: string) => {value = next},
      insert: (next: string) => {value += next},
    }
    if (!entry?.preview) assert.fail("owner-bound final must carry its writer")
    assert.equal(applyDictation(entry.preview.writer, composer, entry.text), true)
    assert.equal(value, expected)
  }
})

test("route mismatch, replacement and clear retire the whole buffered snapshot", () => {
  const pending = new PendingBuffer<object>()
  pending.setPreview("A", "(gunshots)", {})
  assert.equal(pending.takeEntry("B"), undefined)
  assert.equal(pending.get(), undefined)
  pending.setPreview("A", "(gunshots)", {})
  pending.set("B", "fresh final")
  assert.deepEqual(pending.takeEntry("B"), {sessionID: "B", text: "fresh final"})
  pending.setPreview("A", "(gunshots)", {})
  pending.clear()
  assert.equal(pending.takeEntry("A"), undefined)
})
