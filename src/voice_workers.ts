import { execFile } from "node:child_process"
import { isAbsolute } from "node:path"
import type { CaptureLaunch } from "./browser_pipe.ts"

// The owner's auto-unload choices, in minutes. 0 means Off: keep the local
// recognition and speech workers loaded until the user unloads them.
export const IDLE_CHOICE_MINUTES = [5, 10, 15, 30, 60, 0] as const
export type IdleChoiceMinutes = (typeof IDLE_CHOICE_MINUTES)[number]

export function validIdleMinutes(value: unknown): value is IdleChoiceMinutes {
  return typeof value === "number" && Number.isInteger(value) &&
    (IDLE_CHOICE_MINUTES as readonly number[]).includes(value)
}

export type WorkerRunner = (args: string[], timeoutMs: number) => Promise<string>

function helperRunner(config: Pick<CaptureLaunch, "python" | "helper">): WorkerRunner {
  return (args, timeout) => new Promise((resolve, reject) => {
    if (![config.python, config.helper].every(isAbsolute)) {
      reject(Error("Unavailable"))
      return
    }
    execFile(config.python, ["-B", "-u", config.helper, "warm", ...args], {
      windowsHide: true, shell: false, timeout, maxBuffer: 262144,
      encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" },
    }, (_error, stdout) => {
      // A failed warm command still prints its JSON result before exiting 1.
      if (typeof stdout === "string" && stdout.trim()) resolve(stdout)
      else reject(Error("Unavailable"))
    })
  })
}

function parseResult(raw: string) {
  const line = raw.trim().split(/\r?\n/).at(-1) ?? ""
  const value = JSON.parse(line)
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      typeof value.ok !== "boolean") throw Error("Unavailable")
  return value as Record<string, any>
}

export function voiceWorkers(
  config: Pick<CaptureLaunch, "python" | "helper">,
  run: WorkerRunner = helperRunner(config),
) {
  return {
    async setIdle(minutes: IdleChoiceMinutes) {
      const result = parseResult(await run(["--set-idle", String(minutes * 60)], 30000))
      const seconds = minutes * 60
      const applied = result.applied && typeof result.applied === "object"
        ? result.applied
        : {}
      if (result.ok !== true) {
        const output: Record<string, unknown> = {
          ok: false,
          minutes,
          idleSeconds: seconds,
          saved: result.idle_saved === true,
          error: typeof result.error === "string"
            ? result.error.slice(0, 300)
            : "Could not update the voice idle limit",
        }
        return output
      }
      return {
        ok: true,
        minutes,
        idleSeconds: seconds,
        saved: result.idle_saved !== false,
        applied,
      }
    },
    async unload() {
      const result = parseResult(await run(["--stop"], 30000))
      const stopped = result.stopped && typeof result.stopped === "object"
        ? result.stopped as Record<string, any>
        : {}
      const unloaded = ["asr", "tts"].filter(kind => stopped[kind]?.stopping === true)
      if (result.ok !== true) {
        return {
          ok: false,
          unloaded,
          error: typeof result.error === "string"
            ? result.error.slice(0, 300)
            : "Could not unload the voice models",
        }
      }
      return { ok: true, unloaded }
    },
  }
}
