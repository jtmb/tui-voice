/**
 * Bound how long a voice surface waits for the backend. Any progress re-arms
 * the timer; silence past the budget calls `onStall` once and stops, so a
 * helper that died or hung can never leave the UI in a running state.
 */
export interface StallTimers {
  set: (callback: () => void, ms: number) => unknown
  clear: (id: unknown) => void
}

export interface StallGuard {
  /** Restart the budget. Every backend event should call this. */
  arm: (ms: number) => void
  /** Stop waiting: the turn finished, failed, or was cancelled. */
  clear: () => void
  /** Same as `clear`, for effect cleanup. */
  dispose: () => void
}

const realTimers: StallTimers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: id => clearTimeout(id as ReturnType<typeof setTimeout>),
}

export function createStallGuard(onStall: () => void, timers: StallTimers = realTimers): StallGuard {
  let id: unknown
  const stop = () => {
    if (id === undefined) return
    timers.clear(id)
    id = undefined
  }
  return {
    arm(ms) {
      stop()
      // A non-finite or non-positive budget must not arm a timer that never
      // fires; treat it as "no bound" rather than a silent trap.
      if (!Number.isFinite(ms) || ms <= 0) return
      id = timers.set(() => {
        id = undefined
        onStall()
      }, ms)
    },
    clear: stop,
    dispose: stop,
  }
}
