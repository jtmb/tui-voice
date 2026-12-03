import catalog from "./stack/voice-catalog.json" with { type: "json" }
import samples from "./stack/voice-samples.json" with { type: "json" }

export type VoicePreset = { id: string; name: string }

export type VoiceLanguage = keyof typeof samples
export const VOICE_LOCALES: Readonly<Record<VoiceLanguage, { label: string; text: string }>> = samples
export type VoiceKind = "kokoro" | "blend"
export type CatalogVoice = VoicePreset & { lang: VoiceLanguage; kind: VoiceKind }

// Both surfaces and the local Python stack read the same IDs and models.
export const VOICE_PRESETS: CatalogVoice[] = catalog.map(entry => ({
  id: entry.id,
  name: entry.name,
  lang: entry.lang as VoiceLanguage,
  kind: entry.mix ? "blend" : "kokoro",
}))

export function filterVoicePresets(query = "", language = "all", kind = "all") {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return VOICE_PRESETS.filter(voice => {
    if (language !== "all" && voice.lang !== language) return false
    if (kind !== "all" && voice.kind !== kind) return false
    const searchable = `${voice.name} ${voice.id} ${VOICE_LOCALES[voice.lang].label} ${voice.kind === "blend" ? "local blend" : "Kokoro original"}`.toLowerCase()
    return terms.every(term => searchable.includes(term))
  })
}

export function voiceSample(id: string, clones: readonly CloneVoice[] = []) {
  const preset = VOICE_PRESETS.find(voice => voice.id === id)
  const base = clones.find(clone => `clone:${clone.id}` === id)?.base
  const lang = (preset ?? VOICE_PRESETS.find(voice => voice.id === base))?.lang ?? "en-us"
  return VOICE_LOCALES[lang].text
}

export function validVoice(id: string | undefined) {
  return VOICE_PRESETS.some((voice) => voice.id === id) ? (id as string) : "heart"
}

export function voiceName(id: string | undefined) {
  return VOICE_PRESETS.find((voice) => voice.id === (id || "heart"))?.name ?? "Heart"
}

export function nextVoice(id: string | undefined, direction = 1) {
  const current = VOICE_PRESETS.findIndex((voice) => voice.id === (id || "heart"))
  if (current < 0) return VOICE_PRESETS[0]
  return VOICE_PRESETS[
    (current + direction + VOICE_PRESETS.length) % VOICE_PRESETS.length
  ]
}

/** A cloned voice as the picker lists it; its id is the bare clone id. */
export type CloneVoice = { id: string; name: string; base?: string }

/** Presets first, then cloned voices under their speaker id (`clone:<id>`). */
export function voiceList(clones: readonly CloneVoice[] = []): VoicePreset[] {
  return [...VOICE_PRESETS, ...clones.map(clone => ({ id: `clone:${clone.id}`, name: clone.name }))]
}

/** The saved id when it still exists, else Heart. */
export function resolveVoice(id: string | undefined, clones: readonly CloneVoice[] = []) {
  return voiceList(clones).some(voice => voice.id === id) ? (id as string) : "heart"
}

export function nameOf(id: string | undefined, clones: readonly CloneVoice[] = []) {
  return voiceList(clones).find(voice => voice.id === (id || "heart"))?.name ?? "Heart"
}

/** Cycle presets and cloned voices together so a clone is one click away. */
export function cycleVoice(id: string | undefined, clones: readonly CloneVoice[] = [], direction = 1) {
  const voices = voiceList(clones)
  const current = voices.findIndex(voice => voice.id === (id || "heart"))
  if (current < 0) return voices[0]
  return voices[(current + direction + voices.length) % voices.length]
}
