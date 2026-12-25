import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process"
import { isAbsolute } from "node:path"
import { speechTemp } from "./speech_temp.ts"
import type { CaptureMode, Pipe } from "./voice_grants.ts"

// Supplied only by the trusted native supervisor, not a browser request.
export type CaptureLaunch = Readonly<{
  bridge: string
  python: string
  helper: string
  run: bigint
  turn: bigint
}>

function launch(exe: string, args: string[], temp?: ReturnType<typeof speechTemp>) {
  const child = spawn(exe, args, {
    windowsHide: true, shell: false, stdio: "pipe",
    env: temp?.env ?? { ...process.env, PYTHONUTF8: "1" },
  })
  const done = new Promise<boolean>(resolve => {
    let failed = false
    child.on("error", () => { failed = true })
    child.once("close", code => { temp?.close(); resolve(!failed && code === 0) })
  })
  // Never copy audio, transcripts, stack details or process paths to logs.
  child.stderr.resume()
  return { child, done }
}

export function openBrowserPipe(
  config: CaptureLaunch,
  mode: CaptureMode,
  onEvent: (event: Record<string, unknown>) => void,
  onFailure: () => void,
): Pipe {
  const { bridge, python, helper, run, turn } = config
  if (![bridge, python, helper].every(isAbsolute) ||
      [run, turn].some(id => typeof id !== "bigint" || id < 0n || id > 0xffff_ffff_ffff_ffffn))
    throw Error("Invalid local Voice launch settings")
  if (mode !== "draft" && mode !== "live") throw Error("Invalid capture mode")
  const filter = launch(bridge, [String(run), String(turn)])
  let speech: ReturnType<typeof launch>
  try {
    const args = mode === "live" ? ["listen", "--fast-preview"] : ["dictate"]
    speech = launch(python, ["-B", "-u", helper, ...args, "--browser-pcm"], speechTemp(python))
  } catch {
    filter.child.kill()
    throw Error("Voice helper unavailable")
  }
  const pair = [filter, speech]
  const done = Promise.all(pair.map(p => p.done))
  let draining = false
  let cancelled = false
  let terminal = false
  let pending = ""
  function stop(child: ChildProcessWithoutNullStreams) {
    child.stdin.destroy()
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill()
  }
  async function cancel() {
    if (!cancelled) {
      cancelled = true
      pending = ""
      for (const p of pair) stop(p.child)
    }
    await done
  }
  function failed() {
    if (cancelled) return
    void cancel()
    onFailure()
  }
  for (const p of pair) {
    p.child.stdin.on("error", failed)
    p.child.stdout.on("error", failed)
    p.child.stderr.on("error", failed)
    void p.done.then(ok => { if (!ok || !draining) failed() })
  }
  filter.child.stdout.pipe(speech.child.stdin)
  speech.child.stdout.setEncoding("utf8")
  speech.child.stdout.on("data", (text: string) => {
    if (cancelled) return
    pending += text
    let n: number
    while ((n = pending.indexOf("\n")) !== -1) {
      if (terminal || n > 256 * 1024) return failed()
      const line = pending.slice(0, n)
      pending = pending.slice(n + 1)
      try {
        const value = JSON.parse(line)
        if (value?.ok === true && draining) terminal = true
        else if (!["starting", "listening", "model", "partial", "speech_start",
          "speech_end", "turn", "transcribing"].includes(value?.event)) return failed()
        onEvent(value)
        if (cancelled) return
      } catch {
        return failed()
      }
    }
    if (pending.length > 256 * 1024) failed()
  })
  return {
    write(frame) {
      if (draining || cancelled) return Promise.reject(Error("Voice pipe closed"))
      return new Promise<void>((resolve, reject) => {
        filter.child.stdin.write(frame, error => {
          if (error || cancelled) reject(Error("Voice input interrupted"))
          else resolve()
        })
      })
    },
    async finish() {
      if (draining || cancelled) throw Error("Voice pipe closed")
      draining = true
      filter.child.stdin.end(Uint8Array.of(0, 0))
      const timeout = setTimeout(failed, 160_000)
      try {
        const results = await done
        if (!results.every(Boolean) || cancelled || !terminal || pending)
          throw Error("Voice helper did not finish")
      } finally {
        clearTimeout(timeout)
      }
    },
    cancel,
  }
}
