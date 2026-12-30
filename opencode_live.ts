/**
 * Narrow OpenCode v2 bridge for Live conversation. Dictation does not use this.
 *
 * API contracts verified against the upstream generated client and TUI context:
 * https://github.com/anomalyco/opencode/blob/dev/packages/client/src/promise/generated/types.ts
 * https://github.com/anomalyco/opencode/blob/dev/packages/plugin/src/tui/context.ts
 * https://github.com/anomalyco/opencode/blob/dev/packages/schema/src/session-event.ts
 *
 * The endpoint classification describes the configured model destination.
 * Speech stays local (microphone, Whisper, Kokoro); the conversation model may
 * be local or cloud. A local server or an OpenCode request hook can itself
 * proxy elsewhere; a TUI plugin cannot prove the destination of that server's
 * eventual network requests.
 */

export type LiveModelSelection = {
  providerID: string
  modelID: string
  variant?: string
}

export type LiveSessionSnapshot = {
  sessionID: string
  model: LiveModelSelection
  location: {directory: string}
  /** True when finalized turns and replies leave this machine. */
  cloud: boolean
  /** The normalized effective baseURL; absent means the provider default. */
  baseURL?: string
}

export type LiveEndpoint = {
  cloud: boolean
  baseURL?: string
}

export type LiveEvent = {
  sessionID: string
  eventID?: string
  created?: number
  sequence?: number
}

export type LiveStepEvent = LiveEvent & {assistantMessageID: string}
export type LiveTextEvent = LiveStepEvent & {ordinal: number}
export type LiveTextDeltaEvent = LiveTextEvent & {delta: string}
export type LiveTextEndedEvent = LiveTextEvent & {text: string}
export type LiveExecutionEndedEvent = LiveEvent & {
  outcome: "succeeded" | "interrupted" | "failed"
  reason?: string
}
export type LiveErrorEvent = LiveEvent & {assistantMessageID?: string; error: unknown; message: string}

export type LiveInboxEvent = LiveEvent & {inboxID: string}

export type LiveEventHandlers = {
  /** The server accepted this message durably; it is not the reply's owner yet. */
  onInboxEnqueued?: (event: LiveInboxEvent) => void
  /** The server delivered this pending message: its reply is the one that follows. */
  onInboxDelivered?: (event: LiveInboxEvent) => void
  /** This pending message was cancelled (by anyone) before it was delivered. */
  onInboxCancelled?: (event: LiveInboxEvent) => void
  onStepStarted?: (event: LiveStepEvent) => void
  onStepEnded?: (event: LiveStepEvent & {finish: string}) => void
  onTextStarted?: (event: LiveTextEvent) => void
  onTextDelta?: (event: LiveTextDeltaEvent) => void
  onTextEnded?: (event: LiveTextEndedEvent) => void
  onExecutionStarted?: (event: LiveEvent) => void
  onExecutionEnded?: (event: LiveExecutionEndedEvent) => void
  onError?: (event: LiveErrorEvent) => void
}

/**
 * A fresh inbox/message id in the server's own format ("msg_" plus a
 * time-ordered 12-hex prefix and 14 random base62 characters, as
 * @opencode/schema's Identifier.ascending produces). Live mints one before it
 * sends a spoken turn, so it can recognise exactly its own message in the
 * inbox and in delivery events, even if the acknowledgement is lost.
 */
const ID_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
let lastIdTime = 0
let idCounter = 0
export function liveMessageID(now = Date.now()): string {
  if (now !== lastIdTime) { lastIdTime = now; idCounter = 0 }
  idCounter++
  const value = BigInt(now) * 0x1000n + BigInt(idCounter)
  let time = ""
  for (let index = 0; index < 6; index++) {
    time += Number((value >> BigInt(40 - 8 * index)) & 0xffn).toString(16).padStart(2, "0")
  }
  const bytes = crypto.getRandomValues(new Uint8Array(14))
  return "msg_" + time + Array.from(bytes, byte => ID_CHARS[byte % 62]).join("")
}

