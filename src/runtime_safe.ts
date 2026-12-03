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
