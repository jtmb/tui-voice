/**
 * Read and write the shared voice keybinds file, beside the read-aloud file so
 * the Desktop main process and the TUI resolve one portable location:
 *
 *   Windows: %LOCALAPPDATA%\tui-voice\state\keybinds.json
 *   POSIX:   $XDG_STATE_HOME/tui-voice/keybinds.json, else ~/.local/state/...
 *
 * `TUI_VOICE_LOG_DIR` overrides the directory for both surfaces, matching the
 * read-aloud file. The record's shape, defaults and validation live in
 * `keybind_record.ts`, which has no Node imports; this module is main/TUI only.
 *
 * Writes go through a temp file and a rename. A malformed or unsupported
 * record reads as the defaults instead of breaking the settings dialog.
 */
import { createHash } from "node:crypto"
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { TextDecoder } from "node:util"
import { readAloudStateDir, withStateFileLock } from "./read_aloud_file.ts"
import {
  VOICE_ACTION_IDS,
  isVoiceActionId,
  parseBind,
  platformOf,
  type Platform,
  type VoiceActionId,
  type VoiceBindOverrides,
} from "./keybinds.ts"
import {
  KEYBINDS_FILE_NAME,
  KEYBINDS_SCHEMA_VERSION,
  defaultStoredKeybinds,
  parseStoredKeybinds,
  type KeybindStoreRead,
  type KeybindStoreStatus,
  type StoredVoiceKeybinds,
} from "./keybind_record.ts"
import { hostEnv, hostPid, hostPlatformName } from "./runtime_safe.ts"

// The record API is part of this module's public surface for callers that only
// need the shape or the validation rules.
export * from "./keybind_record.ts"

/** The same state directory as read-aloud.json. */
export function keybindStateDir(
  env: Readonly<Record<string, string | undefined>> = hostEnv(),
  platform: NodeJS.Platform = hostPlatformName(),
  home = homedir(),
): string {
  return readAloudStateDir(env, platform, home)
}

export function keybindFilePath(
  env: Readonly<Record<string, string | undefined>> = hostEnv(),
  platform: NodeJS.Platform = hostPlatformName(),
  home = homedir(),
): string {
  return join(keybindStateDir(env, platform, home), KEYBINDS_FILE_NAME)
}

/** Read the shared overrides, or the defaults with a status for logging. */
export function readKeybindStore(file = keybindFilePath(),
  platform: Platform | NodeJS.Platform | string = platformOf()): KeybindStoreRead {
  return decodeKeybinds(readKeybindBytes(file), platform)
}

type KeybindBytes =
  | {status: "ok"; raw: Uint8Array; hash: string}
  | {status: "missing"; hash: null}
  | {status: "io"; error: string}

function errorDetail(error: unknown): string {
  return String((error as Error)?.message ?? error)
}

function readKeybindBytes(file: string): KeybindBytes {
  try {
    const raw = readFileSync(file)
    return {status: "ok", raw, hash: createHash("sha256").update(raw).digest("hex")}
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      // A dangling link is not an absent file: do not overwrite it.
      try { lstatSync(file) } catch (statError) {
        if ((statError as NodeJS.ErrnoException)?.code === "ENOENT") return {status: "missing", hash: null}
        return {status: "io", error: errorDetail(statError)}
      }
    }
    return {status: "io", error: errorDetail(error)}
  }
}

function decodeKeybinds(bytes: KeybindBytes, platform: string): KeybindStoreRead {
  if (bytes.status !== "ok") return {record: defaultStoredKeybinds(), status: bytes.status}
  let value: unknown
  try {
    value = JSON.parse(new TextDecoder("utf-8", {fatal: true, ignoreBOM: true}).decode(bytes.raw))
  } catch {
    return {record: defaultStoredKeybinds(), status: "malformed"}
  }

  const parsed = parseStoredKeybinds(value, platform)
  return parsed.ok
    ? {record: parsed.record, status: "ok"}
    : {record: defaultStoredKeybinds(), status: parsed.status}
}

function orderedBinds(binds: VoiceBindOverrides): VoiceBindOverrides {
  const ordered: VoiceBindOverrides = {}
  for (const action of VOICE_ACTION_IDS) {
    const value = binds[action]
    if (value !== undefined) ordered[action] = value
  }
  return ordered
}

