import { voicePath } from "./voice_mount.ts"
import { registerVoice } from "./register_voice.ts"
import { nativeLive, type NativeCall } from "./native_live.ts"
export { localTransport } from "./native_live.ts"

// Native ServerProcess.dispatch receives an origin-form path, not a public
// URL. Use only the configured tunnel origin. Never normalize another
// endpoint into the Voice mount or forward unrelated native credentials.
type NativeRequest = {
  method: string
  url: string
  headers: Readonly<Record<string, string | undefined>>
  body: () => AsyncIterable<Uint8Array>
}

export function nativeVoiceFactory(
  origin: string,
  assets: Parameters<typeof registerVoice>[1],
  executables: Parameters<typeof registerVoice>[2],
  local?: NativeCall,
) {
  const authority = new URL(origin).host
  const matches = (request: Pick<NativeRequest, "headers">) =>
    request.headers.host === authority &&
    (request.headers.origin === undefined || request.headers.origin === origin)
  return (denied: () => Promise<string | undefined>) => {
    const registration = registerVoice(origin, assets, executables,
      async () => new Response(null, { status: 404 }), denied, local && nativeLive(local))
    const route = nativeVoiceRequest(origin, registration)
    return {
      desktop: registration.desktop,
      suspend: registration.suspend,
      paired(request: Omit<NativeRequest, "body">) {
        if (!matches(request) || request.method !== "GET" ||
          !/^\/auth\/connect\/[A-Za-z0-9_-]+$/.test(request.url)) return
        const headers = new Headers()
        for (const key of ["accept", "sec-fetch-site"]) {
          const value = request.headers[key]
          if (value !== undefined) headers.set(key, value)
        }
        const output = new Headers()
        // Redemption has already succeeded. Never copy the real code into Voice.
        if (registration.onPaired(new Request(origin + "/auth/connect/redeemed", { headers }), output))
          return output.get("set-cookie") ?? undefined
      },
      async handle(request: NativeRequest) {
        if (!matches(request)) return new Response(null, { status: 403 })
        return route(request)
      },
      dispose: registration.dispose,
    }
  }
}

export function nativeVoiceRequest(origin: string, registration: ReturnType<typeof registerVoice>) {
  if (new URL(origin).origin !== origin || !origin.startsWith("https://"))
    throw Error("Expected configured Voice HTTPS origin")
  return async (input: NativeRequest): Promise<Response | undefined> => {
    if (!input.url.startsWith(voicePath)) return undefined
    const reject = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } })
    const relative = input.url.slice(voicePath.length)
    if (/[^a-zA-Z0-9_./-]/.test(relative) ||
        relative.split("/").some(segment => segment === "." || segment === "..") ||
        relative.includes("//") || relative.startsWith("/")) return reject(404)
    if (!["GET", "HEAD", "POST"].includes(input.method)) return reject(405)
    const headers = new Headers()
    for (const key of ["cookie", "origin", "sec-fetch-site", "content-type", "x-voice-run"]) {
      const value = input.headers[key]
      if (value !== undefined) headers.set(key, value)
    }
    let body: Uint8Array | undefined
    if (input.method === "POST") {
      if (!/^(channel\/(start|frame|cancel|finish)|preview\/[a-z][a-z0-9_-]{0,47})$/.test(relative)) return reject(404)
      if (headers.get("origin") !== origin) return reject(403)
      const limit = relative === "channel/frame" ? 3227 : 0
      const length = input.headers["content-length"]
      if (length !== undefined && (!/^\d{1,4}$/.test(length) || Number(length) > limit)) return reject(413)
      const bytes = new Uint8Array(limit)
      let used = 0
      try {
        for await (const part of input.body()) {
          if (part.length > limit - used) return reject(413)
          bytes.set(part, used)
          used += part.length
        }
      } catch { return reject(400) }
      if (length !== undefined && Number(length) !== used) return reject(400)
      body = bytes.subarray(0, used)
      headers.set("content-length", String(used))
    }
    return registration.handle(new Request(origin + input.url, { method: input.method, headers, body }))
  }
}
