/**
 * Read-aloud persistence rules shared by the Desktop and TUI surfaces.
 *
 * Read-aloud used to be stored twice: the Desktop in `plugin.tui-voice.prefs`
 * and the TUI in its own `tui-voice` store. The TUI's schema default was `true`
 * and "Reset to defaults" wrote `true`, so opening the TUI or resetting an
 * unrelated setting could turn speech back on after the owner turned it off.
 *
 * The rules below keep one persisted source of truth: a small `read-aloud.json`
 * beside the plugin's state log, mirrored into each host's store as a cache.
 * A stored value only counts as a user choice when it carries a legal writer
 * origin and a timestamp; legacy values without both migrate to the silent
 * default. No read, render, auto-read or mute-resume path may call a writer.
 */

export type ReadAloudSurface = "desktop" | "tui"

/** Writers that only run because the user changed the setting. */
export const READ_ALOUD_USER_ORIGINS = [
  "pill-row",
  "desktop-tab",
  "tui-row",
  "tui-footer",
  "command",
] as const

/** The legacy migration is the one non-user write allowed, and it is silent. */
export const READ_ALOUD_WRITE_ORIGINS = [...READ_ALOUD_USER_ORIGINS, "migrate-legacy"] as const

export type ReadAloudUserOrigin = (typeof READ_ALOUD_USER_ORIGINS)[number]
export type ReadAloudOrigin = (typeof READ_ALOUD_WRITE_ORIGINS)[number]

export type ReadAloudState = {
  readAloud: boolean
  /** A positive write time, or 0 for a value that predates the marker. */
  updatedAt: number
  origin: ReadAloudOrigin
  surface: ReadAloudSurface
}

export type ReadAloudInput = {
  readAloud?: unknown
  updatedAt?: unknown
  origin?: unknown
  surface?: unknown
}

export type ReadAloudDecision = ReadAloudState & {
  /** Write the winning value into this surface's host store. */
  writeLocal: boolean
  /** Mirror the winning value into the shared file. */
  writeShared: boolean
  reason: "local-newer" | "shared-newer" | "migrate-legacy" | "in-sync"
}

export type ReadAloudWritePlan =
  | {
      ok: true
      state: ReadAloudState
      from: boolean
      to: boolean
      /**
       * `change` moves to a different value. `confirm` re-states the value the
       * shared file already holds at a strictly newer user-action time, so a
       * delayed opposite intent cannot win. A confirm is not a value change.
       */
      reason: "change" | "confirm"
    }
  | { ok: false; reason: "not-a-user-origin" | "unchanged" | "missing-time" }

/** Reading replies aloud is always an explicit choice, on both surfaces. */
export const READ_ALOUD_DEFAULT = false

/** The host store keys stay unchanged: they only hold a cache now. */
export const READ_ALOUD_STORE_KEYS = {
  desktop: "plugin.tui-voice.prefs",
  tui: "tui-voice",
} as const

export const READ_ALOUD_FILE_NAME = "read-aloud.json"

export function isReadAloudUserOrigin(value: unknown): value is ReadAloudUserOrigin {
  return typeof value === "string" && (READ_ALOUD_USER_ORIGINS as readonly string[]).includes(value)
}

export function isReadAloudWriteOrigin(value: unknown): value is ReadAloudOrigin {
  return typeof value === "string" && (READ_ALOUD_WRITE_ORIGINS as readonly string[]).includes(value)
}

export function isReadAloudSurface(value: unknown): value is ReadAloudSurface {
  return value === "desktop" || value === "tui"
}

/** A stored value is a user choice only with a legal writer and a real time. */
export function isChosenReadAloud(state: ReadAloudState): boolean {
  return state.updatedAt > 0 && isReadAloudUserOrigin(state.origin)
}

/**
 * Normalise a host store or file record. Missing and malformed fields fall back
 * to the silent default; they never turn speech on. An unknown origin is kept as
 * `migrate-legacy` so it cannot claim to be a user choice.
 */
