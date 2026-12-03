/**
 * The keybind persistence Ipc shared by the Desktop main process and its
 * windows.
 *
 * Main owns `keybinds.json` (the same file and format the TUI reads); a window
 * only asks for the record and asks main to save or clear one chord. The
 * renderer therefore never imports `node:fs`, `node:os` or `node:path`, and a
 * slow read cannot block the plugin's setup.
 */
import { Ipc } from "@opencode/plugin/gui"
import { Schema } from "effect"

const WireRecord = Schema.Struct({
  version: Schema.Number,
  updatedAt: Schema.Number,
  binds: Schema.Record(Schema.String, Schema.String),
})

const Result = Schema.Struct({
  ok: Schema.Boolean,
  error: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
  platform: Schema.optional(Schema.String),
  record: Schema.optional(WireRecord),
})

export const KeybindSync = Ipc.define({
  id: "tui-voice.keybinds",
  methods: {
    /** The shared overrides, or the defaults with a status for the dialog. */
    read: {
      output: Schema.Struct({
        status: Schema.String,
        platform: Schema.String,
        record: WireRecord,
      }),
    },
    /** Add or replace one override. Main re-reads first, so no other action is lost. */
    set: {
      input: Schema.Struct({
        action: Schema.String,
        value: Schema.String,
      }),
      output: Result,
    },
    /** Remove one override, returning that action to its registered default. */
    clear: {
      input: Schema.Struct({
        action: Schema.String,
      }),
      output: Result,
    },
  },
})
