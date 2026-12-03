/**
 * The TUI's read-aloud startup and enable/disable decisions.
 *
 * Both are kept here, apart from the JSX, so the two rules W3d fixed are
 * testable without a host:
 *
 * - startup captures the shared record and the file version *before* the first
 *   `await`, then re-reads at the commit. A concurrent Desktop choice that lands
 *   during the host-store update is the newer user action and wins; the older
 *   snapshot is never written over it.
 * - turning read-aloud Off always stops the ordinary playback, even while Live
 *   Conversation is busy. Live speech has its own path and is unaffected.
 * - an On that arrives while Live is busy defers only the resume. Live reports
 *   its idle transition through `LiveModeHooks.onIdle`, and the interrupted
 *   ordinary reply is resumed once, in the same chat/model context. Off, a
 *   chat/model change, a new Live run or dispose cancels it.
 */
import {
  commitSharedReadAloudAsync,
  readAloudFilePath,
  readAloudFileVersion,
  readSharedReadAloud,
  type ReadAloudCommit,
} from "./read_aloud_file.ts"
import {
  isChosenReadAloud,
  shouldAdoptSharedReadAloud,
  shouldAdoptWriteReply,
  type ReadAloudDecision,
  type ReadAloudInput,
  type ReadAloudState,
} from "./read_aloud_prefs.ts"

export type ReadAloudStartupSnapshot = {
  shared: ReadAloudState | null
  version: string | null
}

/**
 * Capture the startup inputs together, before any await. The poll baseline is
 * this version, so a Desktop write during startup is still seen by the first
 * poll even when the startup commit itself completed normally.
 */
export function readReadAloudStartupSnapshot(
  file = readAloudFilePath(),
): ReadAloudStartupSnapshot {
  return {shared: readSharedReadAloud(file), version: readAloudFileVersion(file)}
}

export type ReadAloudStartupOutcome =
  | {kind: "none"}
  | {kind: "adopt"; state: ReadAloudState; snapshotStale: boolean}
  | {kind: "commit"; commit: ReadAloudCommit; snapshotStale: boolean}

/**
 * Complete the startup mirror after the host store has been updated. The shared
 * file is re-read here and once more under the commit lock, so the record that
 * wins is the newest user action, not the snapshot this TUI loaded from. A
 * concurrent Desktop choice is returned for adoption and never overwritten.
 */
export async function commitStartupReadAloud(
  snapshot: ReadAloudStartupSnapshot,
  decision: ReadAloudDecision,
  file = readAloudFilePath(),
): Promise<ReadAloudStartupOutcome> {
  const local: ReadAloudState = {
    readAloud: decision.readAloud,
    updatedAt: decision.updatedAt,
    origin: decision.origin,
    surface: "tui",
  }
  const current = readSharedReadAloud(file)
  const snapshotStale = readAloudFileVersion(file) !== snapshot.version
  if (current && isChosenReadAloud(current) && shouldAdoptSharedReadAloud(local, current)) {
    return {kind: "adopt", state: current, snapshotStale}
  }
  if (!decision.writeShared) return {kind: "none"}
  const request = decision.reason === "migrate-legacy"
    ? {readAloud: false, requestedAt: 0, origin: "migrate-legacy" as const, surface: "tui" as const}
    : {
        readAloud: local.readAloud,
        requestedAt: local.updatedAt,
        origin: local.origin,
        surface: "tui" as const,
      }
  // The async form retries a transient lock for up to 750 ms instead of
  // reporting `busy` to the TUI thread.
  return {kind: "commit", commit: await commitSharedReadAloudAsync(request, file), snapshotStale}
}

export type ReadAloudToggleAction = "observe" | "none" | "stop" | "resume" | "defer-resume"

/**
 * What the read-aloud enable effect does for one observed value.
 *
 * `stop` is decided before the Live check on purpose: Off stops ordinary
 * read-aloud playback even while Live is busy. Live's speech is separate, so
 * its `liveSpeech` child is never touched here. Only the resume waits for Live
 * to finish, because its own speech owns the microphone turn.
 */
export function readAloudToggleAction(input: {
  enabled: boolean
  previous: boolean | null
  liveBusy: boolean
}): ReadAloudToggleAction {
  if (input.previous === null) return "observe"
  if (input.enabled === input.previous) return "none"
  if (!input.enabled) return "stop"
  if (input.liveBusy) return "defer-resume"
  return "resume"
}

export type ReadAloudToggleEffect<T> = {
  enabled: boolean
  previous: boolean | null
  liveBusy: boolean
  interrupted: T | null
  cancel(): void
  interrupt(): void
  defer(reply: T): void
  resume(reply: T | null): void
}

/**
 * Apply one observed toggle to the ordinary speech path. This is the effect's
 * whole decision, with the host calls injected: Off cancels a waiting resume
 * and stops playback even while Live is busy; On while busy only defers; On
 * while idle resumes. Live's own speech is never part of it.
 */
export function applyReadAloudToggle<T>(input: ReadAloudToggleEffect<T>): ReadAloudToggleAction {
  const action = readAloudToggleAction(input)
  if (action === "observe" || action === "none") return action
  if (action === "stop") {
    input.cancel()
    input.interrupt()
    return action
  }
  if (action === "defer-resume") {
    if (input.interrupted) input.defer(input.interrupted)
    return action
  }
  input.cancel()
  input.resume(input.interrupted)
  return action
}