export class LiveAdapterError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = "LiveAdapterError"
    this.code = code
  }
}

// Only a genuine missing-message answer proves a message is absent from
// history; Desktop's native path (src/native_live_ctx.ts) uses the same test.
function missingMessage(error: any): boolean {
  if (!error || typeof error !== "object") return false
  const tag = error._tag ?? error.data?._tag
  if (tag === "MessageNotFoundError") return true
  if (error.status === 404 || error.statusCode === 404) return true
  return error.cause?.status === 404
}

function fail(code: string, message: string): never {
  throw new LiveAdapterError(code, message)
}

function selectedModel(context: any): LiveModelSelection {
  const selected = context.ui?.model?.current?.()
  if (!selected?.providerID || !selected?.modelID) {
    fail("model-unavailable", "Select a model in OpenCode before starting Live conversation. This mode requires the OpenCode v2 model API.")
  }
  return {
    providerID: selected.providerID,
    modelID: selected.modelID,
    ...(selected.variant && selected.variant !== "default" ? {variant: selected.variant} : {}),
  }
}

function sameModel(a: LiveModelSelection, b: LiveModelSelection): boolean {
  return a.providerID === b.providerID && a.modelID === b.modelID && a.variant === b.variant
}

/** `SessionInfo.model` uses `id`; the composer's selection uses `modelID`. */
export function liveCommittedModel(value: unknown): LiveModelSelection | undefined {
  const model = value as {providerID?: unknown; id?: unknown; variant?: unknown} | undefined
  if (typeof model?.providerID !== "string" || typeof model.id !== "string") return undefined
  const variant = typeof model.variant === "string" && model.variant && model.variant !== "default" ? model.variant : undefined
  return {providerID: model.providerID, modelID: model.id, ...(variant ? {variant} : {})}
}

/**
 * Classify the effective model endpoint. Missing or public/remote endpoints are
 * accepted as cloud so the selected model can be used; loopback is local, and
 * RFC1918/ULA addresses count as local only behind the documented opt-in. A
 * value which is not an explicit http(s) URL is still refused.
 */
