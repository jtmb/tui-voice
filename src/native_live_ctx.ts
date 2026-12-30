// Live conversation backed by the server plugin context on Desktop 2.6.
// The native source installation used the server's own HTTP listener; a
// plugin server half has the generated client domains and event stream.
import { createOpenCodeLiveAdapter, LiveAdapterError, liveCommittedModel, liveMessageID } from "../opencode_live.ts"
import type { LiveDependencies, LiveConversationController } from "../live_controller.ts"

type ContextLike = {
  readonly session?: any
  readonly provider?: any
  readonly model?: any
  readonly event?: { subscribe?: (options?: any) => AsyncIterable<any> }
}

type Identity = { eventID?: string; sequence?: number }
type Receipt = { id: string; sessionID: string }

const record = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === "object" && !Array.isArray(value)

function bare(value: unknown) {
  return record(value) && "data" in value ? value.data : value
}

function eventIdentity(event: Record<string, any>): Identity {
  const durable = record(event.durable) ? event.durable : undefined
  return {
    ...(typeof event.id === "string" ? { eventID: event.id } : {}),
    ...(durable && typeof durable.seq === "number" ? { sequence: durable.seq } : {}),
  }
}

// Only a genuine missing-message response proves the message is absent from
// history. A transport or server failure leaves the answer unknown.
function missingMessage(error: unknown): boolean {
  if (!record(error)) return false
  const tag = error._tag ?? error.data?._tag
  if (tag === "MessageNotFoundError" || tag === "SessionNotFoundError") return true
  if (error.status === 404 || error.statusCode === 404) return true
  return record(error.cause) && error.cause.status === 404
}

// Plugin context methods may ignore the SDK request options and cannot be
// cancelled from the caller. Race the promise so an abort or timeout still
// releases the preflight instead of hanging Live.
function guarded<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? Error("Aborted"))
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason ?? Error("Aborted"))
    signal.addEventListener("abort", abort, { once: true })
    promise.then(
      value => { signal.removeEventListener("abort", abort); resolve(value) },
      error => { signal.removeEventListener("abort", abort); reject(error) },
    )
  })
}

function within(ms: number, signal?: AbortSignal): AbortSignal {
  const timer = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, timer]) : timer
}

// session.get carries the same busy/idle timestamps the server uses to decide
// whether a session is running. Absent busy or busy <= idle means not busy;
// an unreadable time block is unknown, never idle.
function sessionBusy(info: unknown): boolean | undefined {
  const time = record(info) && record(info.time) ? info.time : undefined
  if (!time || typeof time !== "object") return undefined
  const busy = time.busy
  const idle = time.idle
  if (busy === undefined) return idle === undefined || typeof idle === "number" ? false : undefined
  if (typeof busy !== "number") return undefined
  if (idle === undefined) return true
  if (typeof idle !== "number") return undefined
  return busy > idle
}

// Every refusal says why. The channel passes these words to the window, so a
// press on Live never ends in a bare "Live stopped".
function refuse(code: string, message: string): never { throw new LiveAdapterError(code, message) }