export type DeferredReadAloudReply = {
  text: string
  voice: string
  startChunk: number
  sessionID?: string
}

type DeferredResumeEntry<T> = {reply: T; context: string}

/**
 * The one-shot resume of the ordinary reply that Live interrupted.
 *
 * A deferral is armed only while Live is busy and only when an interrupted
 * ordinary reply exists. Live's `onIdle` hook calls `settle` when the run ends,
 * fails or stops; a settled entry never fires again. Off, a chat/model change,
 * a new Live run and dispose cancel it. Live's own speech is never touched:
 * this tracker holds only the interrupted ordinary reply.
 */
export class DeferredReadAloudResume<T extends object = DeferredReadAloudReply> {
  private entry: DeferredResumeEntry<T> | null = null

  get pending() { return this.entry !== null }

  /** Remember the interrupted ordinary reply for one Live-idle resume. */
  defer(reply: T | null | undefined, context: string): boolean {
    if (!reply) {
      this.entry = null
      return false
    }
    this.entry = {reply, context}
    return true
  }

  /** Drop the pending reply once the chat or model context no longer matches. */
  retain(context: string) {
    if (this.entry && this.entry.context !== context) this.entry = null
  }

  /** A new Live run owns the microphone turn; no older resume may fire into it. */
  liveStarted() { this.entry = null }

  cancel() { this.entry = null }

  /**
   * Consume the pending resume when Live goes idle. The entry is consumed on the
   * first idle reason, so a run that both fails and stops can never fire twice.
   * A disabled setting or a changed context consumes it without speaking.
   */
  settle(input: {enabled: boolean; context: string}): T | null {
    const entry = this.entry
    if (!entry) return null
    this.entry = null
    if (!input.enabled || entry.context !== input.context) return null
    return entry.reply
  }
}

/**
 * The identity a deferred resume must still match: chat, selected model and
 * variant. Any of them changing retires the interrupted reply instead of
 * speaking it into a new context.
 */
export function readAloudSpeechContext(
  route: {type?: string; sessionID?: string} | null | undefined,
  model?: {providerID?: string; modelID?: string; variant?: string} | null,
): string {
  if (route?.type !== "session" || !route.sessionID) return "route:none"
  return [
    "session:" + route.sessionID,
    (model?.providerID ?? "") + "/" + (model?.modelID ?? ""),
    model?.variant ?? "",
  ].join("|")
}

export type ReadAloudAdoptionDecision = "adopt" | "stale-token" | "newer-local"

/**
 * Whether a shared read may still be stored after it waited in the write queue.
 * `token` is the surface sequence captured when the read started; a later user
 * toggle increments `currentToken` and wins. Otherwise the same reply rule the
 * Desktop uses decides, so a slower poll can never rewind a newer choice.
 */
export function readAloudAdoptionDecision(input: {
  token: number
  currentToken: number
  local: ReadAloudInput | null | undefined
  shared: ReadAloudState
}): ReadAloudAdoptionDecision {
  if (input.token !== input.currentToken) return "stale-token"
  if (!shouldAdoptWriteReply(input.local, input.shared)) return "newer-local"
  return "adopt"
}

export type ReadAloudStartupFollowUp =
  | {kind: "adopt"; state: ReadAloudState}
  | {kind: "failure"; error: string; detail?: string}
  | {kind: "none"}

/**
 * What startup does after the commit. A lost comparison adopts the record that
 * won, because it is the newer user action; a stale exact tie is already
 * resolved by the shared file; a real failure is logged. Nothing is written
 * back with the older snapshot.
 */
export function readAloudStartupFollowUp(outcome: ReadAloudStartupOutcome): ReadAloudStartupFollowUp {
  if (outcome.kind === "adopt") return {kind: "adopt", state: outcome.state}
  if (outcome.kind !== "commit" || outcome.commit.ok) return {kind: "none"}
  const commit = outcome.commit
  if (commit.state && isChosenReadAloud(commit.state)) {
    return {kind: "adopt", state: commit.state}
  }
  if (commit.error === "stale") return {kind: "none"}
  return {kind: "failure", error: commit.error, detail: commit.detail}
}

/**
 * One poll step. `null` means the file version has not changed. The caller
 * advances its baseline after deciding on the record, so an adoption that was
 * superseded by a user write is re-read on the next tick instead of being
 * skipped forever.
 */
export function pollReadAloudChange(
  baseline: string | null,
  file = readAloudFilePath(),
): {version: string | null; shared: ReadAloudState | null} | null {
  const version = readAloudFileVersion(file)
  if (version === baseline) return null
  return {version, shared: readSharedReadAloud(file)}
}

export const READ_ALOUD_PERSIST_FAILURE =
  "Read-aloud was not saved. It may revert after a restart."

export type ReadAloudToggleToast = {
  message: string
  variant: "info" | "success" | "error"
}

/** The only toast for a user toggle; a failed persist never reports success. */
export function readAloudToggleToast(input: {
  changed: boolean
  enabled: boolean
}): ReadAloudToggleToast {
  if (!input.changed) return {message: READ_ALOUD_PERSIST_FAILURE, variant: "error"}
  return input.enabled
    ? {message: "Read-aloud muted.", variant: "info"}
    : {message: "Read-aloud on.", variant: "success"}
}
