import { createOpenCodeLiveAdapter, liveCommittedModel, liveMessageID } from "../opencode_live.ts"
import type { LiveDependencies, LiveConversationController } from "../live_controller.ts"
import { setTimeout as delay } from "node:timers/promises"

export type NativeConversation = LiveDependencies & { attach?(controller: LiveConversationController): void
  /** Spoken turns may be sent while the chat works. */ steersWhileBusy?: true }

export function localTransport(address: URL, authorization: string): NativeCall {
  const origin = address.origin
  if (address.protocol !== "http:" || !["127.0.0.1","[::1]"].includes(address.hostname) || !authorization)
    throw Error("Expected authenticated native loopback listener")
  return (path, signal, body, method) => {
    const target = new URL(path, origin)
    if (target.origin !== origin || !/^\/api\/(session\/|provider\/|model$)/.test(target.pathname))
      throw Error("Unexpected native route")
    if (method && (body || !/^\/api\/session\/ses_[\w-]+\/inbox\/msg_[a-zA-Z0-9]{26}$/.test(path)))
      throw Error("Unexpected withdrawal route")
    return fetch(target, {method:method ?? (body ? "POST" : "GET"), signal, redirect:"error",
      headers:{authorization,"content-type":"application/json"}, body:JSON.stringify(body)})
  }
}

// The listener supplies a single authenticated local transport. Never derive
// its authority from a panel message or the external tunnel origin.
export type NativeCall = (path: string, signal: AbortSignal, body?: object, method?: "DELETE") => Promise<Response>

