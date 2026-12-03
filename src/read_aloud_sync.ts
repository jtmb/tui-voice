/**
 * The read-aloud persistence Ipc shared by the Desktop main process and its
 * windows.
 *
 * Desktop main owns the shared read-aloud file; a window reads and writes it
 * through this Ipc. Main also writes the audit line to the Desktop plugin log,
 * because window code has no logger of its own, and pushes a newer choice made
 * by the TUI to every open window as a `changed` event.
 *
 * The contract lives in its own module so the renderer entry does not import
 * the filesystem module that implements it.
 */
import { Ipc } from "@opencode/plugin/gui"
import { Schema } from "effect"

/** The four persisted fields, and nothing else. */
const ReadAloudRecord = Schema.Struct({
  readAloud: Schema.Boolean,
  updatedAt: Schema.Number,
  origin: Schema.String,
  surface: Schema.String,
})

const ReadAloudResult = Schema.Struct({
  ok: Schema.Boolean,
  applied: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.String),
  state: Schema.optional(ReadAloudRecord),
})

export const ReadAloudSync = Ipc.define({
  id: "tui-voice.read-aloud",
  methods: {
    read: {
      output: Schema.Struct({
        found: Schema.Boolean,
        readAloud: Schema.optional(Schema.Boolean),
        updatedAt: Schema.optional(Schema.Number),
        origin: Schema.optional(Schema.String),
        surface: Schema.optional(Schema.String),
      }),
    },
    write: {
      input: Schema.Struct({
        readAloud: Schema.Boolean,
        updatedAt: Schema.Number,
        origin: Schema.String,
        surface: Schema.String,
        from: Schema.Boolean,
        /**
         * The shared record's action time the caller is confirming (`0` when the
         * file is missing). A same-value write at a strictly newer time is a
         * legal confirm; without this field a same-value write stays a no-op.
         */
        fromUpdatedAt: Schema.optional(Schema.Number),
        /** This surface's ordered request number; a delayed older one is refused. */
        seq: Schema.optional(Schema.Number),
        /**
         * This window instance. Main keeps its duplicate guard per token, so a
         * reload or a second window starts fresh instead of being denied.
         */
        token: Schema.optional(Schema.String),
      }),
      output: ReadAloudResult,
    },
    /** The silent legacy migration, kept apart from the user-write gate. */
    migrate: {
      output: ReadAloudResult,
    },
    note: {
      input: Schema.Struct({
        origin: Schema.String,
        from: Schema.optional(Schema.Boolean),
        to: Schema.Boolean,
        reason: Schema.String,
      }),
      output: Schema.Struct({ok: Schema.Boolean}),
    },
  },
  events: {
    changed: ReadAloudRecord,
  },
})
