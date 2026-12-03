import {test} from "node:test"
import assert from "node:assert/strict"
import {DraftQueue} from "../src/draft_queue.ts"
import {LiveDraft} from "../live_draft.ts"

test("pending Live receipt and /voice-text share one write until the original chat can accept it", () => {
  const receipt = {sessionID: "A", origin: "live-recovery" as const, text: "\u001b (version two) \n (see the note)"}
  const queue = new DraftQueue<typeof receipt, {final: boolean; writer: LiveDraft}>()
  const seen: string[] = []
  let selected = true
  let value = "Typed:"
  let writers = 0
  const editor = {
    get plainText() { return value },
    hasSelection: () => selected,
    editBuffer: {measureText: (text: string) => text.length},
    gotoBufferEnd() {},
    insertText(text: string) { value += text; seen.push(value) },
  }
  const enqueue = (turn: typeof receipt) =>
    queue.enqueue(turn, () => { writers++; return {final: true, writer: new LiveDraft()} })
  const flush = (route: string) => queue.flush(route, (turn, entry) => {
    assert.equal(route, "A", "B must never receive an A draft")
    return entry.writer.apply(editor, turn.text, {origin: turn.origin})
  })

  enqueue(receipt) // automatic restore
  flush("A") // active selection blocks the write
  enqueue(receipt) // /voice-text: the very same logical receipt
  enqueue(receipt) // repeat while blocked
  assert.equal(queue.size, 1)
  assert.equal(writers, 1)
  assert.equal(queue.hasSession("A"), true)
  selected = false
  flush("B")
  assert.deepEqual(seen, [])
  assert.equal(queue.size, 1)
  flush("A")
  flush("A")
  assert.deepEqual(seen, ["Typed: (version two) (see the note)"])
  assert.equal(queue.size, 0)

  enqueue(receipt) // deliberate later reinsert after the first write completed
  enqueue({...receipt}) // another recognized turn may have exactly the same text
  assert.equal(queue.size, 2)
  flush("A")
  assert.equal(writers, 3)
  assert.equal(seen.length, 3)
  assert.equal(value, "Typed:" + " (version two) (see the note)".repeat(3))
})
