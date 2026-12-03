/**
 * The shared voice keybind record: schema, validation and the pure defaults.
 *
 * Kept apart from `keybind_store.ts` (which reads and writes the file) so the
 * Desktop renderer can import the record rules without pulling `node:fs` into
 * the window bundle. Main, the TUI and the tests all use this module.
 *
 * The record holds only explicit user overrides; an action missing from
 * `binds` keeps the surface's current registered default. It carries no
 * secrets: only a version, a timestamp and chord strings.
 */
import {
  VOICE_ACTION_IDS,
  isVoiceActionId,
  parseBind,
  platformOf,
  type Platform,
  type VoiceActionId,
  type VoiceBindOverrides,
} from "./keybinds.ts"

export const KEYBINDS_FILE_NAME = "keybinds.json"
export const KEYBINDS_SCHEMA_VERSION = 1

export type StoredVoiceKeybinds = {
  readonly version: typeof KEYBINDS_SCHEMA_VERSION
  readonly updatedAt: number
  readonly binds: VoiceBindOverrides
}

export type KeybindStoreStatus = "ok" | "missing" | "malformed" | "incompatible" | "io"

export type KeybindStoreRead = {
  readonly record: StoredVoiceKeybinds
  readonly status: KeybindStoreStatus
}

export type KeybindRecordParse =
  | { readonly ok: true; readonly record: StoredVoiceKeybinds }
  | { readonly ok: false; readonly status: "malformed" | "incompatible"; readonly reason: string }

/** No overrides: every surface keeps its registered default. */
export function defaultStoredKeybinds(): StoredVoiceKeybinds {
  return {version: KEYBINDS_SCHEMA_VERSION, updatedAt: 0, binds: {}}
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function malformed(reason: string): KeybindRecordParse {
  return {ok: false, status: "malformed", reason}
}

/**
 * Strict record validation. Unknown top-level fields are ignored (and dropped
 * on the next write), but an unknown action or an invalid chord invalidates
 * the record: the caller falls back to the surface defaults.
 */
export function parseStoredKeybinds(input: unknown,
  platform: Platform | NodeJS.Platform | string = platformOf()): KeybindRecordParse {
  if (!isPlainObject(input)) return malformed("record is not an object")
  if (!Object.prototype.hasOwnProperty.call(input, "version")) {
    return malformed("record has no schema version")
  }
  if (input.version !== KEYBINDS_SCHEMA_VERSION) {
    return {ok: false, status: "incompatible", reason: `unsupported schema version ${String(input.version)}`}
  }
  if (typeof input.updatedAt !== "number" || !Number.isFinite(input.updatedAt) || input.updatedAt < 0) {
    return malformed("updatedAt is not a non-negative number")
  }
  if (!isPlainObject(input.binds)) return malformed("binds is not an object")

  const binds: VoiceBindOverrides = {}
  for (const [key, value] of Object.entries(input.binds)) {
    if (!isVoiceActionId(key)) return malformed(`unknown voice action "${key}"`)
    if (typeof value !== "string") return malformed(`voice action "${key}" is not a string`)
    const parsed = parseBind(value, platformOf(platform))
    if (!parsed.ok) return malformed(`voice action "${key}": ${parsed.message}`)
    binds[key] = parsed.canonical
  }

  return {
    ok: true,
    record: {
      version: KEYBINDS_SCHEMA_VERSION,
      updatedAt: Math.trunc(input.updatedAt),
      binds,
    },
  }
}

/** The wire form main sends: the same fields, with a plain string map. */
export type WireKeybindRecord = {
  readonly version: number
  readonly updatedAt: number
  readonly binds: Readonly<Record<string, string>>
}

export function toWireKeybinds(record: StoredVoiceKeybinds): WireKeybindRecord {
  const binds: Record<string, string> = {}
  for (const action of VOICE_ACTION_IDS) {
    const value = record.binds[action as VoiceActionId]
    if (value !== undefined) binds[action] = value
  }
  return {version: record.version, updatedAt: record.updatedAt, binds}
}
