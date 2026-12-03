import { test } from "node:test"
import assert from "node:assert/strict"
import samples from "../stack/voice-samples.json" with { type: "json" }
import { VOICE_PRESETS, cycleVoice, filterVoicePresets, nameOf, resolveVoice, voiceList, voiceSample } from "../voices.ts"

const clones = [
  { id: "ada-ab12cd", name: "Ada" },
  { id: "sam-123456", name: "Sam" },
]

test("presets are listed first and clones use the clone: prefix", () => {
  const all = voiceList(clones)
  assert.equal(all.length, VOICE_PRESETS.length + 2)
  assert.deepEqual(all.at(-2), { id: "clone:ada-ab12cd", name: "Ada" })
  assert.deepEqual(all.at(-1), { id: "clone:sam-123456", name: "Sam" })
})

test("a saved clone id resolves and names its clone", () => {
  assert.equal(resolveVoice("clone:ada-ab12cd", clones), "clone:ada-ab12cd")
  assert.equal(nameOf("clone:ada-ab12cd", clones), "Ada")
})

test("a removed or unknown voice falls back to Heart", () => {
  assert.equal(resolveVoice("clone:gone", clones), "heart")
  assert.equal(resolveVoice(undefined, clones), "heart")
  assert.equal(nameOf("clone:gone", clones), "Heart")
})

test("cycling walks presets into clones and wraps", () => {
  const last = VOICE_PRESETS.at(-1)!
  assert.equal(cycleVoice(last.id, clones).id, "clone:ada-ab12cd")
  assert.equal(cycleVoice("clone:sam-123456", clones).id, "heart")
  assert.equal(cycleVoice("heart", clones, -1).id, "clone:sam-123456")
})

test("all 64 catalog entries are selectable and have a sample", () => {
  assert.equal(VOICE_PRESETS.length, 64)
  assert.equal(new Set(VOICE_PRESETS.map(voice => voice.id)).size, 64)
  for (const preset of VOICE_PRESETS) {
    assert.equal(resolveVoice(preset.id), preset.id)
    assert.ok(samples[preset.lang].text.trim(), `${preset.id} needs a nonempty locale sample`)
    assert.equal(voiceSample(preset.id), samples[preset.lang].text)
  }
})

test("search combines language, name and kind filters", () => {
  assert.equal(filterVoicePresets("", "all", "kokoro").length, 54)
  assert.equal(filterVoicePresets("", "all", "blend").length, 10)
  assert.equal(filterVoicePresets("", "ja").length, 6)
  assert.deepEqual(filterVoicePresets("  JAPANESE   sakura ", "ja", "blend").map(voice => voice.id), ["blend-sakura"])
  assert.deepEqual(filterVoicePresets("sakura", "es"), [])
  assert.deepEqual(filterVoicePresets("dora").map(voice => voice.id), ["portuguese", "dora-es"])
})

test("auditions match the voice and clone base locale", () => {
  assert.match(voiceSample("blend-sakura"), /^こんにちは/)
  assert.match(voiceSample("portuguese"), /^Olá/)
  assert.equal(voiceSample("clone:test", [{ id: "test", name: "Test", base: "dora-es" }]), voiceSample("dora-es"))
})