/** Unconditional replacement for fixtures. Product callers use updateKeybindStore. */
export function writeKeybindStore(record: StoredVoiceKeybinds, file = keybindFilePath(),
  platform: Platform | NodeJS.Platform | string = platformOf()): void {
  replaceKeybindStore(record, file, platform, () => true)
}

function replaceKeybindStore(record: StoredVoiceKeybinds, file: string, platform: string,
  canReplace: () => boolean): boolean {
  const parsed = parseStoredKeybinds(record, platform)
  if (!parsed.ok) throw new Error(`invalid voice keybind record: ${parsed.reason}`)

  const payload = {
    version: parsed.record.version,
    updatedAt: parsed.record.updatedAt,
    binds: orderedBinds(parsed.record.binds),
  }

  mkdirSync(dirname(file), {recursive: true})
  const temporary = `${file}.${hostPid()}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  let cleanup = true
  try {
    try {
      writeFileSync(temporary, JSON.stringify(payload) + "\n", {encoding: "utf8", mode: 0o600, flag: "wx"})
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "EEXIST") cleanup = false
      throw error
    }
    if (!canReplace()) return false
    renameSync(temporary, file)
    cleanup = false
    return true
  } finally {
    if (cleanup) {
      try { rmSync(temporary, {force: true}) } catch {}
    }
  }
}

export type KeybindStoreUpdate =
  | {ok: true; status: "ok"; record: StoredVoiceKeybinds}
  | {ok: false; status: Exclude<KeybindStoreStatus, "ok" | "missing"> | "conflict" | "invalid"; error: string}

/** Rebase one action once if the raw bytes changed; refuse unsafe reads. */
export function updateKeybindStore(change: (record: StoredVoiceKeybinds) => StoredVoiceKeybinds,
  file = keybindFilePath(), platform: Platform | NodeJS.Platform | string = platformOf()): KeybindStoreUpdate {
  for (let attempt = 0; attempt < 2; attempt++) {
    const bytes = readKeybindBytes(file)
    if (bytes.status === "io") {
      return {ok: false, status: "io", error: `Could not read saved shortcuts: ${bytes.error}`}
    }
    const base = decodeKeybinds(bytes, platform)
    if (base.status !== "ok" && base.status !== "missing") {
      return {ok: false, status: base.status, error: `Saved shortcuts are ${base.status}; the file was not changed.`}
    }
    let next: StoredVoiceKeybinds
    try {
      next = change(base.record)
    } catch (error) {
      return {ok: false, status: "invalid", error: errorDetail(error)}
    }
    try {
      // The lock closes the check-to-rename gap for cooperating Desktop/TUI writers.
      const replaced = withStateFileLock(file, owned => replaceKeybindStore(next, file, platform, () => {
        const latest = readKeybindBytes(file)
        if (latest.status === "io") throw new Error(`Could not re-read saved shortcuts: ${latest.error}`)
        return latest.hash === bytes.hash && owned()
      }))
      if (replaced) return {ok: true, status: "ok", record: next}
    } catch (error) {
      return {ok: false, status: "io", error: errorDetail(error)}
    }
  }
  return {ok: false, status: "conflict", error: "Another writer changed or is saving the shortcuts. Try again."}
}

/** Add or replace one override without mutating the record the caller owns. */
export function setStoredBind(record: StoredVoiceKeybinds, action: VoiceActionId, value: unknown,
  updatedAt: number, platform: Platform | NodeJS.Platform | string = platformOf()): StoredVoiceKeybinds {
  if (!isVoiceActionId(action)) throw new Error(`unknown voice action: ${String(action)}`)
  const parsed = parseBind(value, platformOf(platform))
  if (!parsed.ok) throw new Error(`invalid voice keybind: ${parsed.message}`)
  return {
    version: KEYBINDS_SCHEMA_VERSION,
    updatedAt: Math.trunc(Math.max(0, Number.isFinite(updatedAt) ? updatedAt : 0)),
    binds: {...record.binds, [action]: parsed.canonical},
  }
}

/** Remove one override, returning the action to its registered default. */
export function clearStoredBind(record: StoredVoiceKeybinds, action: VoiceActionId,
  updatedAt: number): StoredVoiceKeybinds {
  if (!isVoiceActionId(action)) throw new Error(`unknown voice action: ${String(action)}`)
  const binds = {...record.binds}
  delete binds[action]
  return {
    version: record.version,
    updatedAt: Math.trunc(Math.max(0, Number.isFinite(updatedAt) ? updatedAt : 0)),
    binds,
  }
}
