/**
 * Voice stop/cancel sequencing, with no JSX and no host imports.
 *
 * `tui.tsx` owns the signals and the current-turn slot. This module owns the
 * ordering those call sites must never lose, so a Node runtime test can drive
 * it with fake children:
 *
 * - a cancelled dictation turn is signalled once, its child is forgotten, and
 *   `finish()` runs so a Live start waiting on it cannot hang;
 * - a helper stop which cannot be delivered kills the tree instead of leaving
 *   the TUI waiting for an answer, and `onKill` runs first so the exit is
 *   recorded as expected.
 */
import type { ChildProcess } from "node:child_process"
import { killTree, stopHelper, type StopHelperOptions, type StopOutcome } from "./helper_control.ts"

export type VoiceStopOptions = {
  /**
   * A delivered stop which is ignored gets the tree kill after this long.
   * Capture helpers transcribe before exiting, so their callers pass a bound
   * which covers that work.
   */
  graceMs?: number
  windows?: boolean
  /** Runs immediately before every tree kill (undelivered or ignored stop). */
  onKill?: (child: ChildProcess) => void
  /** Test seams; production uses the shared helper control above. */
  stop?: (child: ChildProcess, endpoint: string | null | undefined, options: StopHelperOptions) => Promise<StopOutcome>
  kill?: (child: ChildProcess, windows?: boolean) => void
}

/**
 * Stop a helper through its own endpoint and never outlive a failed request.
 *
 * A stop which cannot be written to the helper's endpoint kills the process
 * tree inside `stopHelper`, so OFF cannot wait for a helper which never heard
 * it. `onKill` runs before that kill, which lets the caller record the exit as
 * expected: a force-killed stop is not a helper failure and must not become an
 * error toast or a lost turn.
 */
export async function stopVoiceHelper(
  child: ChildProcess,
  endpoint: string | null | undefined,
  options: VoiceStopOptions = {},
): Promise<StopOutcome> {
  const stop = options.stop ?? stopHelper
  const kill = options.kill ?? killTree
  const onKill = () => {
    try { options.onKill?.(child) } catch {}
  }
  try {
    return await stop(child, endpoint, {
      graceMs: options.graceMs,
      windows: options.windows,
      beforeKill: onKill,
    })
  } catch {
    // stopHelper should not reject; if it ever does, the guarantee is still the
    // tree kill and the caller sees a completed stop instead of a hang.
    onKill()
    kill(child, options.windows)
    return "killed"
  }
}

export type CancelableTurn = {
  cancelled: boolean
  child: ChildProcess | null
  finish(): void
}

/**
 * Cancel a dictation turn. `finish()` runs on this path, so a Live start
 * awaiting the turn's `finished` promise can never wait forever, and the child
 * is signalled exactly once before the turn forgets it.
 */
export function cancelDictationTurn(turn: CancelableTurn, expect: (child: ChildProcess) => void): void {
  turn.cancelled = true
  const child = turn.child
  if (child) {
    try { expect(child) } catch {}
    try { child.kill("SIGTERM") } catch {}
    turn.child = null
  }
  turn.finish()
}
