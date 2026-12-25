// The stock Desktop 2.6 server exposes plugin RPC to any authenticated API
// caller (including paired sessions). The local window fetches this
// per-process token from a loopback-only broker with no browser origin or
// Sec-Fetch metadata; remote paired callers cannot reach the server's
// loopback address, and browser pages cannot read the cross-origin answer.
import { randomBytes, timingSafeEqual } from "node:crypto"
import { createServer, type Server } from "node:http"

export type DesktopAuth = {
  ensure(): Promise<number>
  verify(value: unknown): boolean
  close(): Promise<void>
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"])

export function createDesktopAuth(): DesktopAuth {
  const token = randomBytes(32).toString("base64url")
  const expected = Buffer.from(token, "utf8")
  let server: Server | undefined
  let port: Promise<number> | undefined
  let closed: Promise<void> | undefined

  async function listen(): Promise<number> {
    if (closed) throw Error("Desktop auth broker is closed")
    const next = createServer((request, response) => {
      const remote = request.socket.remoteAddress
      if (
        request.method !== "GET" ||
        request.url !== "/voice-token" ||
        request.headers.origin !== undefined ||
        request.headers["sec-fetch-site"] !== undefined ||
        !remote || !LOOPBACK.has(remote)
      ) {
        response.writeHead(403, { "cache-control": "no-store" })
        response.end()
        return
      }
      response.writeHead(200, {
        "content-type": "application/json",
        "cache-control": "no-store",
      })
      response.end(JSON.stringify({ token }))
    })
    await new Promise<void>((resolve, reject) => {
      next.once("error", reject)
      next.listen(0, "127.0.0.1", () => {
        next.off("error", reject)
        resolve()
      })
    })
    server = next
    server.unref?.()
    const address = server.address()
    if (!address || typeof address !== "object")
      throw Error("Desktop auth broker has no address")
    return address.port
  }

  return {
    ensure() {
      if (!port) {
        port = listen().catch(error => {
          port = undefined
          server?.close()
          server = undefined
          throw error
        })
      }
      return port
    },
    verify(value) {
      if (typeof value !== "string") return false
      const actual = Buffer.from(value, "utf8")
      return actual.length === expected.length && timingSafeEqual(actual, expected)
    },
    async close() {
      if (closed) return closed
      closed = (async () => {
        const active = server
        server = undefined
        port = undefined
        if (active) await new Promise<void>(resolve => active.close(() => resolve()))
      })()
      return closed
    },
  }
}

type Slot = { auth?: DesktopAuth; refs: number }
const SLOT_KEY = Symbol.for("veyra.tui-voice.desktop-auth")

function slot(): Slot {
  const holder = globalThis as Record<symbol, unknown>
  const existing = holder[SLOT_KEY] as Slot | undefined
  if (existing) return existing
  const created: Slot = { refs: 0 }
  holder[SLOT_KEY] = created
  return created
}

/** Share one broker across every location's plugin instance in this process. */
export function acquireDesktopAuth(): DesktopAuth {
  const current = slot()
  current.refs++
  current.auth ??= createDesktopAuth()
  return current.auth
}

export async function releaseDesktopAuth(): Promise<void> {
  const current = slot()
  if (current.refs > 0) current.refs--
  if (current.refs > 0 || !current.auth) return
  const closing = current.auth
  current.auth = undefined
  await closing.close()
}
