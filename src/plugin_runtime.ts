// Resolve the local speech stack for the Desktop 2.6 plugin server half.
// The paths follow voice_config.py, so the server, TUI and helper agree.
import { execFileSync } from "node:child_process"
import { existsSync, statSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { fileURLToPath } from "node:url"
import { loadVoiceRelease, type VoiceRelease } from "./voice_release.ts"

export const PLUGIN_ROOT = fileURLToPath(new URL("../", import.meta.url))

export type VoiceRuntimeConfig = {
  readonly root: string
  readonly python: string
  readonly helper: string
  readonly origin: string
  readonly release: VoiceRelease
}

function helperPython(root: string, env: NodeJS.ProcessEnv, platform: string): string {
  const candidates = platform === "win32" ? ["python", "py", "python3"] : ["python3", "python"]
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ["-c", "import sys"], {
        encoding: "utf8", timeout: 2000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
      })
    } catch { continue }
    try {
      const resolved = execFileSync(candidate, [join(root, "voice_config.py"), "--python"], {
        encoding: "utf8", timeout: 3000, windowsHide: true, stdio: ["ignore", "pipe", "ignore"],
      }).trim()
      if (resolved && existsSync(resolved)) return resolved
    } catch { continue }
  }
  throw Error("No Python interpreter was found for local speech. Set TUI_VOICE_PYTHON or run the tui-voice installer.")
}

export function resolveVoiceRuntime(
  options: { root?: string; env?: NodeJS.ProcessEnv; platform?: string } = {},
): VoiceRuntimeConfig {
  const root = options.root ?? PLUGIN_ROOT
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  const python = env.TUI_VOICE_PYTHON || helperPython(root, env, platform)
  const pythonPath = python
  if (!isAbsolute(pythonPath) || !existsSync(pythonPath) || !statSync(pythonPath).isFile())
    throw Error("The configured local speech interpreter is missing.")
  const helper = env.TUI_VOICE_HELPER || join(root, "voice_helper.py")
  if (!isAbsolute(helper) || !existsSync(helper) || !statSync(helper).isFile())
    throw Error("The local speech helper is missing.")
  const configured = env.TUI_VOICE_ORIGIN
  let origin = "https://voice.invalid"
  if (configured) {
    try {
      const url = new URL(configured)
      if (url.protocol !== "https:" || url.origin !== configured) throw Error()
      origin = configured
    } catch { throw Error("TUI_VOICE_ORIGIN must be an exact HTTPS origin.") }
  }
  const release = loadVoiceRelease(env, platform)
  return { root, python: pythonPath, helper, origin, release }
}

export function runtimeFeatures(ctx: any) {
  const session = ctx?.session
  return {
    sessionGet: typeof session?.get === "function",
    sessionPrompt: typeof session?.prompt === "function",
    sessionActive: typeof session?.active === "function",
    sessionInbox: typeof session?.inbox?.list === "function" && typeof session?.inbox?.cancel === "function",
    sessionMessage: typeof session?.message?.get === "function",
    sessionInstructions: typeof session?.instructions?.entry?.put === "function",
    providerGet: typeof ctx?.provider?.get === "function",
    modelList: typeof ctx?.model?.list === "function",
    events: typeof ctx?.event?.subscribe === "function",
  }
}
