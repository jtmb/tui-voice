import type { LiveConversationController } from "../live_controller.ts"
import { cleanTranscript, joinDictation, normalizeTranscript } from "./live_dictation.ts"

// Only the native owner supplies a controller, already pinned to its chat.
// A manual run has no prompt function and cannot accidentally steer.
type Target = { mode: "draft"; update: (edit: (current: string) => string) => void
    /** The words so far, for the message box while the person still speaks. */
    words?: (text: string) => void
    retract?: () => void }
  | { mode: "live"; controller: LiveConversationController }

export function browserConversation(target: Target) {
  let highest = 0
  let generation = 0
  return {
    begin() {
      const current = ++generation
      const base = highest
      let final = false
      return (message: Record<string, unknown>) => {
        if (current !== generation || final) return
        if (target.mode === "draft") {
          if (message.event === "partial" && typeof message.text === "string")
            target.words?.(cleanTranscript(message.text, { partial: true }))
          if (message.ok !== true || typeof message.text !== "string") return
          final = true
          const text = cleanTranscript(message.text)
          if (text) target.update(value => joinDictation(value, text))
          else if (normalizeTranscript(message.text)) target.retract?.()
          return
        }
        const { event, turn_id, text } = message
        if (event !== "speech_start" && event !== "speech_end" &&
            event !== "partial" && event !== "turn") return
        if (typeof turn_id !== "number" || turn_id < 1 || !Number.isSafeInteger(base + turn_id))
          throw Error("Invalid Voice turn")
        highest = Math.max(highest, base + turn_id)
        target.controller.capture({ event, turn_id: base + turn_id,
          text: typeof text === "string" ? text : undefined })
      }
    },
    detach() { generation++ },
  }
}
