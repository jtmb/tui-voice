import { randomBytes, randomUUID, createHash } from "node:crypto"
import { voicePath, type voiceMount } from "./voice_mount.ts"

const name = "__Secure-OpenCodeVoice"
const hash = (value: string) => createHash("sha256").update(value).digest("hex")
const lifetime = 15 * 60
type Session = { id: string; deadline: number; timer: ReturnType<typeof setTimeout> }

// Server-side hook only, called after ServerPairing.consume succeeded.
// Never handles the native password, pairing code or long-lived session token.
export function voicePairing(origin: string, mount: ReturnType<typeof voiceMount>,
  now = () => performance.now()) {
  const base = new URL(voicePath, origin)
  if (base.origin !== origin || base.protocol !== "https:") throw Error("Invalid Voice origin")
  const sessions = new Map<string, Session>()
  let stopped = false
  async function remove(key: string) {
    const session = sessions.get(key)
    if (!session) return
    sessions.delete(key)
    clearTimeout(session.timer)
    await mount.revoke(session.id)
  }
  // Called only for a successful JSON redemption from the pinned native
  // server.connect handler. A browser redirect is not a redemption.
  function paired(request: Request, responseHeaders: Headers) {
      const url = new URL(request.url)
      if (stopped || sessions.size >= 16 || url.origin !== origin ||
          !request.headers.get("accept")?.includes("application/json") ||
          request.headers.get("accept")?.includes("text/html") ||
          request.headers.get("sec-fetch-site") !== "same-origin" ||
          request.method !== "GET" || !/^\/auth\/connect\/[A-Za-z0-9_-]+$/.test(url.pathname) ||
          url.search || url.hash) throw Error("Voice enrollment unavailable")
      const value = randomBytes(32).toString("base64url")
      const key = hash(value)
      const id = randomUUID()
      responseHeaders.append("Set-Cookie",
        `${name}=${value}; Secure; HttpOnly; SameSite=Strict; Path=${voicePath}; Max-Age=${lifetime}`)
      responseHeaders.set("Cache-Control", "no-store")
      const timer = setTimeout(() => { void remove(key).catch(() => {}) }, lifetime * 1000)
      timer.unref()
      sessions.set(key, { id, deadline: now() + lifetime * 1000, timer })
  }
  return {
    // Native server.connect must invoke this after successful consume,
    // never infer pairing from an HTTP status or a client claim.
    paired,
    active() { return Array.from(sessions.values(), session => session.id) },
    async revoke(id: string) {
      for (const [key, session] of sessions) if (session.id === id) await remove(key)
    },
    // Compose inside the host's request-site protections. Non-Voice traffic
    // retains the original Web handler, including artifact sandbox headers.
    wrap(next: (request: Request) => Promise<Response>) {
      return async (request: Request) => {
        if (!request.url.startsWith(base.href)) return next(request)
        const entries = (request.headers.get("cookie") ?? "").split(";")
          .map(item => item.trim()).filter(item => item.startsWith(name + "="))
        if (entries.length !== 1 || stopped)
          return new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } })
        const key = hash(entries[0].slice(name.length + 1))
        return mount.handle(request, () => {
          const session = sessions.get(key)
          if (!session || stopped) return
          if (now() >= session.deadline) {
            void remove(key).catch(() => {})
            return
          }
          return { origin, principal: session.id }
        })
      }
    },
    async dispose() {
      stopped = true
      for (const session of sessions.values()) clearTimeout(session.timer)
      sessions.clear()
      await mount.dispose()
    },
  }
}
