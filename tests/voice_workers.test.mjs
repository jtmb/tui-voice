import test from "node:test"
import assert from "node:assert/strict"
import { IDLE_CHOICE_MINUTES, validIdleMinutes, voiceWorkers } from "../src/voice_workers.ts"

test("idle choices are exactly the owner's values plus Off", () => {
  assert.deepEqual(IDLE_CHOICE_MINUTES, [5, 10, 15, 30, 60, 0])
  for (const minutes of [5, 10, 15, 30, 60, 0]) assert.equal(validIdleMinutes(minutes), true)
  for (const bad of [1, 2, 20, 45, 90, -5, 5.5, "5", null, undefined, true]) {
    assert.equal(validIdleMinutes(bad), false, `accepted ${String(bad)}`)
  }
})

test("worker controls run the warm helper with seconds and normalize results", async () => {
  const calls = []
  const workers = voiceWorkers(
    { python: "/synthetic/python", helper: "/synthetic/voice_helper.py" },
    async (args, timeout) => {
      calls.push({ args, timeout })
      if (args[0] === "--set-idle") {
        return JSON.stringify({
          ok: true, idle_seconds: Number(args[1]), idle_saved: true,
          applied: { asr: "updated", tts: "not running" },
        })
      }
      return JSON.stringify({
        ok: true,
        stopped: {
          asr: { ok: true, stopping: true },
          tts: { ok: true, stopping: false, state: "not running" },
        },
      })
    },
  )
  assert.deepEqual(await workers.setIdle(15), {
    ok: true, minutes: 15, idleSeconds: 900, saved: true,
    applied: { asr: "updated", tts: "not running" },
  })
  assert.deepEqual(calls[0].args, ["--set-idle", "900"])
  assert.equal(calls[0].timeout, 30000)
  assert.deepEqual(await workers.setIdle(0), {
    ok: true, minutes: 0, idleSeconds: 0, saved: true,
    applied: { asr: "updated", tts: "not running" },
  })
  assert.deepEqual(calls[1].args, ["--set-idle", "0"])
  assert.deepEqual(await workers.unload(), { ok: true, unloaded: ["asr"] })
  assert.deepEqual(calls[2].args, ["--stop"])
  const idle = voiceWorkers(
    { python: "/synthetic/python", helper: "/synthetic/voice_helper.py" },
    async () => JSON.stringify({
      ok: true,
      stopped: {
        asr: { ok: true, stopping: false, state: "not running" },
        tts: { ok: true, stopping: false, state: "not running" },
      },
    }),
  )
  assert.deepEqual(await idle.unload(), { ok: true, unloaded: [] })
})

test("saved idle limits stay saved when a worker cannot be updated, and helper failures surface", async () => {
  const saved = voiceWorkers(
    { python: "/synthetic/python", helper: "/synthetic/voice_helper.py" },
    async () => JSON.stringify({
      ok: false, idle_saved: true,
      error: "The voice idle limit was saved, but a running worker could not be updated.",
    }),
  )
  assert.deepEqual(await saved.setIdle(5), {
    ok: false, minutes: 5, idleSeconds: 300, saved: true,
    error: "The voice idle limit was saved, but a running worker could not be updated.",
  })
  const failed = voiceWorkers(
    { python: "/synthetic/python", helper: "/synthetic/voice_helper.py" },
    async () => JSON.stringify({ ok: false, idle_saved: false, error: "Could not save the voice idle limit: read only" }),
  )
  assert.deepEqual(await failed.setIdle(10), {
    ok: false, minutes: 10, idleSeconds: 600, saved: false,
    error: "Could not save the voice idle limit: read only",
  })
  const failedStop = voiceWorkers(
    { python: "/synthetic/python", helper: "/synthetic/voice_helper.py" },
    async () => JSON.stringify({
      ok: false,
      stopped: { asr: { ok: false, stopping: false }, tts: { ok: true, stopping: false } },
      error: "A worker did not stop",
    }),
  )
  assert.deepEqual(await failedStop.unload(), {
    ok: false, unloaded: [], error: "A worker did not stop",
  })
})

test("worker commands reject relative helper paths and unreadable output", async () => {
  const relative = voiceWorkers({ python: "python", helper: "voice_helper.py" })
  await assert.rejects(() => relative.setIdle(30), /Unavailable/)
  await assert.rejects(() => relative.unload(), /Unavailable/)
  const broken = voiceWorkers(
    { python: "/synthetic/python", helper: "/synthetic/voice_helper.py" },
    async () => "not json",
  )
  await assert.rejects(() => broken.unload(), /Unexpected token|JSON|Unexpected/)
  const missing = voiceWorkers(
    { python: "/synthetic/python", helper: "/synthetic/voice_helper.py" },
    async () => JSON.stringify({ stopped: {} }),
  )
  await assert.rejects(() => missing.unload(), /Unavailable/)
})
