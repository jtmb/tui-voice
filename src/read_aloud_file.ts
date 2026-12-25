/**
 * The shared read-aloud file. It lives beside the plugin's state log, so the
 * Desktop main process and the TUI resolve the same portable location:
 *
 *   Windows: %LOCALAPPDATA%\tui-voice\state\read-aloud.json
 *   POSIX:   $XDG_STATE_HOME/tui-voice/read-aloud.json, else ~/.local/state/...
 *
 * `TUI_VOICE_LOG_DIR` overrides the directory for both surfaces, matching the
 * existing log override. Writes go to a temp file and a rename so a reader never
 * sees a partial record. Every product update is a compare-and-swap under a
 * short cooperative cross-process lock: read the current record, compare the
 * request's user-action time (`requestedAt`) with the action time on disk, then
 * write that same action time and re-read.
 *
 * The user-action time is the only cross-surface order authority, and it is
 * never moved forward:
 *
 * - an intent older than the record on disk is refused (`stale-intent`), even
 *   when it carries the same value, so a delayed On can never re-enable speech
 *   after a newer Off;
 * - an exact tie is deterministic: the record already on disk wins. A
 *   same-value duplicate is the idempotent result of a retried request; a
 *   different value at the same millisecond is refused (`stale`). This matches
 *   the reconciler, which also follows the shared file on a tie;
 * - a newer intent is accepted and persisted with its own action time, not a
 *   `max(now, onDisk + 1)` stamp. A same value at a strictly newer action time
 *   is a legal re-confirmation of the current setting and persists that newer
 *   time here; the caller gate (`planReadAloudWrite`) decides when a same-value
 *   write is a confirm instead of a no-op. `seq` is only a per-window duplicate
 *   guard and is never consulted for cross-surface order.
 *
 * The lock wait is asynchronous and yields to the event loop, so a contending
 * or abandoned lock cannot freeze the Desktop main process or its renderer. The
 * synchronous form is kept for the TUI's current call sites and never waits: a
 * held lock returns `busy` instead of stalling that thread. Each lock carries a
 * writer token; the commit re-reads the lock immediately before the atomic
 * rename and aborts `busy` if another writer reclaimed it. The residual window
 * is the few instructions between that check and the rename: only a
 * non-cooperating writer that ignores the lock can replace it there, and the
 * post-write re-read still reports a lost update instead of hiding it.
 *
 * The record has exactly four fields; caches or decisions are never persisted.
 */
import { createHash } from "node:crypto"
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { hostEnv, hostPid, hostPlatformName } from "./runtime_safe.ts"
import {
  READ_ALOUD_FILE_NAME,
  isChosenReadAloud,
  isReadAloudSurface,
  isReadAloudUserOrigin,
  isReadAloudWriteOrigin,
  type ReadAloudOrigin,
  type ReadAloudState,
  type ReadAloudSurface,
} from "./read_aloud_prefs.ts"

/** The only fields a persisted record may carry, in write order. */
export const READ_ALOUD_RECORD_FIELDS = ["readAloud", "updatedAt", "origin", "surface"] as const

export function readAloudStateDir(
  env: Readonly<Record<string, string | undefined>> = hostEnv(),
  platform: NodeJS.Platform = hostPlatformName(),
  home = homedir(),
): string {
  const override = env.TUI_VOICE_LOG_DIR?.trim()
  if (override) return override
  if (platform === "win32") {
    return join(env.LOCALAPPDATA?.trim() || join(home, "AppData", "Local"), "tui-voice", "state")
  }
  return join(env.XDG_STATE_HOME?.trim() || join(home, ".local", "state"), "tui-voice")
}

export function readAloudFilePath(
  env: Readonly<Record<string, string | undefined>> = hostEnv(),
  platform: NodeJS.Platform = hostPlatformName(),
  home = homedir(),
): string {
  return join(readAloudStateDir(env, platform, home), READ_ALOUD_FILE_NAME)
}

/** The bounded cross-surface poll; tests shorten it, production runs at 1 s. */
export function readAloudPollMs(env: Readonly<Record<string, string | undefined>> = hostEnv()): number {
  const raw = Number(env.TUI_VOICE_READ_ALOUD_POLL_MS)
  if (Number.isFinite(raw) && raw >= 10) return Math.min(Math.trunc(raw), 60_000)
  return 1000
}

/**
 * Validate one persisted record. Missing, extra or malformed fields are
 * rejected instead of normalised: a partly valid record is not a user choice.
 * The legacy migration is the only time-0 record and it is always Off.
 */