export function liveEndpoint(value: unknown, allowPrivateNetwork = false): LiveEndpoint {
  if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
    return {cloud: true}
  }
  if (typeof value !== "string" || /\$\{|\{env:/.test(value)) {
    fail("invalid-model-endpoint", "The selected model baseURL must be an explicit HTTP URL, not a template or environment reference.")
  }
  let endpoint: URL
  try { endpoint = new URL(value) } catch {
    return fail("invalid-model-endpoint", "The selected model baseURL is not a valid HTTP URL.")
  }
  if (!["http:", "https:"].includes(endpoint.protocol)) {
    fail("invalid-model-endpoint", "The selected model baseURL must use http or https.")
  }
  const host = endpoint.hostname.toLowerCase()
  const ipv4 = host.split(".").map(Number)
  const dotted = /^\d+\.\d+\.\d+\.\d+$/.test(host) && ipv4.every(n => n >= 0 && n <= 255)
  const loopback = host === "localhost" || host === "[::1]" || (dotted && ipv4[0] === 127)
  const privateAddress = allowPrivateNetwork && (
    (dotted && (ipv4[0] === 10 || (ipv4[0] === 172 && ipv4[1] >= 16 && ipv4[1] <= 31)
      || (ipv4[0] === 192 && ipv4[1] === 168)))
    || /^\[f[cd][0-9a-f]{2}:/.test(host)
  )
  return loopback || privateAddress
    ? {cloud: false, baseURL: endpoint.href}
    : {cloud: true, baseURL: endpoint.href}
}

function abortIfNeeded(signal?: AbortSignal) {
  if (signal?.aborted) {
    throw new LiveAdapterError("cancelled", "Live conversation was stopped before the message was sent.")
  }
}

function messageFor(error: unknown): string {
  if (typeof error === "string") return error
  const value = error as any
  return typeof value?.message === "string" ? value.message
    : typeof value?.data?.message === "string" ? value.data.message
      : "OpenCode could not complete the live response."
}

/**
 * Owner decisions 2026-12-07: while Live is on, the agent answers in speakable
 * sentences, and nothing extra appears in the chat. The note is one keyed
 * session instruction, put when Live starts and removed when it stops, so
 * spoken words are sent unchanged and no message carries an attachment.
 */
export const LIVE_SPOKEN_STYLE = "Live voice conversation is on: your replies are read aloud by a local voice. " +
  "Answer the way you would say it out loud: open with one short, direct sentence, then a few " +
  "natural, complete sentences with a warm, expressive tone. Use punctuation the way speech " +
  "sounds, including questions and exclamations where they are genuine. Avoid headings, " +
  "tables, bullet lists, code blocks, file paths and long identifiers unless asked for them; " +
  "describe them briefly instead. Keep it short unless asked for detail. This note is removed " +
  "when Live is turned off."

export const LIVE_SPOKEN_STYLE_KEY = "tui-voice-live-reply-style"

export function createOpenCodeLiveAdapter(context: any, options: {
  /** Native hosts without a synchronous execution store must refresh before dispatch. */
  beforeDispatch?: () => Promise<void>
  allowPrivateNetwork?: boolean
  /** Desktop steers at the next safe model step. Terminal Live keeps the queue. */
  delivery?: "queue" | "steer"
  /** Live may start in a chat that is working. Its state must still be readable. */
  startWhileBusy?: boolean
  /**
   * True when the OpenCode server that runs this chat is not on this machine.
   * Its model endpoint is then resolved on that server, so even a loopback
   * `baseURL` there means finalized turns leave this machine: always cloud.
   */
  remoteServer?: () => boolean
  /**
   * Desktop when its original chat is in the background. Verify the server's
   * committed model, rather than switching it to match a different composer.
   * The TUI and a foreground Desktop chat keep using the selected model.
   */
  requireCommittedModel?: () => boolean
  /** Cleanup may outlive the route, but never moves to a replacement connection. */
  admissionTransport?: () => boolean
} = {}) {
  function currentSession(): string | null {
    const route = context.ui?.router?.current?.()
    return route?.type === "session" && typeof route.sessionID === "string" ? route.sessionID : null
  }

  function assertCurrent(sessionID: string, model?: LiveModelSelection) {
    if (currentSession() !== sessionID) {
      fail("session-changed", "The active chat changed. Start Live conversation in the chat you want to use.")
    }
    if (model && !sameModel(selectedModel(context), model)) {
      fail("model-changed", "The selected model changed. Restart Live conversation to use the new model.")
    }
  }

  function status(sessionID: string): "idle" | "running" {
    const value = context.data?.session?.status?.(sessionID)
    if (value !== "idle" && value !== "running") {
      fail("status-unavailable", "OpenCode cannot report this chat's execution state. Live conversation was not started.")
    }
    return value
  }

  function assertIdle(sessionID: string) {
    if (status(sessionID) === "running" && !options.startWhileBusy) {
      fail("session-busy", "Wait for the current OpenCode response to finish before starting Live conversation.")
    }
  }

  function assertCommittedDestination(session: any, sessionID: string, model: LiveModelSelection, directory: string) {
    if (session?.id !== sessionID || session.time?.archived != null || session.location?.directory !== directory) {
      fail("session-unavailable", "Live could not verify its original chat. Unsent words stay in that chat's draft.")
    }
    const committed = liveCommittedModel(session.model)
    if (!committed || !sameModel(committed, model)) {
      fail("model-changed", "Live could not verify the model in its original chat. Unsent words stay in that chat's draft.")
    }
  }

  /**
   * Step timings of the turn being sent, written to the window's console
   * (Desktop's renderer.log) when the checks are slow or fail, so a turn
   * Live gives up on can be explained from the owner's own logs. Words and
   * IDs are never logged; only step names and milliseconds.
   */
  let trace: {start: number; steps: [string, number][]} | null = null
  const mark = (step: string) => { if (trace) trace.steps.push([step, Math.round(Date.now() - trace.start)]) }
  function report(outcome: string) {
    const current = trace
    trace = null
    if (!current) return
    const total = Math.round(Date.now() - current.start)
    if (outcome === "sent" && total < 1500) return
    try { (globalThis as any).console?.warn?.("tui-voice live preflight", JSON.stringify({outcome, total, steps: current.steps})) } catch {}
  }

  async function inspect(sessionID: string, signal?: AbortSignal) {
    abortIfNeeded(signal)
    assertCurrent(sessionID)
    const model = selectedModel(context)
    if (!context.client?.session?.prompt
        || !context.client?.session?.switchModel || !context.client?.session?.get
        || !context.client?.provider?.get || !context.client?.model?.list) {
      fail("unsupported-host", "Live conversation requires OpenCode v2 prompt, model and provider APIs.")
    }
    const result = await context.client.session.get({sessionID}, {signal})
    mark("session.get")
    abortIfNeeded(signal)
    assertCurrent(sessionID, model)
    // Current clients return SessionInfo directly. Some earlier v2 builds wrap it.
    const session = result?.data ?? result
    if (session?.id !== sessionID || typeof session?.location?.directory !== "string") {
      fail("session-unavailable", "OpenCode could not resolve the current chat and its model configuration.")
    }
    const location = {directory: session.location.directory}
    if (options.requireCommittedModel?.()) assertCommittedDestination(session, sessionID, model, location.directory)
    const [providerResult, modelsResult] = await Promise.all([
      context.client.provider.get({providerID: model.providerID, location}, {signal}).finally(() => mark("provider.get")),
      context.client.model.list({location}, {signal}).finally(() => mark("model.list")),
    ])
    abortIfNeeded(signal)
    assertCurrent(sessionID, model)
    const provider = providerResult?.data
    const catalog = Array.isArray(modelsResult?.data) ? modelsResult.data : []
    // The UI's modelID is the catalog id, which can differ from the provider API modelID.
    const definition = catalog.find((item: any) => item.providerID === model.providerID && item.id === model.modelID)
    if (provider?.id !== model.providerID || !definition || definition.enabled === false) {
      fail("model-unavailable", "The selected model is not available in this chat's location.")
    }
    const variant = model.variant ? definition.variants?.find((item: any) => item.id === model.variant) : undefined
    if (model.variant && !variant) {
      fail("variant-unavailable", "The selected model variant is no longer available. Choose a model variant before starting Live conversation.")
    }
    // This is the upstream ModelResolver precedence for endpoint settings.
    const settings = {...provider.settings, ...definition.settings, ...variant?.settings}
    const endpoint = liveEndpoint(settings.baseURL, options.allowPrivateNetwork)
    return {
      session,
      snapshot: {
        sessionID, model, location,
        cloud: endpoint.cloud || options.remoteServer?.() === true,
        ...(endpoint.baseURL ? {baseURL: endpoint.baseURL} : {}),
      } satisfies LiveSessionSnapshot,
    }
  }

  async function snapshot(sessionID = currentSession() ?? "", request: {signal?: AbortSignal} = {}): Promise<LiveSessionSnapshot> {
    abortIfNeeded(request.signal)
    assertCurrent(sessionID)
    assertIdle(sessionID)
    const checked = await inspect(sessionID, request.signal)
    assertIdle(sessionID)
    return checked.snapshot
  }

  async function prompt(expected: LiveSessionSnapshot, text: string, request: {
    signal?: AbortSignal; id?: string; early?: {park: boolean; onDispatch(): void}
  } = {}) {
    const value = text.trim()
    if (!value) fail("empty-turn", "There is no recognized speech to send.")
    trace = {start: Date.now(), steps: []}
    try {
      const sent = await sendTurn(expected, value, request)
      report("sent")
      return sent
    } catch (error) {
      report(request.signal?.aborted ? "aborted" : String((error as any)?.code ?? "error"))
      throw error
    }
  }

  async function sendTurn(expected: LiveSessionSnapshot, value: string, request: {
    signal?: AbortSignal; id?: string; early?: {park: boolean; onDispatch(): void}
  }) {
    abortIfNeeded(request.signal)
    assertCurrent(expected.sessionID, expected.model)
    const checked = await inspect(expected.sessionID, request.signal)
    mark("checked")
    if (!sameModel(expected.model, checked.snapshot.model)
        || expected.cloud !== checked.snapshot.cloud
        || expected.baseURL !== checked.snapshot.baseURL
        || expected.location.directory !== checked.snapshot.location.directory) {
      fail("model-changed", "The model or its endpoint changed. Restart Live conversation before sending another turn.")
    }
    const cannotSwitch = () => options.requireCommittedModel?.() || (request.early && (request.early.park || busy(expected.sessionID) !== false))
    if (request.early && (!request.id || options.admissionTransport?.() === false))
      fail("session-unavailable", "Live could not verify its original chat. Unsent words stay in that chat's draft.")
    if (cannotSwitch()) {
      // Model/catalog calls took time. Verify the original stored selection
      // again immediately before submitting, without changing it. A model
      // event can also abort the run while this read is in flight.
      const latest = await context.client.session.get({sessionID: expected.sessionID}, {signal: request.signal})
      mark("session.recheck")
      abortIfNeeded(request.signal)
      assertCurrent(expected.sessionID, expected.model)
      assertCommittedDestination(latest?.data ?? latest, expected.sessionID, expected.model, expected.location.directory)
    } else {
      const committed = liveCommittedModel(checked.session.model)
      const needsSelection = !committed || !sameModel(committed, expected.model)
      // A running manual response must never be redirected to another model.
      if (needsSelection) {
        assertIdle(expected.sessionID)
        await context.client.session.switchModel({
          sessionID: expected.sessionID,
          model: {
            id: expected.model.modelID,
            providerID: expected.model.providerID,
            ...(expected.model.variant ? {variant: expected.model.variant} : {}),
          },
        }, {signal: request.signal})
        // The selection was initiated in the original foreground chat.
        // If it left the screen while awaiting the acknowledgement, verify
        // the stored model before sending in the background.
        if (cannotSwitch()) {
          abortIfNeeded(request.signal)
          assertCurrent(expected.sessionID, expected.model)
          const latest = await context.client.session.get({sessionID: expected.sessionID}, {signal: request.signal})
          abortIfNeeded(request.signal)
          assertCurrent(expected.sessionID, expected.model)
          assertCommittedDestination(latest?.data ?? latest, expected.sessionID, expected.model, expected.location.directory)
        }
      }
    }
    abortIfNeeded(request.signal)
    assertCurrent(expected.sessionID, expected.model)
    if (request.early && options.admissionTransport?.() === false)
      fail("session-unavailable", "Live could not verify its original chat. Unsent words stay in that chat's draft.")
    if (options.beforeDispatch) {
      await options.beforeDispatch()
      abortIfNeeded(request.signal)
      assertCurrent(expected.sessionID, expected.model)
    }
    // Off aborts preflight, not the admission request. Once on the wire it may
    // succeed anyway, so keep accepting its receipt and reconcile by exact ID.
    let admitted: any
    try {
      mark("dispatch")
      request.early?.onDispatch()
      admitted = await context.client.session.prompt({
        sessionID: expected.sessionID,
        ...(request.id ? {id: request.id} : {}),
        text: value,
        delivery: options.delivery ?? "queue",
        // A turn captured behind running work is admitted now, never a wake
        // after the old execution (possibly a Stop) wins the network race.
        // The active runner can accept a steer at its next safe step without
        // a wake. An idle turn can still start work normally.
        resume: !request.early || (!request.early.park && busy(expected.sessionID) === false),
      })
    } catch (error) {
      // The server may have admitted the request before the connection failed.
      // The controller must look up that ID before deciding what it owns.
      fail("admission-uncertain", `OpenCode did not confirm the live message: ${messageFor(error)} Check this chat before repeating it.`)
    }
    const item = admitted?.data ?? admitted
    if (typeof item?.id !== "string" || item?.sessionID !== expected.sessionID) {
      // Do not retry an uncertain admission: it could submit the same speech twice.
      fail("admission-uncertain", "OpenCode did not confirm the live message. Check this chat before repeating it.")
    }
    // Live owns the id it minted, and only that id may ever be cancelled. An
    // acknowledgement for a different id means the server did not take Live's id,
    // so Live cannot tell which message is its own: refuse, and say to check.
    if (request.id && item.id !== request.id) {
      fail("admission-uncertain", "OpenCode acknowledged a different message than the one Live sent. Check this chat before repeating it.")
    }
    return {id: item.id as string, sessionID: item.sessionID as string}
  }

  /**
   * True while the chat is executing, whoever started it; false when it reads
   * idle; undefined when its state cannot be read. Unreadable is never idle.
   */
  function busy(sessionID: string): boolean | undefined {
    try { return status(sessionID) === "running" } catch { return undefined }
  }

  /**
   * Whether Live's own message is still pending in the chat's inbox: true while it
   * waits, false once it is not there (delivered, finished or cancelled), and
   * undefined when the inbox cannot be read. Read-only.
   */
  async function isPending(sessionID: string, id: string, signal?: AbortSignal): Promise<boolean | undefined> {
    const inbox = context.client?.session?.inbox
    if (!sessionID || !id || typeof inbox?.list !== "function") return undefined
    try {
      const result = await inbox.list({sessionID}, signal ? {signal} : undefined)
      const items = Array.isArray(result) ? result : result?.data
      return Array.isArray(items) ? items.some((item: any) => item?.id === id) : undefined
    } catch { return undefined }
  }

  const originalTransport = (signal?: AbortSignal) => !signal?.aborted && options.admissionTransport?.() !== false

  async function readAdmission(sessionID: string, id: string, signal?: AbortSignal): Promise<"pending" | "delivered" | "unknown"> {
    if (!originalTransport(signal) || !sessionID || !id) return "unknown"
    if (await isPending(sessionID, id, signal) === true && originalTransport(signal)) return "pending"
    if (!originalTransport(signal)) return "unknown"
    try {
      const result = await context.client?.session?.message?.get?.({sessionID, messageID: id}, signal ? {signal} : undefined)
      const message = result?.data ?? result
      if (message?.id === id && message.type === "user" && originalTransport(signal)) return "delivered"
    } catch { /* A missing history item does not prove the prompt was refused. */ }
    return "unknown"
  }

  /**
   * Cancel Live's own spoken message if it is still pending in the chat's inbox.
   * "cancelled": it was pending and is now removed. "gone": it is no longer
   * pending (delivered, finished or cancelled by someone else), so there is
   * nothing for Live to cancel. "unknown": the inbox cannot be read. Only the
   * id Live minted is ever cancelled, never a text match: another message with
   * the same words may belong to the user. Live never interrupts the chat; that
   * is the chat's own Stop control, because no call can stop one execution.
   */
  async function cancelPending(sessionID: string, id: string, signal?: AbortSignal): Promise<"cancelled" | "gone" | "unknown"> {
    if (!originalTransport(signal)) return "unknown"
    const inbox = context.client?.session?.inbox
    if (!sessionID || !id || typeof inbox?.list !== "function" || typeof inbox?.cancel !== "function") return "unknown"
    // null: the inbox could not be read; false: our message is not in it.
    const pending = async () => {
      const result = await inbox.list({sessionID}, signal ? {signal} : undefined)
      const items = Array.isArray(result) ? result : result?.data
      return Array.isArray(items) ? items.some((item: any) => item?.id === id) : null
    }
    if (options.admissionTransport) {
      // Desktop may have been connected when an acknowledgement arrived, then
      // lost that connection while we read the queue. Never cancel on its replacement.
      const initial = await isPending(sessionID, id, signal)
      if (!originalTransport(signal) || initial === undefined) return "unknown"
      if (!initial) return "gone"
    }
    try {
      await inbox.cancel({sessionID, inboxID: id}, signal ? {signal} : undefined)
    } catch (error) {
      // It may have been delivered between our decision and the cancel: look.
      if (!originalTransport(signal)) return "unknown"
      const stillPending = await pending()
      if (!originalTransport(signal)) return "unknown"
      if (stillPending === null) return "unknown"
      if (!stillPending && options.admissionTransport) {
        return await readAdmission(sessionID, id, signal) === "delivered" ? "gone" : "unknown"
      }
      if (!stillPending) return "gone"
      throw error
    }
    // A successful answer is not a withdrawal: the host also acknowledges a
    // cancel that lost the race with delivery. Only a message that has left the
    // inbox and is proven absent from history was withdrawn, so only then do
    // the words go back to the draft (card my41zvq3-cv-2erlew).
    if (!originalTransport(signal)) return "unknown"
    let listed: boolean | null
    try { listed = await pending() } catch { return "unknown" }
    if (!originalTransport(signal) || listed !== false) return "unknown"
    const delivered = await inHistory(sessionID, id, signal)
    if (!originalTransport(signal)) return "unknown"
    return delivered === false ? "cancelled" : delivered === true ? "gone" : "unknown"
  }

  /**
   * Whether the chat history holds Live's message as a user message: true when
   * it does, false only on a genuine missing-message answer, undefined when the
   * history cannot be read. A transport or server failure is never "absent".
   */
  async function inHistory(sessionID: string, id: string, signal?: AbortSignal): Promise<boolean | undefined> {
    const get = context.client?.session?.message?.get
    if (typeof get !== "function") return undefined
    try {
      const result = await get({sessionID, messageID: id}, signal ? {signal} : undefined)
      if (result?.error !== undefined || result?.response?.status === 404) {
        return missingMessage(result.error) || result?.response?.status === 404 ? false : undefined
      }
      const message = result?.data ?? result
      return message?.id === id && message.type === "user" ? true : undefined
    } catch (error) {
      return missingMessage(error) ? false : undefined
    }
  }


  function subscribe(sessionID: string, handlers: LiveEventHandlers): () => void {
    if (typeof context.data?.on !== "function") {
      fail("unsupported-host", "OpenCode cannot stream live response events.")
    }
    const stops: (() => void)[] = []
    const seen = new Set<string>()
    let closed = false
    function on(type: string, handler: (data: any, event: LiveEvent) => void) {
      stops.push(context.data.on(type, (incoming: any) => {
        if (closed || incoming?.data?.sessionID !== sessionID) return
        const id = typeof incoming.id === "string" ? incoming.id : undefined
        if (id && seen.has(id)) return
        if (id) {
          seen.add(id)
          if (seen.size > 1024) seen.delete(seen.values().next().value!)
        }
        handler(incoming.data, {
          sessionID,
          ...(id ? {eventID: id} : {}),
          ...(Number.isFinite(incoming.created) ? {created: incoming.created} : {}),
          ...(Number.isFinite(incoming.durable?.seq) ? {sequence: incoming.durable.seq} : {}),
        })
      }))
    }
    function identity(data: any, event: LiveEvent): LiveTextEvent | undefined {
      if (typeof data.assistantMessageID !== "string" || !Number.isInteger(data.ordinal) || data.ordinal < 0) return
      return {...event, assistantMessageID: data.assistantMessageID, ordinal: data.ordinal}
    }
    const close = () => {
      if (closed) return
      closed = true
      for (const stop of stops) stop()
      seen.clear()
    }
    try {
      // data.on is the live event stream; never subscribe by replaying message history.
      on("session.step.started", (data, event) => {
        if (typeof data.assistantMessageID === "string") handlers.onStepStarted?.({...event, assistantMessageID: data.assistantMessageID})
      })
      if (handlers.onStepEnded) on("session.step.ended", (data, event) => {
        if (typeof data.assistantMessageID === "string" && typeof data.finish === "string")
          handlers.onStepEnded?.({...event, assistantMessageID: data.assistantMessageID, finish: data.finish})
      })
      on("session.text.started", (data, event) => {
        const value = identity(data, event)
        if (value) handlers.onTextStarted?.(value)
      })
      on("session.text.delta", (data, event) => {
        const value = identity(data, event)
        if (value && typeof data.delta === "string") handlers.onTextDelta?.({...value, delta: data.delta})
      })
      on("session.text.ended", (data, event) => {
        const value = identity(data, event)
        if (value && typeof data.text === "string") handlers.onTextEnded?.({...value, text: data.text})
      })
      on("session.inbox.delivered", (data, event) => {
        if (typeof data.inboxID === "string") handlers.onInboxDelivered?.({...event, inboxID: data.inboxID})
      })
      if (handlers.onInboxEnqueued) on("session.inbox.enqueued", (data, event) => {
        if (typeof data.inboxID === "string" && data.item?.type === "user")
          handlers.onInboxEnqueued?.({...event, inboxID: data.inboxID})
      })
      on("session.inbox.cancelled", (data, event) => {
        if (typeof data.inboxID === "string") handlers.onInboxCancelled?.({...event, inboxID: data.inboxID})
      })
      on("session.execution.started", (_data, event) => handlers.onExecutionStarted?.(event))
      on("session.execution.succeeded", (_data, event) => handlers.onExecutionEnded?.({...event, outcome: "succeeded"}))
      on("session.execution.interrupted", (data, event) => handlers.onExecutionEnded?.({...event, outcome: "interrupted", reason: data.reason}))
      on("session.execution.failed", (data, event) => {
        handlers.onError?.({...event, error: data.error, message: messageFor(data.error)})
        handlers.onExecutionEnded?.({...event, outcome: "failed"})
      })
      on("session.step.failed", (data, event) => handlers.onError?.({
        ...event, assistantMessageID: data.assistantMessageID, error: data.error, message: messageFor(data.error),
      }))
    } catch (error) {
      close()
      throw error
    }
    return close
  }

  /**
   * Put or remove Live's reply-style note in this chat's session instructions.
   * False when the host has no instruction API: Live then runs without it.
   */
  async function spokenStyle(sessionID: string, on: boolean, request: {signal?: AbortSignal} = {}) {
    const client = context.client
    const entry = client?.session?.instructions?.entry ?? client?.experimental?.session?.instructions?.entry
    if (typeof entry?.put !== "function" || typeof entry?.remove !== "function") return false
    const options = request.signal ? {signal: request.signal} : undefined
    if (on) await entry.put({sessionID, key: LIVE_SPOKEN_STYLE_KEY, value: LIVE_SPOKEN_STYLE}, options)
    else await entry.remove({sessionID, key: LIVE_SPOKEN_STYLE_KEY}, options)
    return true
  }

  return {currentSession, snapshot, prompt, subscribe, busy, isPending, readAdmission, cancelPending, spokenStyle}
}
