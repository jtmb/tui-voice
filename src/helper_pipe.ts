// Capture owned by the local helper instead of the window's page.
//
// OpenCode Desktop 2.6 draws an inline plugin page on `about:blank`. That is
// not a secure context, so the page has no `navigator.mediaDevices` at all and
// can never open a microphone. The helper records the way the terminal app
// does: `dictate` and `listen` without `--browser-pcm`.
import { spawn } from "node:child_process"
import { isAbsolute } from "node:path"
import { readStopDescriptor, sendStop, type StopDescriptor } from "./helper_control.ts"
import { speechTemp } from "./speech_temp.ts"
import type { CaptureMode, Pipe } from "./voice_grants.ts"

export type HelperLaunch = Readonly<{ python: string; helper: string }>
export type CaptureIssue = "device" | "service"

const EVENTS = new Set(["starting", "capture", "listening", "level", "model", "partial",
  "speech_start", "speech_end", "turn", "transcribing"])
const LINE = 256 * 1024

/** A fixed category only. Helper text can name devices and paths. */
export function captureIssue(error: unknown): CaptureIssue {
  return typeof error === "string" && /microphone|recorder|input device|no audio/i.test(error)
    ? "device" : "service"
}

type Options = {
  readonly platform?: string
  readonly start?: typeof spawn
  readonly readStop?: typeof readStopDescriptor
  readonly stop?: (endpoint: string, command: string, stop: StopDescriptor | null) => Promise<boolean>
  readonly finishMs?: number
}

export function openHelperPipe(
  config: HelperLaunch,
  mode: CaptureMode,
  onEvent: (event: Record<string, unknown>) => void,
  onFailure: (issue: CaptureIssue) => void,
  options: Options = {},
): Pipe {
  const { python, helper } = config
  if (![python, helper].every(isAbsolute)) throw Error("Invalid local Voice launch settings")
  if (mode !== "draft" && mode !== "live") throw Error("Invalid capture mode")
  const windows = (options.platform ?? process.platform) === "win32"
  const start = options.start ?? spawn
  const args = mode === "live" ? ["listen", "--fast-preview"] : ["dictate"]
  const temp = speechTemp(python)
  let child: ReturnType<typeof spawn>
  try {
    child = start(python, ["-B", "-u", helper, ...args, "--levels"], {
      windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"],
      env: temp?.env ?? { ...process.env, PYTHONUTF8: "1" },
    })
  } catch {
    temp?.close()
    throw Error("Voice helper unavailable")
  }
  let draining = false, cancelled = false, terminal = false, pending = ""
  let issue: CaptureIssue = "service"
  let endpoint: string | undefined, descriptor: StopDescriptor | null = null
  const ready = Promise.withResolvers<void>()
  // "close" follows every inherited pipe handle, so the microphone's recorder
  // is gone too when this settles.
  const done = new Promise<boolean>(resolve => {
    let failed = false
    child.on("error", () => { failed = true; if (child.pid === undefined) { temp?.close(); resolve(false) } })
    child.once("close", code => { temp?.close(); resolve(!failed && code === 0) })
  })
  // Never copy transcripts, device names or process paths to logs.
  child.stderr!.resume()
  function kill() {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return
    if (!windows) { child.kill("SIGTERM"); return }
    // The recorder is a grandchild. End the whole tree without blocking the
    // server, which other chats share.
    try {
      const killer = start("taskkill", ["/PID", String(child.pid), "/T", "/F"],
        { windowsHide: true, stdio: "ignore" })
      killer.on("error", () => { child.kill() })
      killer.once("close", code => { if (code && child.exitCode === null) child.kill() })
    } catch { child.kill() }
  }
  async function cancel() {
    if (!cancelled) {
      cancelled = true
      pending = ""
      ready.resolve()
      kill()
    }
    await done
  }
  function failed() {
    if (cancelled) return
    void cancel()
    onFailure(issue)
  }
  child.stdout!.on("error", failed)
  child.stderr!.on("error", failed)
  void done.then(ok => { if (!ok || !draining || !terminal) failed() })
  child.stdout!.setEncoding("utf8")
  child.stdout!.on("data", (text: string) => {
    if (cancelled) return
    pending += text
    let n: number
    while ((n = pending.indexOf("\n")) !== -1) {
      if (terminal || n > LINE) return failed()
      const line = pending.slice(0, n).trim()
      pending = pending.slice(n + 1)
      if (!line) continue
      try {
        const value = JSON.parse(line)
        if (value?.ok === false) {
          issue = captureIssue(value.error)
          return failed()
        }
        if (value?.ok === true && draining) terminal = true
        else if (!EVENTS.has(value?.event)) return failed()
        if (value.event === "starting") {
          // The endpoint file is shared with the terminal app. Read this
          // run's token now, before another run can replace it.
          if (typeof value.control === "string") {
            endpoint = value.control
            descriptor = (options.readStop ?? readStopDescriptor)(value.control)
          }
          ready.resolve()
        }
        onEvent(value)
        if (cancelled) return
      } catch { return failed() }
    }
    if (pending.length > LINE) failed()
  })
  return {
    write: () => Promise.reject(Error("The local helper owns this microphone")),
    async finish() {
      if (draining || cancelled) throw Error("Voice pipe closed")
      draining = true
      const timeout = setTimeout(failed, options.finishMs ?? 160_000)
      try {
        // A press can arrive before Python has opened its stop channel.
        await ready.promise
        if (cancelled) throw Error("Voice helper did not finish")
        if (windows) {
          const sent = descriptor && await (options.stop ?? sendStop)(endpoint!, "stop", descriptor)
          if (!sent) failed()
        } else child.kill("SIGUSR1")
        const ok = await done
        if (!ok || cancelled || !terminal || pending.trim()) throw Error("Voice helper did not finish")
      } finally { clearTimeout(timeout) }
    },
    cancel,
  }
}