/** Mirror the native Live preflight and prompt checks through the plugin ctx. */
export function nativeLiveContext(ctx: ContextLike) {
  const sessionApi = ctx.session
  const providerApi = ctx.provider
  const modelApi = ctx.model
  const subscribe = ctx.event?.subscribe
  const canLive = typeof sessionApi?.get === "function" && typeof sessionApi?.prompt === "function" &&
    typeof providerApi?.get === "function" && typeof modelApi?.list === "function" &&
    typeof subscribe === "function"
  if (!canLive) return undefined
  return async (sessionID: string, directory: string, lifetime: AbortSignal, composer: unknown): Promise<
    (LiveDependencies & { attach?(controller: LiveConversationController): void; steersWhileBusy?: true }) | undefined
  > => {
    if (!/^ses_[a-zA-Z0-9_-]+$/.test(sessionID) || !directory) return
    let busy: boolean | undefined
    let controller: LiveConversationController | undefined
    let stopped = false
    let minted: string | undefined
    // Every acknowledged Live turn stays owned until it is reconciled: in a working chat several can wait at once,
    // and End must withdraw each of them, not only the latest (card my41zycr-cx-olykqd). Bounded, oldest first.
    const admitted = new Set<string>()
    // Dispatch permits a read, not withdrawal. Only a receipt or exact evidence grants ownership.
    const dispatched = new Set<string>()
    const own = (id: string) => {
      dispatched.delete(id)
      admitted.add(id)
      for (const old of admitted) { if (admitted.size <= 64) break; admitted.delete(old) }
    }
    const delivered = new Map<string, Identity>()
    const cancelled = new Set<string>()
    // Accepted without waking the chat, and not yet read by it.
    const parked = new Map<string, string>()
    let interruptions = 0

    function observe(value: unknown) {
      const state = sessionBusy(bare(value))
      if (state !== undefined) busy = state
      return state
    }

    function readSignal(signal?: AbortSignal, ms = 8000): AbortSignal {
      const parts = [lifetime, AbortSignal.timeout(ms)]
      if (signal && signal !== lifetime) parts.push(signal)
      return parts.length === 1 ? parts[0] : AbortSignal.any(parts)
    }

    async function readSession(signal?: AbortSignal) {
      const scope = readSignal(signal)
      return await guarded(sessionApi.get({ sessionID }, { signal: scope }), scope)
    }

    const info = bare(await readSession())
    if (!record(info) || info.id !== sessionID || !record(info.location) ||
        info.location.directory !== directory || info.location.workspaceID)
      refuse("session-unavailable", "Live works in chats of this computer's own server. Open one, then try again.")
    if (record(info.time) && info.time.archived != null)
      refuse("session-unavailable", "This chat is archived. Restore it, or open another chat for Live.")
    observe(info)
    const committed = liveCommittedModel(info.model)
    const pin = liveCommittedModel(composer)
    if (!pin) refuse("model-unavailable", "Choose a model for this chat, then start Live again.")
    if (!committed || JSON.stringify(pin) !== JSON.stringify(committed))
      refuse("model-changed", "This chat last used another model than the one in the message box. Send one message with the new model, then start Live.")

    async function activeMap() {
      if (typeof sessionApi.active !== "function") return undefined
      const result = await sessionApi.active()
      const map = record(result) && "data" in result ? result.data : result
      return record(map) ? map : undefined
    }

    // A working chat is a normal place to start Live and to speak: its runner
    // reads a steer at the next step (owner decision, 2026-12-06). Only a state
    // that cannot be read refuses, because it never proves anything.
    const unreadable = () => new LiveAdapterError("status-unavailable",
      "OpenCode could not say whether this chat is working, so nothing was sent. Try again.")
    async function refreshBusy(): Promise<boolean> {
      if (lifetime.aborted) throw Error("Live conversation was stopped before the message was sent.")
      if (typeof sessionApi.active === "function") {
        let map: Record<string, any> | undefined
        try { map = await activeMap() } catch { throw unreadable() }
        if (map !== undefined) {
          if (Object.values(map).some((item: any) => item?.type !== "running")) throw unreadable()
          return busy = Object.prototype.hasOwnProperty.call(map, sessionID)
        }
      }
      // Stock 2.6 has no session.active map. The session's own busy/idle
      // markers are a fresh, server-written answer.
      let fresh
      try { fresh = await readSession() } catch { throw unreadable() }
      const state = sessionBusy(bare(fresh))
      if (state === undefined) throw unreadable()
      return busy = state
    }

    // A turn sent while the chat worked asks for no wake. If the reply ends
    // before reading it, nothing would ever run it. The server takes the same
    // message ID again without adding a second message: it returns the first
    // one, waiting or already read, and only wakes the chat (OpenCode 2.6.6,
    // core/src/session/session.ts and its session-owned test). So repeat that
    // exact turn once with a wake. Never after a Stop this side has heard of:
    // that is the user's decision.
    async function wakeParked() {
      const before = interruptions
      for (let attempt = 0; attempt < 4 && parked.size; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 250))
        if (stopped || lifetime.aborted || interruptions !== before) return
        let working: boolean
        try { working = await refreshBusy() } catch { continue }
        if (stopped || lifetime.aborted || interruptions !== before) return
        if (working) continue
        for (const [id, text] of [...parked]) {
          if (stopped || lifetime.aborted || interruptions !== before) return
          if (!parked.delete(id)) continue
          try { await sessionApi.prompt({ sessionID, id, text, delivery: "steer", resume: true }) }
          catch { /* It stays accepted; End still reports a turn nobody read. */ }
        }
      }
    }

    async function pendingStatus(id: string, signal?: AbortSignal): Promise<boolean | undefined> {
      if (typeof sessionApi.inbox?.list !== "function") return undefined
      try {
        const scope = signal ?? within(3000)
        const result = await guarded(sessionApi.inbox.list({ sessionID }, { signal: scope }), scope)
        const items = Array.isArray(result) ? result : record(result) && Array.isArray(result.data) ? result.data : undefined
        if (!items) return undefined
        const match = items.find((item: any) => item?.id === id)
        if (match && match.sessionID !== undefined && match.sessionID !== sessionID) return undefined
        return !!match
      } catch { return undefined }
    }

    async function deliveredInHistory(id: string, signal: AbortSignal): Promise<boolean | undefined> {
      if (typeof sessionApi.message?.get !== "function") return undefined
      try {
        const result = await guarded(sessionApi.message.get({ sessionID, messageID: id }, { signal }), signal)
        const item = bare(result)
        if (record(item) && item.sessionID !== undefined && item.sessionID !== sessionID) return undefined
        return record(item) && item.type === "user" && item.id === id ? true : undefined
      } catch (error) {
        return missingMessage(error) ? false : undefined
      }
    }

    async function consumeEvents() {
      try {
        const stream = subscribe.call(ctx.event, {
          types: [
            "session.inbox.delivered", "session.inbox.enqueued", "session.inbox.cancelled",
            "session.execution.started", "session.execution.succeeded", "session.execution.failed",
            "session.execution.interrupted", "session.status",
          ],
          signal: lifetime,
        })
        for await (const raw of stream) {
          if (stopped || lifetime.aborted) break
          if (!record(raw)) continue
          const data = record(raw.data) ? raw.data : {}
          if (typeof data.sessionID === "string" && data.sessionID !== sessionID) continue
          if (raw.type === "session.status") {
            const status = record(data.status) ? data.status.type : undefined
            if (status === "idle") busy = false
            else if (status === "busy" || status === "retry") busy = true
            continue
          }
          if (raw.type === "session.execution.started") busy = true
          if (raw.type === "session.execution.succeeded" || raw.type === "session.execution.failed" ||
              raw.type === "session.execution.interrupted") busy = false
          const identity = eventIdentity(raw)
          if (raw.type === "session.execution.interrupted") { interruptions++; parked.clear() }
          if (raw.type === "session.inbox.delivered" && typeof data.inboxID === "string") {
            parked.delete(data.inboxID)
            delivered.set(data.inboxID, identity)
            try { controller?.inboxDelivered({ inboxID: data.inboxID, ...identity }) } catch {}
          } else if (raw.type === "session.inbox.cancelled" && typeof data.inboxID === "string") {
            parked.delete(data.inboxID)
            cancelled.add(data.inboxID)
            try { controller?.inboxCancelled({ inboxID: data.inboxID, ...identity }) } catch {}
          } else if (raw.type === "session.inbox.enqueued" && typeof data.inboxID === "string") {
            try { controller?.inboxEnqueued({ inboxID: data.inboxID }) } catch {}
          } else if (raw.type === "session.execution.started") {
            try { controller?.executionStarted(identity) } catch {}
          } else if (raw.type === "session.execution.succeeded") {
            try { controller?.executionEnded({ outcome: "succeeded", ...identity }) } catch {}
            void wakeParked()
          } else if (raw.type === "session.execution.failed") {
            const error = data.error
            const reason = typeof error === "string" ? error :
              record(error) && typeof error.message === "string" ? error.message : undefined
            try { controller?.executionEnded({ outcome: "failed", ...(reason ? { reason } : {}), ...identity }) } catch {}
          } else if (raw.type === "session.execution.interrupted") {
            const reason = typeof data.reason === "string" ? data.reason : undefined
            try { controller?.executionEnded({ outcome: "interrupted", ...(reason ? { reason } : {}), ...identity }) } catch {}
          }
        }
      } catch { /* the capture lifetime ends the event stream */ }
    }

    await refreshBusy()
    const client = {
      session: {
        get: async (input: any, options?: any) => {
          const scope = readSignal(options?.signal)
          const value = await guarded(sessionApi.get(input, { ...(options || {}), signal: scope }), scope)
          observe(value)
          return value
        },
        prompt: async (input: any, options?: any) => {
          // Once dispatched, keep the acknowledgement even if capture ends.
          const scope = within(15000, options?.signal)
          if (input.sessionID === sessionID && typeof input.id === "string" && !scope.aborted) {
            dispatched.add(input.id)
            for (const old of dispatched) { if (dispatched.size <= 64) break; dispatched.delete(old) }
          }
          return await guarded(sessionApi.prompt(input, { ...(options || {}), signal: scope }), scope)
        },
        switchModel: () => { throw Error("Live never changes the model") },
        inbox: {
          list: typeof sessionApi.inbox?.list === "function"
            ? async (input: any, options?: any) => {
                const scope = within(3000, options?.signal)
                return await guarded(sessionApi.inbox.list(input, { ...(options || {}), signal: scope }), scope)
              }
            : undefined,
          cancel: typeof sessionApi.inbox?.cancel === "function"
            ? async (input: any, options?: any) => {
                const scope = within(5000, options?.signal)
                return await guarded(sessionApi.inbox.cancel(input, { ...(options || {}), signal: scope }), scope)
              }
            : undefined,
        },
        message: {
          get: typeof sessionApi.message?.get === "function"
            ? async (input: any, options?: any) => {
                const scope = within(5000, options?.signal)
                return await guarded(sessionApi.message.get(input, { ...(options || {}), signal: scope }), scope)
              }
            : undefined,
        },
        instructions: sessionApi.instructions,
      },
      provider: {
        get: async ({ providerID, location }: any, options?: any) => {
          const scope = readSignal(options?.signal)
          const value = await guarded(providerApi.get({ providerID, ...(location ? { location } : {}) },
            { ...(options || {}), signal: scope }), scope)
          return record(value) && "data" in value ? value : { data: value }
        },
      },
      model: {
        list: async ({ location }: any, options?: any) => {
          const scope = readSignal(options?.signal)
          const value = await guarded(modelApi.list({ location }, { ...(options || {}), signal: scope }), scope)
          return Array.isArray(value) ? { data: value } : value
        },
      },
    }
    const adapter = createOpenCodeLiveAdapter({
      ui: {
        router: { current: () => lifetime.aborted ? null : { type: "session", sessionID } },
        model: { current: () => pin },
      },
      data: {
        session: { status: () => lifetime.aborted ? undefined : busy === undefined ? undefined : busy ? "running" : "idle" },
      },
      client,
    } as any, { delivery: "steer", requireCommittedModel: () => true, startWhileBusy: true,
      beforeDispatch: async () => { await refreshBusy() } })
    const snapshot = await adapter.snapshot(sessionID, { signal: lifetime })
    await refreshBusy()
    void consumeEvents()
    const onAbort = () => { stopped = true }
    lifetime.addEventListener("abort", onAbort, { once: true })

    async function cancelPending(id: string, signal?: AbortSignal): Promise<"cancelled" | "gone" | "unknown"> {
      if (!admitted.has(id)) return "unknown"
      if (delivered.has(id)) return "gone"
      if (cancelled.has(id)) return "cancelled"
      const cleanup = within(5000, signal)
      try {
        const waiting = await pendingStatus(id, cleanup)
        if (waiting === false) return "gone"
        if (waiting !== true || typeof sessionApi.inbox?.cancel !== "function") return "unknown"
        await guarded(sessionApi.inbox.cancel({ sessionID, inboxID: id }, { signal: cleanup }), cleanup)
        admitted.delete(id)
        if (delivered.has(id)) return "gone"
        if (cancelled.has(id)) return "cancelled"
        const still = await pendingStatus(id, cleanup)
        if (still === true) return "unknown"
        if (still === false) {
          const inHistory = await deliveredInHistory(id, cleanup)
          if (inHistory === true) return "gone"
          if (inHistory === false) return "cancelled"
          await new Promise(resolve => setTimeout(resolve, 50))
          if (delivered.has(id)) return "gone"
          if (cancelled.has(id)) return "cancelled"
          return "unknown"
        }
        return "unknown"
      } catch { return "unknown" }
    }

    return {
      steersWhileBusy: true,
      attach(value) { controller = value },
      newInboxID() { return minted = liveMessageID() },
      chatBusy() { return busy },
      async isPending(id) {
        if (!admitted.has(id)) return undefined
        if (delivered.has(id) || cancelled.has(id)) return false
        try { return await pendingStatus(id, within(3000)) } catch { return undefined }
      },
      async readAdmission(id, signal) {
        if (!admitted.has(id) && !dispatched.has(id)) return "unknown"
        if (delivered.has(id)) return "delivered"
        const scope = within(3000, signal)
        try {
          const pending = await pendingStatus(id, scope)
          if (pending === true) {
            if (scope.aborted || (!admitted.has(id) && !dispatched.has(id))) return "unknown"
            own(id)
            return "pending"
          }
          if (pending !== false) return "unknown"
          const inHistory = await deliveredInHistory(id, scope)
          return inHistory === true ? "delivered" : "unknown"
        } catch { return "unknown" }
      },
      cancelPending,
      async prompt(text, options) {
        const id = options?.id ?? liveMessageID()
        if (options?.id !== undefined && id !== minted) throw Error("Unowned Live turn")
        minted = undefined
        const early = options?.early
        const before = interruptions
        const receipt = bare(await adapter.prompt(snapshot, text, { id,
          signal: early ? AbortSignal.any([lifetime, early.signal]) : lifetime, ...(early ? { early } : {}) })) as Partial<Receipt> | undefined
        const actual = typeof receipt?.id === "string" ? receipt.id : id
        dispatched.delete(id)
        if (receipt?.sessionID !== undefined && receipt.sessionID !== sessionID) throw Error("Live destination changed")
        own(actual)
        if (early && !delivered.has(actual) && !cancelled.has(actual) && interruptions === before) {
          parked.set(actual, text)
          void wakeParked()
        }
        return { id: actual, sessionID }
      },
      async speak() { throw Error("Desktop timeline owns playback") },
      stopSpeech() {},
    }
  }
}
