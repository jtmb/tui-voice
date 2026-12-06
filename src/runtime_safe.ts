/**
 * The one place renderer-reachable code may look at Node's `process`.
 *
 * The Desktop renderer has no `process` global: only the main process does.
 * Reading the identifier directly throws `ReferenceError: process is not
 * defined` while the plugin is loading, which removes the whole Voice surface.
 * This module touches `globalThis.process` behind an existence check, so it is
 * inert in a window and still returns the real values in main and in the TUI.
 *
 * It imports nothing, and it never reads `process` as a bare identifier.
 */

export type HostProcess = {
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  readonly pid?: number
  readonly getuid?: () => number
  readonly kill?: (pid: number, signal?: string | number) => boolean
}

/**
 * POSIX only: signal a whole process group (the leader's pid, negated). False
 * where there is no process object or the group cannot be signalled, so the
 * caller can fall back to signalling the child alone.
 */
export function hostKillGroup(pid: number, signal: string): boolean {
  const kill = hostProcess()?.kill
  if (typeof kill !== "function" || !Number.isInteger(pid) || pid <= 0) return false
  try {
    return kill.call(hostProcess(), -pid, signal) !== false
  } catch {
    return false
  }
}

export type HostNavigator = {
  readonly platform?: string
  readonly userAgent?: string
  readonly userAgentData?: { readonly platform?: string }
}

/** Node's process object, or undefined in a renderer without one. */
export function hostProcess(): HostProcess | undefined {
  const value = (globalThis as {process?: unknown}).process
  return typeof value === "object" && value !== null ? value as HostProcess : undefined
}

/**
 * Whether a process (or, with `group`, any member of a POSIX process group)
 * still exists: signal 0 probes without delivering anything. False where there
 * is no process object, so callers treat "unknown" like "gone" only where they
 * have no better evidence.
 */
export function hostAlive(pid: number, group = false): boolean {
  const kill = hostProcess()?.kill
  if (typeof kill !== "function" || !Number.isInteger(pid) || pid <= 0) return false
  try {
    kill.call(hostProcess(), group ? -pid : pid, 0)
    return true
  } catch (error) {
    // EPERM: it exists but belongs to someone else.
    return (error as {code?: string})?.code === "EPERM"
  }
}

/** Node's environment, or an empty record in a renderer. */
export function hostEnv(): NodeJS.ProcessEnv {
  return hostProcess()?.env ?? {}
}

/** This process's id, or 0 where there is no process object. */
export function hostPid(): number {
  const pid = hostProcess()?.pid
  return typeof pid === "number" && Number.isFinite(pid) ? pid : 0
}

/** Node's user id, or 0 in a renderer. */
export function hostUid(): number {
  const getuid = hostProcess()?.getuid
  return typeof getuid === "function" ? getuid() : 0
}

/**
 * The platform name used by the keybind rules. Main and the TUI read Node's
 * value. A renderer falls back to `navigator`, because its keybind defaults
 * and display must match the OS before the main-process read lands.
 */
export function hostPlatformName(): NodeJS.Platform {
  const fromProcess = hostProcess()?.platform
  if (typeof fromProcess === "string" && fromProcess) return fromProcess
  const nav = (globalThis as {navigator?: HostNavigator}).navigator
  const name = nav?.userAgentData?.platform || nav?.platform || nav?.userAgent || ""
  if (/mac|iphone|ipad|ipod/i.test(name)) return "darwin"
  if (/win/i.test(name)) return "win32"
  return "linux"
}
