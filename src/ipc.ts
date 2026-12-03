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
      }),
      output: Schema.Struct({
        ok: Schema.Boolean,
        phase: Schema.String,
        error: Schema.optional(Schema.String),
      }),
    },
    speak: {
      input: Schema.Struct({
        text: Schema.String,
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
      output: Schema.Struct({ listening: Schema.Boolean, speaking: Schema.Boolean }),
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
    speech: Schema.Struct({
      sessionID: Schema.String,
      requestID: Schema.String,
      phase: Schema.String,
      chunk: Schema.optional(Schema.Number),
      detail: Schema.optional(Schema.String),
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