export function parseReadAloudRecord(value: unknown): ReadAloudState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== READ_ALOUD_RECORD_FIELDS.length) return null
  if (!keys.every(key => (READ_ALOUD_RECORD_FIELDS as readonly string[]).includes(key))) return null
  if (typeof record.readAloud !== "boolean") return null
  if (typeof record.updatedAt !== "number" || !Number.isFinite(record.updatedAt)) return null
  if (!Number.isInteger(record.updatedAt) || record.updatedAt < 0) return null
  if (!isReadAloudWriteOrigin(record.origin)) return null
  if (!isReadAloudSurface(record.surface)) return null
  if (record.origin === "migrate-legacy") {
    if (record.readAloud !== false || record.updatedAt !== 0) return null
  } else if (record.updatedAt <= 0) {
    return null
  }
  return {
    readAloud: record.readAloud,
    updatedAt: record.updatedAt,
    origin: record.origin,
    surface: record.surface,
  }
}

/** The exact four-field object written to the shared file. */
export function encodeReadAloudRecord(state: ReadAloudState): ReadAloudState {
  const record = parseReadAloudRecord({
    readAloud: state.readAloud,
    updatedAt: state.updatedAt,
    origin: state.origin,
    surface: state.surface,
  })
  if (!record) throw new Error("invalid read-aloud record")
  return record
}

/** Read the shared choice, or null when it is missing or malformed. */
export function readSharedReadAloud(file = readAloudFilePath()): ReadAloudState | null {
  try {
    return parseReadAloudRecord(JSON.parse(readFileSync(file, "utf8")))
  } catch {
    return null
  }
}

/**
 * A cheap change marker for pollers: mtime, size and a short content hash, so a
 * same-size rewrite inside the filesystem's timestamp granularity is detected.
 * Null when the file is missing.
 */
export function readAloudFileVersion(file = readAloudFilePath()): string | null {
  try {
    const info = statSync(file)
    const digest = createHash("sha1").update(readFileSync(file)).digest("hex").slice(0, 16)
    return `${info.mtimeMs}:${info.size}:${digest}`
  } catch {
    return null
  }
}

