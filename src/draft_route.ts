import type { nativeDraft } from "./native_draft.ts"
import type { Peer } from "./voice_grants.ts"

type Registry = ReturnType<typeof nativeDraft>
type Session = { principal: string; link: ReturnType<Registry["connect"]>; timer?: ReturnType<typeof setTimeout> }

// Mount behind native pairing and request-site checks. `verified` must
// continue to reflect revocation, not just the initial request snapshot.
export function draftRoute(base: URL, registry: Registry) {
  if (base.protocol !== "https:" || !base.pathname.endsWith("/") || base.pathname === "/")
    throw Error("Invalid Voice mount")
  const prefix = new URL("channel/", base).href
  const sessions = new Map<string, Session>()
  const reply = (status: number, body = {}) =>
    Response.json(body, { status, headers: { "Cache-Control": "no-store" } })
  function remove(id: string, entry: Session) {
    clearTimeout(entry.timer)
    if (sessions.get(id) === entry) sessions.delete(id)
  }
  function timeout(id: string, entry: Session, ms: number) {
    clearTimeout(entry.timer)
    entry.timer = setTimeout(() => {
      remove(id, entry)
      void entry.link.cancel().catch(() => {})
    }, ms)
    entry.timer.unref()
  }
  let disposed = false
  async function handle(request: Request, verified: () => Peer | undefined) {
    if (disposed) return reply(404)
    const peer = verified()
    if (!peer || peer.origin !== base.origin || request.headers.get("origin") !== base.origin)
      return reply(403)
    const key = request.headers.get("x-voice-run")
    if (request.method !== "POST" || !key || !/^[a-f0-9-]{36}$/.test(key) ||
        request.headers.get("content-type") !== "application/octet-stream" ||
        !request.url.startsWith(prefix)) return reply(400)
    const op = request.url.slice(prefix.length)
    const id = JSON.stringify([peer.principal, key])
    const length = request.headers.get("content-length")
    if (length === null || !/^\d{1,4}$/.test(length) ||
        (op === "frame" ? +length < 29 || +length > 3227 : +length !== 0)) return reply(413)
    const entry = sessions.get(id)
    try {
      if (op === "start") {
        if (entry || sessions.size >= 16) return reply(409)
        const link = registry.connect(verified, new AbortController().signal)
        const session = { principal: peer.principal, link }
        sessions.set(id, session)
        timeout(id, session, 30000)
        return reply(200, { run: link.run, turn: link.turn })
      }
      if (!entry) return reply(404)
      if (op === "cancel") {
        remove(id, entry)
        await entry.link.cancel()
      } else if (op === "frame") {
        // Native host also enforces the byte limit before dispatch.
        const packet = new Uint8Array(await request.arrayBuffer())
        if (packet.length !== +length) return reply(400)
        await entry.link.push(packet)
        if (disposed || sessions.get(id) !== entry) return reply(409)
        timeout(id, entry, 15000)
      } else if (op === "finish") {
        timeout(id, entry, 175000)
        const text = await entry.link.finish()
        if (disposed || sessions.get(id) !== entry) return reply(409)
        remove(id, entry)
        return reply(200, { text })
      } else return reply(404)
      return reply(200)
    } catch {
      if (entry) {
        remove(id, entry)
        await entry.link.cancel().catch(() => {})
      }
      return reply(409)
    }
  }
  return Object.assign(handle, {
    async revoke(principal: string) {
      const pending = []
      for (const [id, entry] of sessions) {
        if (entry.principal !== principal) continue
        remove(id, entry)
        pending.push(entry.link.cancel())
      }
      await Promise.all(pending)
    },
    dispose() {
      disposed = true
      for (const [id, entry] of sessions) remove(id, entry)
      return registry.dispose()
    },
  })
}
