/** Must match MAX_PLAYBACK_CHUNK_SECONDS in voice_helper.py. */
export const MAX_PLAYBACK_CHUNK_SECONDS = 300
/** The Live controller and the local helper use the same finite batch size. */
export const MAX_LIVE_BATCH_CHARS = 700
/** Passive capability marker: v2 also requests fast previews for Desktop Live. */
export const LIVE_SPEECH_PROTOCOL = 2

export function validSpeechBatch(phrases: readonly string[], text: string): boolean {
  return Array.isArray(phrases) && phrases.length >= 2 && phrases.length <= MAX_LIVE_BATCH_CHARS &&
    text.length <= MAX_LIVE_BATCH_CHARS &&
    phrases.every(phrase => typeof phrase === "string" && phrase.length > 0 && phrase === phrase.trim()) &&
    phrases.reduce((length, phrase) => length + phrase.length, phrases.length - 1) === text.length &&
    phrases.join(" ") === text
}

/** Only a finite, in-range WAV duration can extend the speech safety timeout. */
export function playbackSeconds(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= MAX_PLAYBACK_CHUNK_SECONDS
    ? value
    : undefined
}
