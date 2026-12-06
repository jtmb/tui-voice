import { Ipc } from "@opencode/plugin/gui"
import { Schema } from "effect"

// One contract for both processes: windows call these methods and main owns the
// local Python children, so a window reload never leaves a player or mic open.
export const Voice = Ipc.define({
  id: "tui-voice.voice",
  methods: {
    dictation: {
      input: Schema.Struct({
        action: Schema.Literals(["start", "stop", "abandon"]),
        turnID: Schema.String,
        // Only a mounted chat has a routing ID. The turn ID is never a chat ID.
        sessionID: Schema.optional(Schema.String),
        mic: Schema.optional(Schema.String),
        threshold: Schema.optional(Schema.Number),
        gain: Schema.optional(Schema.Number),
        // Live conversation: run the helper's `listen` command on the same
        // single microphone reservation and forward its turn events on `live`.
        conversation: Schema.optional(Schema.Boolean),
        silence: Schema.optional(Schema.Number),
      }),
      output: Schema.Struct({
        ok: Schema.Boolean,
        phase: Schema.String,
        error: Schema.optional(Schema.String),
        // Echoed by a main process that runs Live conversation. A main loaded
        // before Live existed drops the unknown `conversation` input and starts
        // plain dictation; the window detects the missing echo and refuses.
        conversation: Schema.optional(Schema.Boolean),
      }),
    },
    speak: {
      input: Schema.Struct({
        text: Schema.String,
        phrases: Schema.optional(Schema.Array(Schema.String)),
        sessionID: Schema.String,
        voice: Schema.optional(Schema.String),
        requestID: Schema.String,
        startChunk: Schema.optional(Schema.Number),
      }),
      output: Schema.Struct({ ok: Schema.Boolean, error: Schema.optional(Schema.String) }),
    },
    stopSpeech: {
      input: Schema.Struct({ requestID: Schema.String }),
      output: Schema.Struct({ ok: Schema.Boolean }),
    },
    status: {
      output: Schema.Struct({
        listening: Schema.Boolean,
        speaking: Schema.Boolean,
        // Capability: this main runs Live conversation. Read before Live starts
        // anything; a main loaded before Live existed omits it.
        live: Schema.optional(Schema.Boolean),
        // Older Live-capable mains omit this and drop the new speech fields.
        liveSpeechProtocol: Schema.optional(Schema.Number),
        // The turn whose recorder still holds the microphone; absent once it is gone.
        captureTurn: Schema.optional(Schema.String),
      }),
    },
    clones: {
      output: Schema.Struct({
        models: Schema.Boolean,
        clones: Schema.Array(
          Schema.Struct({
            id: Schema.String,
            name: Schema.String,
            base: Schema.String,
            seconds: Schema.Number,
          }),
        ),
      }),
    },
    recordClone: {
      input: Schema.Struct({
        name: Schema.String,
        seconds: Schema.Number,
        mic: Schema.optional(Schema.String),
      }),
      output: Schema.Struct({ ok: Schema.Boolean, error: Schema.optional(Schema.String) }),
    },
    importClone: {
      input: Schema.Struct({ name: Schema.String, path: Schema.String }),
      output: Schema.Struct({ ok: Schema.Boolean, error: Schema.optional(Schema.String) }),
    },
    removeClone: {
      input: Schema.Struct({ id: Schema.String }),
      output: Schema.Struct({ ok: Schema.Boolean, error: Schema.optional(Schema.String) }),
    },
    stopClone: {
      output: Schema.Struct({ ok: Schema.Boolean }),
    },
    setupClones: {
      output: Schema.Struct({ ok: Schema.Boolean, error: Schema.optional(Schema.String) }),
    },
  },
  events: {
    dictation: Schema.Struct({
      turnID: Schema.String,
      sessionID: Schema.optional(Schema.String),
      phase: Schema.String,
      text: Schema.optional(Schema.String),
      detail: Schema.optional(Schema.String),
    }),
    // One Live conversation capture event: speech_start, speech_end, partial (the
    // words so far in a turn that is still open) or turn (the final words).
    live: Schema.Struct({
      turnID: Schema.String,
      event: Schema.Literals(["speech_start", "speech_end", "partial", "turn"]),
      turn_id: Schema.Number,
      text: Schema.optional(Schema.String),
      reason: Schema.optional(Schema.String),
    }),
    speech: Schema.Struct({
      sessionID: Schema.String,
      requestID: Schema.String,
      phase: Schema.String,
      chunk: Schema.optional(Schema.Number),
      detail: Schema.optional(Schema.String),
      /** On `playing` only: the validated length of the WAV about to play. */
      seconds: Schema.optional(Schema.Number),
    }),
    clone: Schema.Struct({
      phase: Schema.String,
      detail: Schema.optional(Schema.String),
      seconds: Schema.optional(Schema.Number),
      id: Schema.optional(Schema.String),
      name: Schema.optional(Schema.String),
      error: Schema.optional(Schema.String),
    }),
  },
})