/** Atomically replace the shared choice. Throws only on a real filesystem error. */
export function writeSharedReadAloud(state: ReadAloudState, file = readAloudFilePath()): void {
  const record = encodeReadAloudRecord(state)
  mkdirSync(dirname(file), {recursive: true})
  const temporary = `${file}.${hostPid()}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify(record) + "\n", {encoding: "utf8", mode: 0o600})
    renameSync(temporary, file)
  } catch (error) {
    try { rmSync(temporary, {force: true}) } catch {}
    throw error
  }
}

export type ReadAloudCommitRequest = {
  readAloud: boolean
  /** The user-action time of this choice; ignored for the migration. */
  requestedAt: number
  origin: ReadAloudOrigin
  surface: ReadAloudSurface
}

export type ReadAloudCommit =
  | { ok: true; applied: boolean; state: ReadAloudState }
  | {
      ok: false
      /** `stale-intent`: an older action lost. `stale`: an exact tie it lost. */
      error: "invalid" | "stale" | "stale-intent" | "busy" | "io"
      state?: ReadAloudState
      detail?: string
    }

const LOCK_SUFFIX = ".lock"
const LOCK_TIMEOUT_MS = 750
const LOCK_RETRY_MS = 5
const LOCK_STALE_MS = 5_000

/**
 * One non-blocking lock attempt. `held` means another live writer owns it; a
 * lock older than `LOCK_STALE_MS` is reclaimed once, in case its owner died.
 * The acquired lock carries this writer's token so a commit can prove it still
 * owns the lock before writing.
 */
type LockAttempt =
  | {kind: "acquired"; lock: string; token: string}
  | {kind: "held"}

function newLockToken(): string {
  return `${hostPid()}:${Date.now().toString(36)}:${Math.random().toString(16).slice(2)}`
}

function readLockToken(lock: string): string | null {
  try { return readFileSync(lock, "utf8") } catch { return null }
}

/**
 * True while the lock file still contains this writer's token. The commit calls
 * it immediately before the atomic write; a reclaimed lock aborts `busy`.
 */
export function readAloudLockOwnedBy(lock: string, token: string): boolean {
  return token.length > 0 && readLockToken(lock) === token
}

function tryAcquireLock(file: string, reclaim = true): LockAttempt {
  const lock = `${file}${LOCK_SUFFIX}`
  mkdirSync(dirname(file), {recursive: true})
  const token = newLockToken()
  try {
    const handle = openSync(lock, "wx", 0o600)
    try {
      writeSync(handle, token)
      closeSync(handle)
    } catch (error) {
      try { closeSync(handle) } catch {}
      try { rmSync(lock, {force: true}) } catch {}
      throw error
    }
    return {kind: "acquired", lock, token}
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error
  }
  try {
    if (reclaim && Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) {
      rmSync(lock, {force: true})
      return tryAcquireLock(file, false)
    }
  } catch {
    // The lock disappeared between the open and the stat; keep waiting.
  }
  return {kind: "held"}
}

/** The result of waiting for the cooperative lock, classified by structure. */
type LockAcquisition =
  | {kind: "acquired"; lock: string; token: string}
  | {kind: "busy"; detail: string}
  | {kind: "io"; detail: string}

async function acquireLockAsync(file: string): Promise<LockAcquisition> {
  const deadline = Date.now() + LOCK_TIMEOUT_MS
  for (;;) {
    let attempt: LockAttempt
    try {
      attempt = tryAcquireLock(file)
    } catch (error) {
      // Windows can deny exclusive creation while another process's
      // deletion is pending. Never reclaim on EPERM or hide lasting denial.
      const cause = error as NodeJS.ErrnoException
      if (process.platform === "win32" && cause?.code === "EPERM" &&
          cause.syscall === "open" && cause.path === file + LOCK_SUFFIX && Date.now() < deadline) {
        await new Promise<void>(resolve => setTimeout(resolve, LOCK_RETRY_MS))
        continue
      }
      // A real filesystem error is not contention.
      return {kind: "io", detail: String((error as Error)?.message ?? error)}
    }
    if (attempt.kind === "acquired") return attempt
    if (Date.now() >= deadline) {
      return {kind: "busy", detail: "read-aloud lock held by another writer"}
    }
    // A real async pause: the Desktop main and its renderer keep running.
    await new Promise<void>(resolve => setTimeout(resolve, LOCK_RETRY_MS))
  }
}

/** Release a lock only while it still contains this writer's token. */
export function releaseReadAloudLock(lock: string, token: string): boolean {
  try {
    if (!readAloudLockOwnedBy(lock, token)) return false
    rmSync(lock, {force: true})
    return true
  } catch {
    return false
  }
}

function releaseLock(acquired: {lock: string; token: string}) {
  releaseReadAloudLock(acquired.lock, acquired.token)
}

/** Reuse the non-waiting file lock for a sibling store's compare-and-rename. */
export function withStateFileLock<T>(file: string, commit: (owned: () => boolean) => T): T | undefined {
  const acquired = tryAcquireLock(file)
  if (acquired.kind === "held") return undefined
  try {
    return commit(() => readAloudLockOwnedBy(acquired.lock, acquired.token))
  } finally {
    releaseLock(acquired)
  }
}

/** Validate a request once, before any lock or filesystem work. */
function validateCommitRequest(request: ReadAloudCommitRequest): ReadAloudCommit | null {
  if (!isReadAloudSurface(request.surface)) return {ok: false, error: "invalid"}
  if (request.origin === "migrate-legacy") {
    if (request.readAloud !== false || request.requestedAt !== 0) return {ok: false, error: "invalid"}
    return null
  }
  if (!isReadAloudUserOrigin(request.origin) ||
    !Number.isFinite(request.requestedAt) || request.requestedAt <= 0) {
    return {ok: false, error: "invalid"}
  }
  return null
}

/**
 * The cross-surface order rule, applied to the record read under the lock.
 * Pure so the tie and stale rules are testable without files.
 */
export type ReadAloudOrderDecision =
  | { kind: "refuse"; error: "stale" | "stale-intent"; state: ReadAloudState }
  | { kind: "skip"; state: ReadAloudState }
  | { kind: "write"; state: ReadAloudState }

export function orderReadAloudCommit(disk: ReadAloudState | null,
  request: ReadAloudCommitRequest): ReadAloudOrderDecision {
  const requestedAt = Math.trunc(request.requestedAt)
  if (disk && isChosenReadAloud(disk)) {
    // The persisted time is the user's action time. An older intent loses even
    // when its value matches, so a delayed On cannot beat a newer Off.
    if (disk.updatedAt > requestedAt) {
      return {kind: "refuse", error: "stale-intent", state: disk}
    }
    if (disk.updatedAt === requestedAt) {
      // Deterministic tie-break: the record already on disk wins.
      if (disk.readAloud === request.readAloud) return {kind: "skip", state: disk}
      return {kind: "refuse", error: "stale", state: disk}
    }
  }
  return {
    kind: "write",
    state: {
      readAloud: request.readAloud,
      updatedAt: requestedAt,
      origin: request.origin,
      surface: request.surface,
    },
  }
}

const LOCK_RECLAIMED = "read-aloud lock was reclaimed by another writer"

/**
 * Apply one request. The caller holds the lock and passes the token it acquired;
 * ownership is re-checked immediately before the atomic write so a reclaimed
 * lock aborts `busy` instead of overwriting the new owner's record.
 */
export function commitReadAloudUnderLock(
  request: ReadAloudCommitRequest,
  file: string,
  token: string,
): ReadAloudCommit {
  const lock = `${file}${LOCK_SUFFIX}`
  const owned = () => readAloudLockOwnedBy(lock, token)
  try {
    const disk = readSharedReadAloud(file)

    if (request.origin === "migrate-legacy") {
      // A real choice always wins over the silent migration.
      if (disk && isChosenReadAloud(disk)) return {ok: false, error: "stale", state: disk}
      if (disk && disk.origin === "migrate-legacy" && disk.readAloud === false && disk.updatedAt === 0) {
        return {ok: true, applied: false, state: disk}
      }
      const state: ReadAloudState = {
        readAloud: false, updatedAt: 0, origin: "migrate-legacy", surface: request.surface,
      }
      if (!owned()) return {ok: false, error: "busy", detail: LOCK_RECLAIMED}
      writeSharedReadAloud(state, file)
      const after = readSharedReadAloud(file)
      if (!after) return {ok: false, error: "io"}
      return {ok: true, applied: true, state: after}
    }

    const decision = orderReadAloudCommit(disk, request)
    if (decision.kind === "refuse") {
      return {ok: false, error: decision.error, state: decision.state}
    }
    if (decision.kind === "skip") return {ok: true, applied: false, state: decision.state}

    const state = decision.state
    if (!owned()) return {ok: false, error: "busy", detail: LOCK_RECLAIMED}
    writeSharedReadAloud(state, file)
    const after = readSharedReadAloud(file)
    if (!after) return {ok: false, error: "io"}
    if (after.readAloud !== state.readAloud || after.updatedAt !== state.updatedAt ||
      after.origin !== state.origin) {
      if (after.updatedAt > state.updatedAt) return {ok: false, error: "stale", state: after}
      return {ok: false, error: "io", state: after}
    }
    return {ok: true, applied: true, state: after}
  } catch (error) {
    return {ok: false, error: "io", detail: String((error as Error)?.message ?? error)}
  }
}

/**
 * One ordered terminal write. The silent legacy migration may rewrite only an
 * absent or unmarked record; every user write is gated by `planReadAloudWrite`
 * at the caller and ordered here by its user-action time against the record
 * currently on disk.
 *
 * Async so waiting for a contended lock yields instead of blocking; the Desktop
 * main and renderer use this form.
 */
export async function commitSharedReadAloudAsync(
  request: ReadAloudCommitRequest,
  file = readAloudFilePath(),
): Promise<ReadAloudCommit> {
  const invalid = validateCommitRequest(request)
  if (invalid) return invalid

  const acquired = await acquireLockAsync(file)
  if (acquired.kind !== "acquired") {
    return {ok: false, error: acquired.kind, detail: acquired.detail}
  }
  try {
    return commitReadAloudUnderLock(request, file, acquired.token)
  } finally {
    releaseLock(acquired)
  }
}

/**
 * Synchronous compatibility form for the TUI's current call sites (W3d-tui
 * moves them to the async form). It never waits for the lock: a held lock
 * returns `busy`, so this thread cannot freeze. Ordering is identical.
 */
export function commitSharedReadAloud(
  request: ReadAloudCommitRequest,
  file = readAloudFilePath(),
): ReadAloudCommit {
  const invalid = validateCommitRequest(request)
  if (invalid) return invalid

  let acquired: LockAttempt
  try {
    acquired = tryAcquireLock(file)
  } catch (error) {
    return {ok: false, error: "io", detail: String((error as Error)?.message ?? error)}
  }
  if (acquired.kind === "held") {
    return {ok: false, error: "busy", detail: "read-aloud lock held by another writer"}
  }
  try {
    return commitReadAloudUnderLock(request, file, acquired.token)
  } finally {
    releaseLock(acquired)
  }
}
