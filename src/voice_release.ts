// The Voice release holds the native capture bridge and the playback
// sentence-boundary module. The Desktop 2.6 plugin server reads them from a
// pinned copy of a build_voice.py release, never from an unverified directory.
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join, resolve, sep } from "node:path"

export type VoiceRelease = {
  readonly root: string
  readonly bridge: string
  readonly playback: Uint8Array
}

const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

export function voiceDataDirectory(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  const home = env.USERPROFILE || env.HOME || homedir()
  if (platform === "win32") {
    const base = env.LOCALAPPDATA || join(home, "AppData", "Local")
    return join(base, "tui-voice")
  }
  const base = env.XDG_DATA_HOME || join(home, ".local", "share")
  return join(base, "tui-voice")
}

export function releaseDirectory(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  if (env.TUI_VOICE_RELEASE) return resolve(env.TUI_VOICE_RELEASE)
  return join(voiceDataDirectory(env, platform), "release")
}

function inside(root: string, name: string): string {
  if (typeof name !== "string" || !name || isAbsolute(name) || name.includes("\\") || name.includes(":"))
    throw Error("Unsafe release file entry")
  const parts = name.split("/")
  if (parts.some(part => !part || part === "." || part === "..")) throw Error("Unsafe release file entry")
  const path = resolve(root, ...parts)
  if (path !== root && !path.startsWith(root + sep)) throw Error("Unsafe release file entry")
  return path
}

/**
 * Load and verify a build_voice.py release. `receipt.sha256` pins release.json,
 * and every file named in its `sha256` map must match its recorded digest.
 */
export function loadVoiceRelease(env: NodeJS.ProcessEnv = process.env, platform = process.platform): VoiceRelease {
  const root = resolve(releaseDirectory(env, platform))
  const pinPath = join(root, "receipt.sha256")
  const pin = readFileSync(pinPath, "utf8").trim()
  if (!/^[a-f0-9]{64}$/.test(pin)) throw Error("Voice release receipt is not pinned")
  const receiptBytes = readFileSync(join(root, "release.json"))
  if (digest(receiptBytes) !== pin) throw Error("Voice release receipt does not match its pin")
  let receipt: unknown
  try { receipt = JSON.parse(receiptBytes.toString("utf8")) } catch { throw Error("Voice release receipt is invalid") }
  const files = (receipt as { sha256?: unknown } | null)?.sha256
  if (!files || typeof files !== "object" || Array.isArray(files)) throw Error("Voice release receipt has no file list")
  const bridgeName = platform === "win32" ? "tui-voice-bridge.exe" : "tui-voice-bridge"
  if (typeof (files as Record<string, unknown>)[bridgeName] !== "string")
    throw Error("Voice release has no capture bridge for this system")
  let playback: Uint8Array | undefined
  for (const name of Object.keys(files as Record<string, unknown>).sort()) {
    const expected = (files as Record<string, unknown>)[name]
    if (typeof expected !== "string" || !/^[a-f0-9]{64}$/.test(expected))
      throw Error("Voice release receipt has an invalid hash")
    const path = inside(root, name)
    const bytes = readFileSync(path)
    if (digest(bytes) !== expected) throw Error("Voice release file does not match its receipt")
    if (name === "playback.wasm") playback = new Uint8Array(bytes)
  }
  if (!playback) throw Error("Voice release has no playback module")
  return { root, bridge: inside(root, bridgeName), playback }
}
