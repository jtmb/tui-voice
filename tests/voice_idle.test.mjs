import test from "node:test"
import assert from "node:assert/strict"
import {
  DEFAULT_VOICE_IDLE_MINUTES,
  VOICE_IDLE_CHOICES,
  nextVoiceIdle,
  voiceIdleLabel,
} from "../src/voice_idle.ts"

test("TUI idle choices are the owner's list plus Off and cycle in order", () => {
  assert.deepEqual(Array.from(VOICE_IDLE_CHOICES), [0, 5, 10, 15, 30, 60])
  assert.equal(DEFAULT_VOICE_IDLE_MINUTES, 30)
  assert.equal(nextVoiceIdle(30, 1), 60)
  assert.equal(nextVoiceIdle(60, 1), 0)
  assert.equal(nextVoiceIdle(0, 1), 5)
  assert.equal(nextVoiceIdle(0, -1), 60)
  assert.equal(nextVoiceIdle(15, -1), 10)
  assert.equal(nextVoiceIdle(999, 1), 60, "an unknown saved value falls back to 30 min and steps")
})

test("TUI idle labels spell Off and 60 min", () => {
  assert.equal(voiceIdleLabel(0), "Off")
  assert.equal(voiceIdleLabel(5), "5 min")
  assert.equal(voiceIdleLabel(15), "15 min")
  assert.equal(voiceIdleLabel(60), "60 min")
})
