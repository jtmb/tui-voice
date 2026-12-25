// Native server adapter only. A principal comes from the host's verified
// pairing context, never from a client-provided device name or request body.
import { randomBytes } from "node:crypto"
import { performance } from "node:perf_hooks"

export type Peer = Readonly<{ principal: string; origin: string }>
export type CaptureMode = "draft" | "live"
export type Pipe = {
  write: (frame: Uint8Array) => Promise<void>
  finish: () => Promise<void> // resolves after intentional drain and child exit
  cancel: () => Promise<void> // resolves only after both child handles close
}
type Grant = { principal: string; expires: number }
type Owner = { grant: Grant; pipe: Pipe; closing?: Promise<void>; busy: boolean; draining: boolean }

export function voiceGrants(
  origin: string,
  open: (mode: CaptureMode, deliver: (event: Record<string, unknown>) => void,
         failed: () => void) => Pipe,
  now: () => number = () => performance.now(),
) {
  const url = new URL(origin)
  if (url.protocol !== "https:" || url.origin !== origin) throw Error("Invalid Voice origin")
  const grants = new Map<string, Grant>()
  let owner: Owner | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  function close(run: Owner) {
    // Keep the reservation on failed teardown. Never overlap a lingering mic.
    run.closing ??= Promise.resolve().then(() => run.pipe.cancel()).then(() => {
      if (owner === run) owner = undefined
    })
    return run.closing
  }
  function expire() {
    const t = now()
    for (const [key, grant] of grants) {
      if (grant.expires > t) continue
      grants.delete(key)
      if (owner?.grant === grant) void close(owner).catch(() => {})
    }
  }
  function schedule() {
    clearTimeout(timer)
    if (!grants.size || disposed) return
    const next = Math.min(...Array.from(grants.values(), g => g.expires))
    timer = setTimeout(() => { expire(); schedule() }, Math.max(1, Math.ceil(next - now())))
    timer.unref()
  }
  function authorize(peer: Peer, token: string) {
    expire()
    const grant = grants.get(token)
    if (disposed || peer.origin !== origin || !grant || grant.principal !== peer.principal)
      throw Error("Voice authorization required")
    return grant
  }
  return {
    // Called by the trusted pairing handler, not exposed as a public RPC.
    issue(peer: Peer) {
      expire()
      if (disposed || peer.origin !== origin || !peer.principal.trim() || grants.size >= 16)
        throw Error("Voice pairing unavailable")
      const token = randomBytes(32).toString("base64url")
      grants.set(token, { principal: peer.principal, expires: now() + 15 * 60_000 })
      schedule()
      return token
    },
    start(peer: Peer, token: string, mode: CaptureMode,
          receive: (event: Record<string, unknown>) => void) {
      const grant = authorize(peer, token)
      if (mode !== "draft" && mode !== "live") throw Error("Unsupported Voice mode")
      if (owner) throw Error("Voice is busy")
      const run: Owner = {
        grant, busy: false, draining: false,
        pipe: open(mode, event => {
          expire()
          if (owner === run && !run.closing && grants.get(token) === grant) receive(event)
        }, () => {
          if (owner === run) void close(run).catch(() => {})
        }),
      }
      owner = run
      // Private cleanup handle, not an authorization token. Expiry or
      // disposal may already have removed the grant and started closing.
      return async () => {
        if (grants.get(token) === grant) {
          grants.delete(token)
          schedule()
        }
        if (owner === run) await close(run)
      }
    },
    async push(peer: Peer, token: string, packet: Uint8Array) {
      const grant = authorize(peer, token)
      const run = owner
      if (!run || run.grant !== grant || run.closing || run.draining) throw Error("Not recording")
      // Zero length belongs only to the supervisor. The Rust filter validates
      // the full inner header, run/turn, sequential ordering and sample count.
      if (!(packet instanceof Uint8Array) || packet.length < 29 || packet.length > 3227)
        throw Error("Invalid Voice packet")
      if (run.busy) throw Error("Voice input backpressure")
      run.busy = true
      try {
        const wire = new Uint8Array(2 + packet.length)
        new DataView(wire.buffer).setUint16(0, packet.length)
        wire.set(packet, 2)
        await run.pipe.write(wire)
        authorize(peer, token)
        if (owner !== run || run.closing) throw Error("Voice input ended")
      } catch (error) {
        await close(run)
        throw error
      } finally {
        run.busy = false
      }
    },
    async finish(peer: Peer, token: string) {
      const grant = authorize(peer, token)
      const run = owner
      if (!run || run.grant !== grant || run.closing || run.draining) throw Error("Not recording")
      if (run.busy) throw Error("Voice input backpressure")
      run.draining = true
      try {
        await run.pipe.finish()
        authorize(peer, token)
        if (run.closing || owner !== run) throw Error("Voice input ended")
        owner = undefined
      } catch (error) {
        await close(run)
        throw error
      }
    },
    async revoke(peer: Peer, token: string) {
      const grant = authorize(peer, token)
      grants.delete(token)
      schedule()
      if (owner?.grant === grant) await close(owner)
    },
    async pause(peer: Peer, token: string) {
      const grant = authorize(peer, token)
      if (!owner || owner.grant !== grant) throw Error("Not recording")
      await close(owner)
      authorize(peer, token)
    },
    check(peer: Peer, token: string) { authorize(peer, token) },
    async dispose() {
      disposed = true
      clearTimeout(timer)
      grants.clear()
      if (owner) await close(owner)
    },
  }
}
