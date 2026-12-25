// TUI idle-unload choices, in minutes. 0 means Off: keep the loaded models.
export const VOICE_IDLE_CHOICES = [0, 5, 10, 15, 30, 60] as const
export const DEFAULT_VOICE_IDLE_MINUTES = 30

export function voiceIdleLabel(minutes: number) {
  return minutes === 0 ? "Off" : `${minutes} min`
}

export function nextVoiceIdle(current: number, direction: number) {
  let index = VOICE_IDLE_CHOICES.indexOf(current as (typeof VOICE_IDLE_CHOICES)[number])
  if (index < 0) index = VOICE_IDLE_CHOICES.indexOf(DEFAULT_VOICE_IDLE_MINUTES)
  return VOICE_IDLE_CHOICES[(index + direction + VOICE_IDLE_CHOICES.length) % VOICE_IDLE_CHOICES.length]
}