export function nativeLive(call: NativeCall) {
  return async (sessionID: string, directory: string, lifetime: AbortSignal, composer: unknown): Promise<NativeConversation | undefined> => {
    if (!/^ses_[a-zA-Z0-9_-]+$/.test(sessionID) || !directory) return
    const path = `/api/session/${sessionID}`
    const query = "?" + new URLSearchParams({"location[directory]": directory})
    async function read(route: string, waitForCatalog = false) {
      const signal = AbortSignal.any([lifetime, AbortSignal.timeout(8000)])
      let response = await call(route, signal)
      // A rebuilt location can publish its provider after reload returns.
      // Only repeat the initial catalog GET, never a prompt or a Live turn.
      for (let i=0; waitForCatalog && response.status === 404 && i<20; i++) {
        await response.body?.cancel()
        await delay(250,undefined,{signal})
        response = await call(route,signal)
      }
      if (!response.ok) throw Error("Native Live preflight failed")
      return await response.json() as {data: any; cursor?: {next?: string | null}}
    }
    let state: "idle" | undefined
    async function idle() {
      state = undefined
      const {data} = await read("/api/session/active")
      if (!data || typeof data !== "object" || Array.isArray(data) || Object.hasOwn(data, sessionID) ||
          Object.values(data).some((item: any) => item?.type !== "running"))
        throw Error("Chat not confirmed idle")
      lifetime.throwIfAborted()
      state = "idle"
    }
    const get = async () => {
      const result = await read(path)
      if (result.data?.id !== sessionID || result.data.location?.directory !== directory ||
          result.data.location.workspaceID || result.data.time?.archived != null)
        throw Error("Live destination changed")
      return result
    }
    const selected = liveCommittedModel((await get()).data.model)
    const pinModel = liveCommittedModel(composer)
    if (!pinModel || JSON.stringify(pinModel) !== JSON.stringify(selected)) return
    if (!selected || !/^[\w.-]+$/.test(selected.providerID) || /^\.+$/.test(selected.providerID)) return
    await idle()
    const providerRoute = `/api/provider/${selected.providerID}${query}`
    // The adapter normally reads both in parallel. A cold model list can
    // be empty until the provider is published, so sequence the first pair.
    let initialProvider: Awaited<ReturnType<typeof read>> | undefined = await read(providerRoute,true)
    const adapter = createOpenCodeLiveAdapter({
      ui: { router: { current: () => lifetime.aborted ? null : {type:"session", sessionID} },
        model: { current: () => selected } },
      data: {session: {status: () => lifetime.aborted ? undefined : state}},
      client: {
        provider: {get: async () => initialProvider ?? read(providerRoute)},
        model: {list: () => read(`/api/model${query}`)},
        session: {
          get,
          switchModel() { throw Error("Live never changes the model") },
          async prompt({sessionID: target, ...body}: {sessionID:string; id:string; delivery:string}) {
            if (target !== sessionID || !body.id || body.delivery !== "steer") throw Error("Invalid Live turn")
            lifetime.throwIfAborted()
            // Once dispatched, keep the acknowledgement even if capture ends.
            const response = await call(path + "/prompt", AbortSignal.timeout(15000), body)
            if (!response.ok) throw Error("Admission not confirmed")
            return response.json()
          },
        },
      },
    }, {delivery:"steer", requireCommittedModel: () => true, beforeDispatch: idle})
    const pin = await adapter.snapshot(sessionID)
    initialProvider = undefined
    await idle()
    let controller: LiveConversationController | undefined
    // One serial controller per binding. End aborts capture, not reconciliation.
    let minted: string | undefined
    // Every acknowledged Live turn stays owned until it is reconciled: in a working chat several can wait at once,
    // and End must withdraw each of them, not only the latest (card my41zycr-cx-olykqd). Bounded, oldest first.
    const admitted = new Set<string>()
    const own = (id: string) => {
      admitted.add(id)
      for (const old of admitted) { if (admitted.size <= 64) break; admitted.delete(old) }
    }
    async function pending(id: string, signal: AbortSignal) {
      const response = await call(path + "/inbox", signal)
      if (!response.ok) return undefined
      const {data} = await response.json()
      if (!Array.isArray(data) || data.some(item => typeof item?.id !== "string")) return undefined
      const matches = data.filter(item => item.id === id)
      if (!matches.length) return false
      return matches.length === 1 && matches[0].type === "user" &&
        matches[0].sessionID === sessionID ? true : undefined
    }
    async function follow(id: string) {
      const deadline = Date.now() + 180000
      while (!lifetime.aborted && controller) {
        if (Date.now() >= deadline) throw Error("Live completion not confirmed")
        await delay(500, undefined, {signal:lifetime})
        const seen = new Set<string>()
        let cursor = ""
        let end: {outcome:any; reason?:any} | undefined
        // Newest first: retain only the idle boundary nearest the exact turn,
        // even when that boundary and the user message span different pages.
        scan: while (true) {
          // v2 carries the order in its cursor and rejects both together.
          const page = await read(path + "/message?" + (cursor
            ? "limit=32&cursor=" + encodeURIComponent(cursor)
            : "order=desc&limit=32"))
          lifetime.throwIfAborted()
          if (!Array.isArray(page.data)) throw Error("Unknown native history")
          for (const item of page.data) {
            if (item.type === "idle") end = item
            if (item.type !== "user" || item.id !== id) continue
            controller.inboxDelivered({inboxID:id})
            if (!end) break scan
            if (!["succeeded","failed","interrupted"].includes(end.outcome)) throw Error("Unknown outcome")
            controller.executionEnded({outcome:end.outcome, reason:end.reason})
            return
          }
          const next = page.cursor?.next
          if (!next) break
          if (typeof next !== "string" || next.length > 4096 || seen.has(next) ||
              seen.size >= 31 || Date.now() >= deadline) throw Error("Unconfirmed history boundary")
          seen.add(next)
          cursor = next
        }
      }
    }
    return {
      attach(value) { controller = value },
      newInboxID() { return minted = liveMessageID() },
      async isPending(id) {
        if (!admitted.has(id)) return undefined
        return pending(id, AbortSignal.timeout(3000)).catch(() => undefined)
      },
      async cancelPending(id, signal) {
        if (!admitted.has(id)) return "unknown"
        admitted.delete(id)
        const deadline = AbortSignal.timeout(5000)
        const cleanup = signal ? AbortSignal.any([signal, deadline]) : deadline
        try {
          const waiting = await pending(id, cleanup)
          if (waiting !== true) return waiting === false ? "gone" : "unknown"
          const result = await call(`${path}/inbox/${id}`, cleanup, undefined, "DELETE")
          // v2 also returns 204 when delivery wins the cancellation race.
          if (result.status !== 204 || await pending(id, cleanup) !== false) return "unknown"
          const history = await call(`${path}/message/${id}`, cleanup)
          if (history.status === 404) return "cancelled"
          if (!history.ok) return "unknown"
          const {data} = await history.json()
          return data?.type === "user" && data.id === id ? "gone" : "unknown"
        } catch { return "unknown" }
      },
      async prompt(text, options) {
        const id = options?.id ?? liveMessageID()
        if (options?.id !== undefined && id !== minted) throw Error("Unowned Live turn")
        minted = undefined
        const receipt = await adapter.prompt(pin, text, {id, signal:lifetime})
        own(receipt.id)
        void follow(receipt.id).catch(() => {
          if (!lifetime.aborted) controller?.executionEnded({outcome:"failed"})
        })
        return receipt
      },
      async speak() { throw Error("Desktop timeline owns playback") },
      stopSpeech() {}, // desktopChannel signals the owning player
    }
  }
}
