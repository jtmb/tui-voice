import { createHash } from "node:crypto"
import { draftRoute } from "./draft_route.ts"
import type { nativeDraft } from "./native_draft.ts"
import type { Peer } from "./voice_grants.ts"
import type { voicePreview } from "./voice_preview.ts"

// /api/ is delegated by the 2.6.3 CLI web shell. Register only inside the
// native authenticated handler, never as a public web-ui asset overlay.
export const voicePath = "/api/voice/"
const mime = new Map(Object.entries({
  "index.html": "text/html; charset=utf-8",
  "voice-worker.js": "text/javascript",
  "install/voice.webmanifest": "application/manifest+json",
  "install/register.js": "text/javascript",
  "install/input.js": "text/javascript",
  "install/media.mjs": "text/javascript",
  "install/playback.mjs": "text/javascript",
  "install/capture.mjs": "text/javascript",
  "install/draft.mjs": "text/javascript",
  "install/channel.mjs": "text/javascript",
  "install/apple.png": "image/png",
  "install/small.png": "image/png",
  "install/large.png": "image/png",
  "install/mask.png": "image/png",
}))

function contentType(name: string) {
  if (mime.has(name)) return mime.get(name)
  if (/^tui[-_]voice[-_]web(?:-[a-f0-9]+)?_bg\.wasm$/.test(name)) return "application/wasm"
  if (/^tui[-_]voice[-_]web(?:-[a-f0-9]+)?\.js$/.test(name)) return "text/javascript"
  if (/^voice(?:-[a-f0-9]+)?\.css$/.test(name)) return "text/css"
}

type Registry = ReturnType<typeof nativeDraft>
type Installed = ReadonlyMap<string, { bytes: Uint8Array; sha256: string }>
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")

export function voiceMount(origin: string, installed: Installed, drafts: Registry,
  preview?: ReturnType<typeof voicePreview>) {
  const base = new URL(voicePath, origin)
  if (base.protocol !== "https:" || origin !== base.origin) throw Error("Invalid Voice origin")
  const channel = draftRoute(base, drafts)
  const files = new Map<string, { bytes: Uint8Array; type: string }>()
  let total = 0
  for (const [name, asset] of installed) {
    const type = contentType(name)
    total += asset.bytes.byteLength
    if (!type || !asset.bytes.length || total > 32 * 1024 * 1024 || files.size >= 32)
      throw Error("Invalid Voice asset")
    const bytes = Uint8Array.from(asset.bytes)
    if (digest(bytes) !== asset.sha256) throw Error("Voice asset integrity check failed")
    files.set(name, { bytes, type })
  }
  if ([...mime.keys()].some(name => !files.has(name)) ||
      ![...files.values()].some(file => file.type === "application/wasm") ||
      ![...files.keys()].some(name => name.endsWith(".js") && !mime.has(name)) ||
      ![...files.values()].some(file => file.type === "text/css"))
    throw Error("Incomplete Voice installation")

  const index = files.get("index.html")!
  const html = new TextDecoder("utf-8", { fatal: true }).decode(index.bytes)
  if (!html.includes("</head>")) throw Error("Missing Voice HTML head")
  index.bytes = new TextEncoder().encode(html.replace("</head>",
    '<meta name="voice-channel" content="native-v1"></head>'))
  // Trunk emits an inline module bootstrap. Allow its exact contents only.
  const hashes = Array.from(html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi),
    match => `'sha256-${createHash("sha256").update(match[1].replace(/\r\n?/g, "\n")).digest("base64")}'`)
  const policy = [
    "default-src 'none'", `script-src 'self' 'wasm-unsafe-eval' ${hashes.join(" ")}`,
    "style-src 'self'", "img-src 'self'", "manifest-src 'self'", "worker-src 'self'",
    "connect-src 'self'", "base-uri 'none'", "frame-ancestors 'self'", "form-action 'none'",
  ].join("; ")
  let disposed = false
  return {
    async revoke(id: string) { await Promise.all([channel.revoke(id), preview?.revoke(id)]) },
    async dispose() {
      disposed = true
      files.clear()
      await Promise.all([channel.dispose(), preview?.revoke()])
    },
    async handle(request: Request, verified: () => Peer | undefined) {
      const deny = (status: number) => new Response(null, {
        status, headers: { "Cache-Control": "no-store" },
      })
      if (disposed || !request.url.startsWith(base.href)) return deny(404)
      const peer = verified()
      if (!peer?.principal.trim() || peer.origin !== origin) return deny(403)
      const site = request.headers.get("sec-fetch-site")
      if (site && site !== "same-origin" && site !== "none") return deny(403)
      const path = request.url.slice(base.href.length)
      if (preview && path.startsWith("preview/")) {
        if (request.method !== "POST" || request.headers.get("origin") !== origin ||
            request.headers.get("content-length") !== "0") return deny(403)
        return preview.sample(path.slice(8), peer, verified)
      }
      if (path.startsWith("channel/")) return channel(request, verified)
      if (!["GET", "HEAD"].includes(request.method)) return deny(405)
      const file = files.get(path || "index.html")
      if (!file) return deny(404)
      const headers = new Headers({
        "Content-Type": file.type, "Content-Length": String(file.bytes.length),
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": policy, "Cross-Origin-Resource-Policy": "same-origin",
        "Referrer-Policy": "no-referrer", "Permissions-Policy": "camera=(), microphone=(self)",
      })
      if (path === "voice-worker.js") headers.set("Service-Worker-Allowed", voicePath)
      return new Response(request.method === "HEAD" ? null : file.bytes.slice(), { headers })
    },
  }
}