export function normalizeReadAloudState(input: ReadAloudInput | null | undefined,
  fallbackSurface: ReadAloudSurface): ReadAloudState {
  const readAloud = typeof input?.readAloud === "boolean" ? input.readAloud : READ_ALOUD_DEFAULT
  const rawTime = typeof input?.updatedAt === "number" ? input.updatedAt : 0
  const updatedAt = Number.isFinite(rawTime) && rawTime > 0 ? Math.trunc(rawTime) : 0
  const origin = isReadAloudWriteOrigin(input?.origin) ? input.origin : "migrate-legacy"
  const surface = isReadAloudSurface(input?.surface) ? input.surface : fallbackSurface
  return {readAloud, updatedAt, origin, surface}
}

/**
 * Reconcile the surface's host store with the shared file.
 *
 * - A valid, newer shared choice wins over a local cache.
 * - A local choice newer than the file is kept and mirrored.
 * - Values without a marker are legacy: the old TUI default was On, so they
 *   migrate to Off instead of re-enabling speech on load.
 * - Nothing is written when both sides already agree.
 */
export function reconcileReadAloud(localInput: ReadAloudInput | null | undefined,
  sharedInput: ReadAloudInput | null | undefined, localSurface: ReadAloudSurface): ReadAloudDecision {
  const local = normalizeReadAloudState(localInput, localSurface)
  const localChosen = isChosenReadAloud(local)
  const shared = sharedInput && typeof sharedInput.readAloud === "boolean"
    ? normalizeReadAloudState(sharedInput, "desktop")
    : undefined
  const sharedChosen = Boolean(shared && isChosenReadAloud(shared))

  // A chosen value always beats a legacy value, even one with a later legacy
  // migration time. Between two chosen values, the latest write wins; on an
  // exact tie the shared file wins so two surfaces cannot ping-pong.
  if (localChosen && (!sharedChosen || local.updatedAt > (shared?.updatedAt ?? 0))) {
    return {
      ...local,
      writeLocal: false,
      writeShared: !shared || shared.readAloud !== local.readAloud ||
        shared.updatedAt !== local.updatedAt || shared.origin !== local.origin,
      reason: "local-newer",
    }
  }

  if (sharedChosen && shared) {
    return {
      ...shared,
      writeLocal: local.readAloud !== shared.readAloud || local.updatedAt !== shared.updatedAt ||
        local.origin !== shared.origin,
      writeShared: false,
      reason: "shared-newer",
    }
  }

  // Neither side has a user choice. This is the legacy default-true case: the
  // safe migration is silent, not the stored default. Keep the file at time 0
  // so a later real choice (which is timestamped) always wins.
  const migrated: ReadAloudState = {
    readAloud: READ_ALOUD_DEFAULT,
    updatedAt: 0,
    origin: "migrate-legacy",
    surface: localSurface,
  }
  return {
    ...migrated,
    writeLocal: local.readAloud !== migrated.readAloud || local.updatedAt !== 0 ||
      local.origin !== "migrate-legacy",
    writeShared: !shared || shared.readAloud !== migrated.readAloud || shared.updatedAt !== 0 ||
      shared.origin !== "migrate-legacy",
    reason: "migrate-legacy",
  }
}

/**
 * True when a file record is a newer marked choice this surface must adopt
 * live. An equal record and an older one are ignored; a legacy record never
 * enables speech.
 */
export function shouldAdoptSharedReadAloud(localInput: ReadAloudInput | null | undefined,
  sharedInput: ReadAloudInput | null | undefined): boolean {
  if (!sharedInput || typeof sharedInput.readAloud !== "boolean") return false
  const shared = normalizeReadAloudState(sharedInput, "desktop")
  if (!isChosenReadAloud(shared)) return false
  const local = normalizeReadAloudState(localInput, "tui")
  if (local.readAloud === shared.readAloud && local.updatedAt === shared.updatedAt &&
    local.origin === shared.origin) return false
  return !isChosenReadAloud(local) || local.updatedAt <= shared.updatedAt
}

