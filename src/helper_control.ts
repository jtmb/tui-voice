/**
 * Shared helper control: the token-protected stop endpoint and the process-tree
 * kill used when a helper's own player outlives it.
 *
 * Both the TUI plugin and its tests use these functions. The stop endpoint is
 * the descriptor the local helper publishes in its `starting`/`speaking` event
 * on Windows (`{host, port, token}` on loopback); POSIX keeps SIGUSR1 for
 * dictation, but the endpoint exists on every platform so stopping never
 * depends on a signal Windows does not have.
 */
import { execFileSync, type ChildProcess } from "node:child_process"
import { readFileSync } from "node:fs"
import { connect } from "node:net"

export type StopDescriptor = {host: string; port: number; token: string}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"])

/** Parse a helper's published endpoint, or null when it is unreadable. */
export function readStopDescriptor(path: string): StopDescriptor | null {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"))
    const host = typeof value?.host === "string" ? value.host : ""
    const port = Number(value?.port)
    const token = typeof value?.token === "string" ? value.token : ""
    if (!LOOPBACK.has(host) || !Number.isInteger(port) || port <= 0 || port > 65535) return null
    if (token.length < 16) return null
    return {host, port, token}
  } catch {
    return null
  }
}

/**
 * Ask a helper to stop through its own control endpoint.
 *
 * Resolves true only once the token and command have actually been written to
 * a connected socket. A refused, closed or unreadable endpoint resolves false,
 * so a caller can escalate to {@link stopHelper} instead of assuming the stop
 * was delivered.
 */
export function sendStop(endpoint: string, command = "stop", stop: StopDescriptor | null = null): Promise<boolean> {
  const payload = stop ?? readStopDescriptor(endpoint)
  if (!payload) return Promise.resolve(false)
  return new Promise<boolean>(resolve => {
    let settled = false
    const finish = (sent: boolean) => {
      if (settled) return
      settled = true
      resolve(sent)
    }
    let socket: ReturnType<typeof connect>
    try {
      socket = connect({host: payload.host, port: payload.port})
    } catch {
      finish(false)
      return
    }
    socket.setTimeout(3000)
    socket.on("connect", () => {
      socket.write(`token ${payload.token}\n${command}\n`, error => finish(!error))
    })
    socket.on("timeout", () => { finish(false); socket.destroy() })
    socket.on("error", () => { finish(false); socket.destroy() })
    socket.on("close", () => finish(false))
  })
}

export type StopOutcome = "stopped" | "killed" | "exited"

export type StopHelperOptions = {
  /** A delivered stop which is ignored is killed after this long. */
  graceMs?: number
  windows?: boolean
  /**
   * Runs immediately before a tree kill. Callers use it to record the exit as
   * expected before the process dies, so a force-killed stop is not reported as
   * a helper failure.
   */
  beforeKill?: (child: ChildProcess) => void
}

/**
 * Stop a helper and guarantee its process ends.
 *
 * A successful request leaves the helper to close itself; a request which
 * cannot be delivered kills the process tree immediately instead of leaving
 * the stop pending forever. A delivered request which is ignored still gets
 * the tree kill after `graceMs`.
 */
export async function stopHelper(
  child: ChildProcess,
  endpoint: string | null | undefined,
  options: StopHelperOptions = {},
): Promise<StopOutcome> {
  const windows = options.windows ?? process.platform === "win32"
  if (child.exitCode !== null || child.signalCode !== null) return "exited"
  const beforeKill = () => {
    try { options.beforeKill?.(child) } catch {}
  }
  if (!endpoint || !await sendStop(endpoint)) {
    beforeKill()
    killTree(child, windows)
    return "killed"
  }
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      beforeKill()
      killTree(child, windows)
    }
  }, options.graceMs ?? 750)
  ;(timer as {unref?: () => void}).unref?.()
  child.once("exit", () => clearTimeout(timer))
  return "stopped"
}

/**
 * Stop a helper and everything it started.
 *
 * A helper that starts the Windows player (`Media.SoundPlayer`) can be killed
 * while the detached player keeps talking, so Windows kills the whole tree.
 * Every other platform, and a tree kill that fails, falls back to SIGTERM.
 * A child which has already exited is never signalled: a delayed timer can
 * otherwise hit a reused PID.
 */
export function killTree(child: ChildProcess, windows = process.platform === "win32"): void {
  if (child.exitCode !== null || child.signalCode !== null) return
  if (windows && child.pid) {
    try {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore", timeout: 5000, windowsHide: true,
      })
      return
    } catch {}
  }
  try { child.kill("SIGTERM") } catch {}
}
