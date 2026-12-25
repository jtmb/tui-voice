import test from "node:test"
import assert from "node:assert/strict"
import { unloadVoiceModels } from "../src/voice_unload.ts"

const idle = { live: false, dictating: false, speaking: false }
const calls = () => {
  const count = { stop: 0 }
  return {
    count,
    stop: async () => {
      count.stop++
      return {
        ok: true,
        stopped: {
          asr: { ok: true, stopping: true },
          tts: { ok: true, stopping: true },
        },
      }
    },
  }
}

test("TUI unload refuses while Live, dictation or read-aloud is active", async () => {
  for (const [state, message] of [
    [{ ...idle, live: true }, /End Live conversation/],
    [{ ...idle, dictating: true }, /Stop dictation/],
    [{ ...idle, speaking: true }, /Stop read-aloud/],
  ]) {
    const stop = calls()
    const result = await unloadVoiceModels({ ...state, stop: stop.stop })
    assert.equal(result.kind, "refused")
    assert.match(result.message, message)
    assert.equal(stop.count.stop, 0)
  }
})

test("TUI unload stops warm workers and distinguishes loaded from none", async () => {
  const both = calls()
  assert.deepEqual(await unloadVoiceModels({ ...idle, stop: both.stop }), {
    kind: "unloaded",
    unloaded: ["asr", "tts"],
    message: "Voice models unloaded. They reload on the next use.",
  })
  assert.equal(both.count.stop, 1)

  const one = await unloadVoiceModels({
    ...idle,
    stop: async () => ({
      ok: true,
      stopped: {
        asr: { ok: true, stopping: true },
        tts: { ok: true, stopping: false, state: "not running" },
      },
    }),
  })
  assert.equal(one.kind, "unloaded")
  assert.deepEqual(one.unloaded, ["asr"])

  const none = await unloadVoiceModels({
    ...idle,
    stop: async () => ({
      ok: true,
      stopped: {
        asr: { ok: true, stopping: false, state: "not running" },
        tts: { ok: true, stopping: false, state: "not running" },
      },
    }),
  })
  assert.deepEqual(none, {
    kind: "none",
    unloaded: [],
    message: "No voice models were loaded.",
  })
})

test("TUI unload reports helper rejection and failure payloads", async () => {
  const rejected = await unloadVoiceModels({
    ...idle,
    stop: async () => { throw Error("A worker did not stop") },
  })
  assert.deepEqual(rejected, {
    kind: "error",
    message: "Could not unload voice models: A worker did not stop",
  })

  const payload = await unloadVoiceModels({
    ...idle,
    stop: async () => ({ ok: false, error: "A worker did not stop; refusing to report a clean restart" }),
  })
  assert.deepEqual(payload, {
    kind: "error",
    message: "Could not unload voice models: A worker did not stop; refusing to report a clean restart",
  })
})
