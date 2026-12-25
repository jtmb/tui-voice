import { readFileSync, statSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { createHash } from "node:crypto"
import { localTransport, nativeVoiceFactory } from "../src/native_request.ts"

declare const VOICE_RECEIPT: string
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

export function installed(address: {address:string; port:number} | string | null, password:string) {
  const root = process.env.TUI_VOICE_RELEASE
  if (!root) return
  try {
    const origin = process.env.TUI_VOICE_ORIGIN
    const python = process.env.TUI_VOICE_PYTHON
    const helper = process.env.TUI_VOICE_HELPER
    if (!address || typeof address === "string" || !["127.0.0.1","::1"].includes(address.address) ||
        !origin || new URL(origin).origin !== origin || !origin.startsWith("https://") ||
        !isAbsolute(root) || !python || !helper || !isAbsolute(python) || !isAbsolute(helper) ||
        !statSync(python).isFile() || !statSync(helper).isFile()) throw Error()
    const receipt = readFileSync(join(root,"release.json"))
    if (hash(receipt) !== VOICE_RECEIPT) throw Error()
    const assets = new Map()
    const bridge = process.platform === "win32" ? "tui-voice-bridge.exe" : "tui-voice-bridge"
    const files = JSON.parse(receipt.toString("utf8")).sha256
    if (!files[bridge] || !files["playback.wasm"]) throw Error()
    let playback: Uint8Array | undefined
    for (const [name, sha256] of Object.entries(files)) {
      const bytes = readFileSync(join(root,name))
      if (hash(bytes) !== sha256) throw Error()
      if (name === "playback.wasm") playback = bytes
      if (name.startsWith("web/")) assets.set(name.slice(4), {bytes,sha256})
    }
    const host = address.address === "::1" ? "[::1]" : address.address
    const local = localTransport(new URL(`http://${host}:${address.port}`),
      "Basic " + Buffer.from("opencode:" + password).toString("base64"))
    if (!playback) throw Error()
    const factory = nativeVoiceFactory(origin, assets, {python,helper,bridge:join(root,bridge),playback},local)
    return (denied: () => Promise<string | undefined>) => factory(denied)
  } catch {
    console.warn("Voice disabled: check the installed release, local listener and HTTPS origin.")
    return
  }
}