/**
 * True when the reply to a write may replace the record this surface has
 * already adopted. A reply carries the record selected under the write lock; a
 * slower reply whose newer choice has already arrived (a live event or another
 * write) must never rewind the store. Equal times are this write's own stamp
 * and are safe to adopt; only a strictly older reply is ignored.
 */
export function shouldAdoptWriteReply(localInput: ReadAloudInput | null | undefined,
  replyInput: ReadAloudInput | null | undefined): boolean {
  if (!replyInput || typeof replyInput.readAloud !== "boolean") return false
  const reply = normalizeReadAloudState(replyInput, "desktop")
  if (!isChosenReadAloud(reply)) return false
  const local = normalizeReadAloudState(localInput, "desktop")
  if (!isChosenReadAloud(local)) return true
  return reply.updatedAt >= local.updatedAt
}

/**
 * The single gate for a changing write. Only an explicit user origin with a
 * real timestamp may change the value; a no-op change is refused so callers do
 * not log or persist noise. The timestamp is the user's action time; the
 * cross-surface order rule lives in `orderReadAloudCommit` and never re-stamps.
 *
 * `currentUpdatedAt` is the action time of the record the destination already
 * holds (`0` for a missing file; the Desktop Ipc calls it `fromUpdatedAt`). When
 * the caller supplies it, the same value at a strictly newer action time is a
 * legal `confirm`: the user re-stated the current choice, and that newer time
 * must be persisted or a delayed opposite intent could later win. At an equal time the
 * same value is still `unchanged`; at an older time the request is passed to the
 * ordering core, which refuses it `stale-intent` with the winning record instead
 * of hiding a newer record behind a value comparison. Callers that omit the
 * field keep the old no-op rule, so the TUI's existing calls are unchanged.
 */
export function planReadAloudWrite(input: {
  surface: ReadAloudSurface
  origin: string
  current: boolean
  next: boolean
  updatedAt: number
  currentUpdatedAt?: number
}): ReadAloudWritePlan {
  if (!isReadAloudUserOrigin(input.origin)) return {ok: false, reason: "not-a-user-origin"}
  if (input.current === input.next) {
    const stored = typeof input.currentUpdatedAt === "number" &&
      Number.isFinite(input.currentUpdatedAt) && input.currentUpdatedAt >= 0
      ? Math.trunc(input.currentUpdatedAt)
      : undefined
    if (stored === undefined) return {ok: false, reason: "unchanged"}
    if (Number.isFinite(input.updatedAt) && Math.trunc(input.updatedAt) === stored) {
      return {ok: false, reason: "unchanged"}
    }
    if (!Number.isFinite(input.updatedAt) || input.updatedAt <= 0) {
      return {ok: false, reason: "missing-time"}
    }
    // Newer confirms the value at the new action time; an older same-value
    // intent is still submitted so the CAS can refuse it `stale-intent` with
    // the winner rather than reporting a misleading no-op.
    return {
      ok: true,
      state: {
        readAloud: input.next,
        updatedAt: Math.trunc(input.updatedAt),
        origin: input.origin,
        surface: input.surface,
      },
      from: input.current,
      to: input.next,
      reason: "confirm",
    }
  }
  if (!Number.isFinite(input.updatedAt) || input.updatedAt <= 0) return {ok: false, reason: "missing-time"}
  return {
    ok: true,
    state: {
      readAloud: input.next,
      updatedAt: Math.trunc(input.updatedAt),
      origin: input.origin,
      surface: input.surface,
    },
    from: input.current,
    to: input.next,
    reason: "change",
  }
}

/** The record written to the plugin log for every accepted change. */
export function readAloudLogRecord(state: ReadAloudState, from: boolean) {
  return {
    where: "read-aloud write",
    surface: state.surface,
    origin: state.origin,
    readAloud: {from, to: state.readAloud},
    updatedAt: state.updatedAt,
  } as const
}
