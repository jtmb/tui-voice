/**
 * Desktop main owns the shared read-aloud file and the voice keybinds file, so
 * the TUI opens the exact values the owner chose here, and every write is
 * logged in the Desktop plugin log with its old and new value. The window
 * store remains the reactive cache.
 */
import type { Plugin } from "@opencode/plugin/gui"
import { keybindService, main as voiceMain } from "./main"
import {
  commitSharedReadAloudAsync,
  readAloudFileVersion,
  readAloudPollMs,
  readSharedReadAloud,
} from "./read_aloud_file"
import {
  isChosenReadAloud,
  isReadAloudSurface,
  isReadAloudUserOrigin,
  planReadAloudWrite,
  type ReadAloudState,
} from "./read_aloud_prefs"
import { ReadAloudSync } from "./read_aloud_sync"

export const main: Plugin.MainSetup = (ctx) => {
  const cleanup = voiceMain(ctx)
  const keybindCleanup = keybindService(ctx)
  // Per-window duplicate guard. `seq` only orders requests from the same window
  // token; a reload or a second window starts with its own token and is never
  // denied by an earlier window's sequence. Cross-surface order is decided by
  // the user-action time on disk, never by `seq`. Each surface keeps a bounded
  // token map so a second window cannot erase the first window's last sequence.
  const LAST_WRITE_TOKENS = 16
  const lastWrite: Record<"desktop" | "tui", Map<string, number>> = {
    desktop: new Map(),
    tui: new Map(),
  }
  const reject = (data: Readonly<Record<string, unknown>>) =>
    ctx.log.write("warn", "tui-voice read-aloud write rejected", data)
  const provider = ctx.provide(ReadAloudSync, {
    read: () => {
      const state = readSharedReadAloud()
      return state
        ? {
            found: true,
            readAloud: state.readAloud,
            updatedAt: state.updatedAt,
            origin: state.origin,
            surface: state.surface,
          }
        : {found: false}
    },
    write: async (input) => {
      const origin = input.origin
      // Migrations have their own method; the user gate never admits one.
      if (!isReadAloudUserOrigin(origin)) {
        reject({origin, reason: "not-a-user-origin"})
        return {ok: false, error: "not-a-user-origin"}
      }
      if (!isReadAloudSurface(input.surface)) {
        reject({origin, reason: "invalid-surface"})
        return {ok: false, error: "invalid-surface"}
      }
      // The same gate the window uses. Unknown origins, migrate-legacy,
      // auto-read, mute-resume, load, reset-defaults, render and no-ops fail.
      const plan = planReadAloudWrite({
        surface: input.surface,
        origin,
        current: input.from,
        next: input.readAloud,
        updatedAt: input.updatedAt,
        currentUpdatedAt: input.fromUpdatedAt,
      })
      if (!plan.ok) {
        reject({origin, reason: plan.reason})
        return {ok: false, error: plan.reason}
      }
      if (typeof input.seq === "number") {
        const token = typeof input.token === "string" ? input.token : ""
        const seen = lastWrite[input.surface]
        const previous = seen.get(token)
        if (previous !== undefined &&
          (!Number.isFinite(input.seq) || input.seq <= previous)) {
          reject({origin, reason: "stale-request"})
          return {ok: false, error: "stale-request"}
        }
        // Re-inserting refreshes the entry's age so the bounded map evicts the
        // least recently used window token, never the active one.
        seen.delete(token)
        seen.set(token, Number.isFinite(input.seq) ? Math.trunc(input.seq) : 0)
        while (seen.size > LAST_WRITE_TOKENS) {
          const oldest = seen.keys().next().value
          if (oldest === undefined) break
          seen.delete(oldest)
        }
      }
      // Async lock wait: a contended writer yields instead of freezing main.
      const commit = await commitSharedReadAloudAsync({
        readAloud: input.readAloud,
        requestedAt: plan.state.updatedAt,
        origin,
        surface: input.surface,
      })
      if (!commit.ok) {
        if (commit.error === "stale" || commit.error === "stale-intent") {
          reject({origin, reason: commit.error, state: commit.state})
        } else {
          ctx.log.write("error", "tui-voice read-aloud persist failed", {
            origin, error: commit.detail ?? commit.error,
          })
        }
        return {ok: false, error: commit.error, state: commit.state}
      }
      ctx.log.write("info",
        commit.applied
          ? (plan.reason === "confirm" ? "read-aloud confirm" : "read-aloud write")
          : "read-aloud sync",
        {
          surface: commit.state.surface,
          origin: commit.state.origin,
          from: input.from,
          to: commit.state.readAloud,
          updatedAt: commit.state.updatedAt,
          // A confirm re-states the same value at a newer action time; it must
          // never be logged as a value change.
          reason: plan.reason,
          change: commit.state.readAloud !== input.from,
        })
      return {ok: true, applied: commit.applied, state: commit.state}
    },
    migrate: async () => {
      // The silent fail-closed migration writes Off/time 0 only while the file
      // has no user choice; a real choice always wins.
      const commit = await commitSharedReadAloudAsync({
        readAloud: false,
        requestedAt: 0,
        origin: "migrate-legacy",
        surface: "desktop",
      })
      if (!commit.ok) {
        if (commit.error !== "stale") {
          ctx.log.write("error", "tui-voice read-aloud persist failed", {
            origin: "migrate-legacy", error: commit.detail ?? commit.error,
          })
        }
        return {ok: false, error: commit.error, state: commit.state}
      }
      if (commit.applied) {
        ctx.log.write("info", "read-aloud migrate", {
          surface: "desktop",
          origin: "migrate-legacy",
          from: true,
          to: false,
          updatedAt: 0,
        })
      }
      return {ok: true, applied: commit.applied, state: commit.state}
    },
    note: (input) => {
      ctx.log.write("info", "read-aloud sync", {
        surface: "desktop",
        origin: input.origin,
        from: input.from ?? null,
        to: input.to,
        reason: input.reason,
      })
      return {ok: true}
    },
  })

  // Push a newer record made by the TUI (or another window) to every window.
  // The version check keeps the poll cheap; only strict, chosen records emit.
  const keyOf = (state: ReadAloudState) =>
    `${state.readAloud}|${state.updatedAt}|${state.origin}|${state.surface}`
  let lastVersion = readAloudFileVersion()
  const initial = readSharedReadAloud()
  let lastKey = initial && isChosenReadAloud(initial) ? keyOf(initial) : ""
  const timer = setInterval(() => {
    const version = readAloudFileVersion()
    if (version === lastVersion) return
    lastVersion = version
    const state = readSharedReadAloud()
    if (!state || !isChosenReadAloud(state)) return
    const key = keyOf(state)
    if (key === lastKey) return
    lastKey = key
    provider.emit("changed", state)
  }, readAloudPollMs())
  timer.unref?.()

  return () => {
    clearInterval(timer)
    provider.dispose()
    keybindCleanup()
    if (typeof cleanup === "function") cleanup()
  }
}
