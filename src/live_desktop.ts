/**
 * Desktop binding for Live conversation.
 *
 * `opencode_live.ts` reads the host through one context shape (router, model,
 * client, data). The TUI passes its own context; this maps the Desktop GUI
 * context onto the same shape so every adapter check — chat changed, model
 * changed, chat busy, uncertain admission, cloud or local endpoint — is shared
 * rather than forked. Verified against @opencode/plugin 2.3.2 typings
 * (`dist/gui/host-apis.d.ts`: Sessions.current, Screen.current,
 * Composer.model, ServerRef.client/data); see
 * docs/planning/operations/ws-desktop-live-d1-20261204.md.
 *
 * No Node imports: this runs in the Desktop renderer.
 */
import { createOpenCodeLiveAdapter, liveCommittedModel } from "../opencode_live.ts"
import { LiveConversationMode, type LiveAudio, type LiveCapture, type LiveDestinationInfo } from "../live_mode.ts"
import { liveCloudWarning } from "./live_destination.ts"
import { joinDictation } from "./live_dictation.ts"
import { LIVE_SPEECH_PROTOCOL, playbackSeconds } from "./speech_progress.ts"

/** The Desktop renderer members Live reads. */
export type DesktopLiveHost = {
  sessions: { current(): DesktopLiveSession | undefined; list?(): readonly DesktopLiveSession[] }
  screen: { current(): { composer?: { model?(): unknown } } | undefined }
  servers?: { get(id: string): DesktopLiveSession["server"] | undefined }
}

/** The routed session Live starts in, pinned to its own server. */
export type DesktopLiveSession = {
  id: string
  tab?: string
  pending?: boolean
  location?: {directory: string}
  /** `ServerRef.local`: the app's own server or a loopback connection to it. */
  server: {
    id: string; client: any; data: any; local?: boolean
    url?: string; connected?: boolean; compatible?: boolean
  }
}

/** The attached chat shown by the window while the user looks elsewhere. */
export type DesktopLiveTarget = { id: string; serverID: string; chatKey: string; title: string }

/** References change when the app replaces a server connection under the same ID. */
export type DesktopLiveConnection = Readonly<{
  client: unknown; data: unknown; url?: string; local?: boolean
}>

export function liveConnection(session: DesktopLiveSession | undefined): DesktopLiveConnection | undefined {
  if (!session) return undefined
  const {client, data, url, local} = session.server
  return {client, data, url, local}
}

export function sameLiveConnection(a: DesktopLiveConnection | undefined, b: DesktopLiveConnection | undefined) {
  return a === b || Boolean(a && b && a.client === b.client && a.data === b.data && a.url === b.url && a.local === b.local)
}

/**
 * A chat's identity across servers. Two servers can hold the same session ID,
 * so Live compares and keys drafts by server and session together.
 */
export function liveChatKey(session: { id: string; server?: { id: string } } | undefined): string | undefined {
  return session?.server?.id !== undefined && session.id ? `${session.server.id}\n${session.id}` : undefined
}

type ModelPin = { providerID: string; modelID: string; variant?: string }

/** The composer's model as Live pins it; a `default` variant is no variant. */
export function liveModelPin(value: unknown): ModelPin | undefined {
  const model = value as { providerID?: unknown; modelID?: unknown; variant?: unknown } | undefined
  if (typeof model?.providerID !== "string" || typeof model?.modelID !== "string") return undefined
  const variant = typeof model.variant === "string" && model.variant && model.variant !== "default" ? model.variant : undefined
  return { providerID: model.providerID, modelID: model.modelID, ...(variant ? { variant } : {}) }
}

function samePin(a: ModelPin | undefined, b: ModelPin | undefined) {
  return Boolean(a && b && a.providerID === b.providerID && a.modelID === b.modelID && a.variant === b.variant)
}

const ORIGINAL_CHAT_GONE = "Live conversation stopped because its original chat or server is no longer available. Unsent words were not sent to another chat."
const ORIGINAL_MODEL_CHANGED = "Live conversation stopped because the selected model changed. Turn it on again to use the new model."
const ORIGINAL_CONFIG_CHANGED = "Live conversation stopped because the model configuration for its original chat changed. Turn it on again to verify where your words go."

type Transport = { connection: DesktopLiveConnection; valid(): boolean }

type Origin = {
  model: ModelPin
  available(): boolean
  background(): boolean
}

function bindTransport(host: DesktopLiveHost, session: DesktopLiveSession, connection: DesktopLiveConnection): Transport {
  const server = session.server
  const id = server.id
  const matches = (value: DesktopLiveSession["server"] | undefined) =>
    Boolean(value?.id === id && value.connected !== false && value.compatible !== false && sameLiveConnection(connection, value))
  return {
    connection,
    valid() {
      if (!matches(server)) return false
      if (host.servers) return matches(host.servers.get(id))
      const routed = host.sessions.current()?.server
      if (routed?.id === id) return matches(routed)
      return Boolean(host.sessions.list?.().some(tab => matches(tab.server)))
    },
  }
}

/** Keep one original tab and connection, never a replacement with the same ID. */
function bindOrigin(host: DesktopLiveHost, session: DesktopLiveSession, transport: Transport,
  model: ModelPin, ready: () => boolean): Origin | undefined {
  const chat = liveChatKey(session)
  const tab = host.sessions.list?.().find(value => liveChatKey(value) === chat && (!session.tab || value.tab === session.tab))
  if (!tab || tab.pending) return
  const tabID = tab.tab
  const server = session.server
  const {connection} = transport
  return {
    model,
    available() {
      if (!transport.valid()) return false
      const open = host.sessions.list?.().find(value => liveChatKey(value) === chat && value.tab === tabID)
      const data = connection.data as {session?: {missing?(id: string): boolean}} | undefined
      return Boolean(open && !open.pending && open.server.id === server.id && sameLiveConnection(connection, open.server) &&
        open.server.connected !== false && open.server.compatible !== false && !data?.session?.missing?.(session.id))
    },
    background() {
      return ready() && liveChatKey(host.sessions.current()) !== chat
    },
  }
}

/**
 * The TUI-shaped context for one Live run. A Desktop window can show chats
 * from several servers, so the run is pinned to the server of the session it
 * started in: a route to the same session ID on another server is a chat
 * change. A Live run uses the original client and event data even when the
 * foreground-only fallback is needed. The standalone adapter without a pin
 * still follows the host's current client.
 */
export function desktopLiveContext(host: DesktopLiveHost, session: DesktopLiveSession, origin?: Origin, transport?: Transport) {
  const server = session.server
  const chat = liveChatKey(session)
  const tab = session.tab
  return {
    ui: {
      router: {
        current: () => {
          const routed = host.sessions.current()
          if ((transport && !transport.valid()) || (origin && !origin.available()) ||
              (transport && liveChatKey(routed) === chat &&
                (!sameLiveConnection(transport.connection, liveConnection(routed)) || routed?.tab !== tab))) return { type: "home" }
          if (origin?.background()) return { type: "session", sessionID: session.id }
          return routed && routed.server?.id === server.id
            ? { type: "session", sessionID: routed.id }
            : { type: "home" }
        },
      },
      model: {
        // The model the next prompt is sent with: the user's choice for the
        // routed chat, else its agent default, else the app default.
        current: () => origin?.background() ? origin.model : host.screen.current()?.composer?.model?.(),
      },
    },
    get client() { return transport ? transport.connection.client : server.client },
    get data() { return transport ? transport.connection.data : server.data },
  }
}

export function createDesktopLiveAdapter(
  host: DesktopLiveHost,
  session: DesktopLiveSession,
  options: { allowPrivateNetwork?: boolean; origin?: Origin; transport?: Transport } = {},
) {
  return createOpenCodeLiveAdapter(desktopLiveContext(host, session, options.origin, options.transport), {
    allowPrivateNetwork: options.allowPrivateNetwork,
    requireCommittedModel: options.origin?.background,
    // A chat on a remote OpenCode server sends its turns off this machine even
    // when that server's model is on its own loopback address.
    remoteServer: () => (options.transport ? options.transport.connection.local : session.server.local) === false,
    admissionTransport: options.transport?.valid,
  })
}

/** What the window shows for Live. `idle` means Off. */
export type DesktopLivePhase = "idle" | "starting" | "listening" | "transcribing" | "thinking" | "speaking" | "error"

type Result = { ok: boolean; phase?: string; error?: string }
type CallOptions = { signal?: AbortSignal }

/** The slice of the `tui-voice.voice` Ipc client Live uses (see `src/ipc.ts`). */
export type DesktopLiveIpc = {
  dictation(input: {
    action: "start" | "stop" | "abandon"; turnID: string; sessionID?: string
    conversation?: boolean; silence?: number; threshold?: number; gain?: number; mic?: string
  }, options?: CallOptions): Promise<Result>
  speak(input: { text: string; phrases?: readonly string[]; sessionID: string; voice?: string; requestID: string }, options?: CallOptions): Promise<Result>
  stopSpeech(input: { requestID: string }, options?: CallOptions): Promise<{ ok: boolean }>
  /** Read-only; require both Live capture and its matching playback protocol. */
  status(options?: CallOptions): Promise<{
    listening: boolean; speaking: boolean; live?: boolean; liveSpeechProtocol?: number; captureTurn?: string
  }>
  on(event: "live" | "dictation" | "speech", handler: (event: any) => void): () => void
}

export type DesktopLiveOptions = {
  host: DesktopLiveHost
  voice: DesktopLiveIpc
  /** The read-aloud voice; Live speaks with the same local voice. */
  voiceId(): string
  /** End-of-turn silence in seconds (helper accepts 0.2–5). */
  silence(): number
  notify(title: string, message: string, variant: "default" | "success" | "error" | "warning"): void
  onPhase(phase: DesktopLivePhase): void
  onActive(active: boolean): void
  /** Enable only when the window has a usable persistent indicator and Return action. */
  keepAcrossChats?: boolean
  onTarget?(target: DesktopLiveTarget | null): void
  onDestination(destination: LiveDestinationInfo | null): void
  /**
   * Unsent recognized words for a chat; the window writes them into that chat's
   * draft. An ID match is not enough after the original connection changes.
   */
  restoreDraft(chatKey: string, text: string, connection: DesktopLiveConnection): void
  /**
   * The words Live holds for a chat right now (being said, waiting for a running
   * reply, or being handed to the model); "" when none. The window shows them in a
   * strip beside that chat's message box, never in the box itself. `chatKey` is server + session (`liveChatKey`).
   */
  view?(chatKey: string, text: string, status: "saying" | "queued" | "sending", connection: DesktopLiveConnection): void
  /** Finish manual dictation and stop ordinary read-aloud before Live owns the microphone and speaker. */
  beforeStart(): Promise<void>
  newID(): string
  signal?: AbortSignal
  allowPrivateNetwork?: boolean
  /** How long Off waits for inbox cleanup and the final transcript (default 8 s). */
  drainTimeoutMs?: number
  /** Inactivity allowance in addition to announced audio (default `LIVE_SPEECH_TIMEOUT_MS`). */
  speechTimeoutMs?: number
  /** How long a cancel waits for main's abandon answer (default `LIVE_ABANDON_TIMEOUT_MS`). */
  abandonTimeoutMs?: number
  /** How long a lost `start` answer is awaited (default `LIVE_START_REPLY_TIMEOUT_MS`). */
  startTimeoutMs?: number
  /** How long an acknowledged stop waits for the recorder to be gone (default `LIVE_RELEASE_TIMEOUT_MS`). */
  releaseTimeoutMs?: number
  /**
   * Live no longer owns the microphone or the speaker (`busy` just became
   * false): after a stop, a failure, or a refused start once its preparation
   * has fully ended. Called on every such path, at most once per transition.
   */
  onReleased?(): void
}

export const LIVE_START_NOTICE = "Live conversation on. Speak naturally; press Ctrl+Alt+L or use the Voice pill to stop. Use headphones to avoid echo."
/** Main did not report the Live capability: refused before anything started. */
export const LIVE_MAIN_OUTDATED = "Voice in this window and in OpenCode's background process are different versions. Quit and reopen OpenCode to use Live conversation. Nothing was recorded or sent."
/** Main started a turn without confirming Live, and confirmed it stopped that turn. */
export const LIVE_MAIN_MISMATCH_STOPPED = "Voice in this window and in OpenCode's background process are different versions, so Live did not start and nothing was sent. Voice stopped the microphone turn. Quit and reopen OpenCode to use Live conversation."
/** As above, but main never confirmed that the turn stopped. */
export const LIVE_MAIN_MISMATCH_UNCONFIRMED = "Voice in this window and in OpenCode's background process are different versions, so Live did not start and nothing was sent. Voice could not confirm that the microphone stopped: quit and reopen OpenCode."
/** How long Live waits for main's read-only capability answer. */
export const LIVE_CAPABILITY_TIMEOUT_MS = 3_000
/** Main answers `start` at once; a lost answer is bounded by this. */
export const LIVE_START_REPLY_TIMEOUT_MS = 10_000
/**
 * How long Live waits, after main acknowledged a stop or abandon, for the
 * recorder to be gone (main's own budgets: 2 s kill plus 3 s recorder exit).
 */
export const LIVE_RELEASE_TIMEOUT_MS = 8_000
/** Main never confirmed the start (answer lost or request failed); the turn was then confirmed stopped. */
export const LIVE_START_LOST_STOPPED = "Live could not start: OpenCode's background process did not confirm the start. The microphone turn was stopped and nothing was sent."
/** As above, but the stop could not be confirmed. */
export const LIVE_START_LOST_UNCONFIRMED = "Live could not start: OpenCode's background process did not confirm the start, and Voice could not confirm that the microphone stopped. Nothing was sent; if the microphone stays in use, quit and reopen OpenCode."
export const LIVE_OFF_NOTICE = "Live conversation off. Unsent words go back to the draft."
/**
 * How long one speech request may go without progress before it is treated as lost.
 * This is an inactivity allowance, not a total limit for a batch. A validated
 * `playing` accounts for the audio duration, and `played` re-arms the allowance.
 */
export const LIVE_SPEECH_TIMEOUT_MS = 90_000
/** How long a cancel waits for main to confirm it released the microphone. */
export const LIVE_ABANDON_TIMEOUT_MS = 3_000
export const LIVE_UNCONFIRMED_CLOSE =
  "Live could not confirm that the microphone helper closed. If the microphone stays in use, close OpenCode."
/** Live replies ordinary read-aloud must still recognise (bounded by replies, not runs). */
const OWNED_REPLIES = 512

/**
 * The Desktop window's Live conversation: one run at a time, pinned to the chat
 * and server it started in. The shared `LiveConversationMode` and controller own
 * turn scheduling, barge-in and OFF; this supplies the Desktop audio (the main
 * process's single microphone reservation and its `say` player) and the host
 * binding. Nothing here starts unless the user turns Live on.
 */
export function createDesktopLive(options: DesktopLiveOptions) {
  const { voice, host } = options
  let mode: LiveConversationMode | null = null
  /**
   * Every reply Live has owned, keyed by server + chat + message, bounded by
   * replies. Refused starts add nothing, so they cannot evict a record, and a
   * reply with the same ID in another chat or server is never matched.
   */
  const owned = new Set<string>()
  const ownedKey = (chat: string, messageID: string) => `${chat}\n${messageID}`
  let preparing = false
  let attempt = 0
  let muted = false
  let destination: LiveDestinationInfo | null = null
  let speech: { requestID: string; settle: () => void } | null = null
  /** True while Live holds the microphone or speaker, as last reported. */
  let held = false
  const isBusy = () => preparing || Boolean(mode?.busy)
  /** Report the busy → free edge exactly once, whichever path produced it. */
  function settleBusy() {
    const busy = isBusy()
    if (busy) { held = true; return }
    if (!held) return
    held = false
    options.onReleased?.()
  }

  /** One run's proof that main confirmed Live for its capture turn. */
  type CaptureGate = { confirmed: boolean; listening: boolean }
  const canContinue = (gate: CaptureGate) => gate.confirmed && gate.listening

  function audio(sessionID: string, gate: CaptureGate): LiveAudio {
    return {
      warm() {},
      listen(emit): LiveCapture {
        const turnID = options.newID()
        let settled = false
        let resolveDone!: () => void
        let rejectDone!: (error: Error) => void
        const done = new Promise<void>((resolve, reject) => { resolveDone = resolve; rejectDone = reject })
        const offs: (() => void)[] = []
        const finish = (error?: Error) => {
          if (settled) return
          settled = true
          for (const off of offs.splice(0)) off()
          if (error) rejectDone(error)
          else resolveDone()
        }
        // Capture events are held until main confirms that this turn runs Live
        // (`conversation: true` in its start answer). An event that arrives
        // first, such as `listening`, must not reach the pill before that.
        let confirmed = false
        const held: (() => void)[] = []
        const deliver = (handle: () => void) => { if (confirmed) handle(); else held.push(handle) }
        offs.push(voice.on("live", event => {
          if (settled || event?.turnID !== turnID) return
          deliver(() => {
            if (settled) return
            emit({ event: event.event, turn_id: event.turn_id, ...(event.event === "turn" || event.event === "partial" ? { text: event.text ?? "" } : {}) })
          })
        }))
        offs.push(voice.on("dictation", event => {
          if (settled || event?.turnID !== turnID) return
          deliver(() => {
            if (settled) return
            if (event.phase === "listening") emit({ event: "listening", device: event.detail || "" })
            else if (event.phase === "model") emit({ event: "model", state: event.detail || "loading" })
            else if (event.phase === "ready-model") emit({ event: "model", state: "ready" })
            else if (event.phase === "ready" || event.phase === "idle") finish()
            else if (event.phase === "error") finish(new Error(event.detail || "The Live microphone helper failed."))
          })
        }))
        // Main's answer that it no longer holds this turn. That ends the turn, not
        // necessarily the recorder: main releases the microphone only once the
        // recorder is really gone, which `released()` checks.
        const gone = (result: Result) => !result.ok && /no longer active/.test(result.error ?? "")
        // True only when main's read-only status no longer lists this turn's
        // recorder (`captureTurn`), within a bound; false otherwise.
        const released = () => new Promise<boolean>(resolve => {
          // One independent deadline for the whole check: a status request that
          // never answers still ends it, and late replies are ignored.
          let over = false
          let poll: ReturnType<typeof setTimeout> | undefined
          const end = (value: boolean) => {
            if (over) return
            over = true
            clearTimeout(deadline)
            clearTimeout(poll)
            resolve(value)
          }
          const deadline = setTimeout(() => end(false), options.releaseTimeoutMs ?? LIVE_RELEASE_TIMEOUT_MS)
          ;(deadline as { unref?: () => void }).unref?.()
          const check = () => {
            if (over) return
            Promise.resolve().then(() => voice.status()).then(status => {
              if (over) return
              if (status?.live === true && status.captureTurn !== turnID) return end(true)
              poll = setTimeout(check, 100)
              ;(poll as { unref?: () => void }).unref?.()
            }, () => end(false))
          }
          check()
        })
        // Ask main to end the turn, then wait for its recorder to be gone. True
        // only when both are confirmed in time; an acknowledgement alone is not.
        const abandon = () => new Promise<boolean>(resolve => {
          const timer = setTimeout(() => resolve(false), options.abandonTimeoutMs ?? LIVE_ABANDON_TIMEOUT_MS)
          ;(timer as { unref?: () => void }).unref?.()
          voice.dictation({ action: "abandon", turnID }).then(
            result => {
              clearTimeout(timer)
              if (result.ok || gone(result)) void released().then(resolve)
              else resolve(false)
            },
            () => { clearTimeout(timer); resolve(false) },
          )
        })
        // A start that main may have begun but never confirmed (its answer was
        // lost, or the request failed on this side) is not trusted to be idle:
        // held events are dropped, this exact turn is abandoned, and the capture
        // settles only after the release is verified (or reported unconfirmed).
        let startLost = false
        const unconfirmedStart = () => {
          if (settled || confirmed || startLost) return
          startLost = true
          held.length = 0
          void abandon().then(closed => {
            if (!closed) options.notify("Live conversation", LIVE_UNCONFIRMED_CLOSE, "error")
            finish(new Error(closed ? LIVE_START_LOST_STOPPED : LIVE_START_LOST_UNCONFIRMED))
          })
        }
        const startTimer = setTimeout(unconfirmedStart, options.startTimeoutMs ?? LIVE_START_REPLY_TIMEOUT_MS)
        ;(startTimer as { unref?: () => void }).unref?.()
        void voice.dictation({
          action: "start", turnID, sessionID, conversation: true, silence: options.silence(),
        }, { signal: options.signal }).then(
          result => {
            clearTimeout(startTimer)
            if (startLost || settled) return // too late: this turn is already being abandoned
            if (!result.ok) return finish(new Error(result.error || "Could not open the microphone for Live conversation."))
            if ((result as { conversation?: boolean }).conversation === true) {
              confirmed = true
              gate.confirmed = true
              for (const handle of held.splice(0)) handle()
              return
            }
            // Main passed the capability check but started this turn without
            // confirming Live (a version mismatch): it may be running plain
            // dictation. Held events are dropped; the turn is ended through the
            // bounded abandon, and only main's answer decides what is reported.
            held.length = 0
            void abandon().then(closed => {
              if (!closed) options.notify("Live conversation", LIVE_UNCONFIRMED_CLOSE, "error")
              finish(new Error(closed ? LIVE_MAIN_MISMATCH_STOPPED : LIVE_MAIN_MISMATCH_UNCONFIRMED))
            })
          },
          () => {
            // The request failed here, but main may already be recording.
            clearTimeout(startTimer)
            unconfirmedStart()
          },
        )
        return {
          done,
          // A graceful stop drains the last turn; main reports `ready` when the
          // helper ends. Only main's own answer proves the capture is closed.
          stop: () => {
            if (settled) return
            void voice.dictation({ action: "stop", turnID }).then(result => {
              if (result.ok) return // main drains and then reports `ready`
              if (gone(result)) {
                // The turn is over; the stop is confirmed only once its recorder is gone.
                void released().then(closed => {
                  if (!closed) options.notify("Live conversation", LIVE_UNCONFIRMED_CLOSE, "error")
                  finish(closed ? undefined : new Error(LIVE_UNCONFIRMED_CLOSE))
                })
                return
              }
              // Any other refusal, like a failed call below, proves nothing.
              void abandon().then(closed => { if (closed) finish() })
            }, () => {
              // The stop never reached main, so the helper may still record.
              // Ask main to abandon it; if that cannot be confirmed either,
              // keep listening for main's terminal event — the mode's drain
              // deadline then calls cancel().
              void abandon().then(closed => { if (closed) finish() })
            })
          },
          cancel: () => {
            // Always settles: listeners are removed and the run can close, but an
            // unconfirmed close is reported instead of being called a clean stop.
            // A capture that already ended (and reported how) is not abandoned
            // or reported a second time.
            if (settled) return
            void abandon().then(closed => {
              if (!closed) options.notify("Live conversation", LIVE_UNCONFIRMED_CLOSE, "error")
              finish(closed ? undefined : new Error(LIVE_UNCONFIRMED_CLOSE))
            })
          },
        }
      },
      speak(text, phrases) {
        const requestID = options.newID()
        return new Promise<void>((resolve, reject) => {
          let off = () => {}
          let timer: ReturnType<typeof setTimeout> | undefined
          const settle = (error?: Error) => {
            off()
            off = () => {}
            if (timer) clearTimeout(timer)
            timer = undefined
            if (speech?.requestID === requestID) speech = null
            if (error) reject(error)
            else resolve()
          }
          speech = { requestID, settle: () => settle() }
          // Give a valid chunk its announced audio time plus the inactivity
          // allowance. Only new progress for this request can move the deadline.
          let chunk = -1
          let playing = false
          const arm = (seconds = 0) => {
            if (timer) clearTimeout(timer)
            const limit = options.speechTimeoutMs ?? LIVE_SPEECH_TIMEOUT_MS
            timer = setTimeout(() => {
              void voice.stopSpeech({ requestID }).catch(() => {})
              settle(new Error("Local speech did not finish."))
            }, limit + Math.ceil(seconds * 1000))
            ;(timer as { unref?: () => void }).unref?.()
          }
          arm()
          off = voice.on("speech", event => {
            if (event?.requestID !== requestID || event.sessionID !== sessionID) return
            if (event.phase === "ready") settle()
            else if (event.phase === "error") settle(new Error(event.detail || "Local speech failed."))
            else if (event.phase === "playing" && typeof event.chunk === "number" &&
                     Number.isSafeInteger(event.chunk) && event.chunk > chunk) {
              chunk = event.chunk
              playing = true
              arm(playbackSeconds(event.seconds))
            } else if (event.phase === "played" && playing && event.chunk === chunk) {
              playing = false
              arm()
            }
          })
          voice.speak({ text, ...(phrases ? { phrases } : {}), sessionID, voice: options.voiceId(), requestID }, { signal: options.signal }).then(
            result => { if (!result.ok) settle(new Error(result.error || "Could not start local speech.")) },
            error => settle(error instanceof Error ? error : new Error(String(error))),
          )
        })
      },
      stopSpeech() {
        const current = speech
        if (!current) return
        speech = null
        current.settle()
        void voice.stopSpeech({ requestID: current.requestID }).catch(() => {})
      },
    }
  }

  function hooks(chatKey: string, connection: DesktopLiveConnection, gate: CaptureGate) {
    return {
      active: (value: boolean) => options.onActive(value),
      // The controller rests in "listening" as soon as Live starts; until main
      // confirmed this turn runs Live, the pill says "starting" instead.
      state: (value: DesktopLivePhase) => options.onPhase(value === "listening" && !gate.confirmed ? "starting" : value),
      onIdle: () => {
        clearPin(pinned?.target.chatKey === chatKey ? pinned : null)
        options.onPhase("idle")
        // A failure inside a run that is still starting reaches here while
        // `preparing` holds; start()'s own end reports the edge then.
        settleBusy()
      },
      error: (error: unknown) => {
        const message = String((error as any)?.message || error || "Live conversation failed.")
        if (message === "Voice cancelled") return
        options.notify("Live conversation", message, "error")
      },
      // The mode reports the bare session ID; the run is pinned to one chat on
      // one server, so its words are keyed by that chat.
      restoreDraft: (_sessionID: string, text: string) => {
        if (text.trim()) options.restoreDraft(chatKey, text, connection)
      },
      view: (_sessionID: string, text: string, status: "saying" | "queued" | "sending") => options.view?.(chatKey, text, status, connection),
      owned: (messageID: string) => {
        owned.add(ownedKey(chatKey, messageID))
        while (owned.size > OWNED_REPLIES) owned.delete(owned.values().next().value!)
      },
      destination: (value: LiveDestinationInfo) => {
        // The adapter already treats a remote server as cloud; keep that here too.
        destination = connection.local !== false ? value : { ...value, cloud: true }
        options.onDestination(destination)
      },
      captureEvent: (event: any) => {
        if (event?.event === "listening") {
          // LiveConversationMode only calls this hook for the current running
          // capture, never the late listening event of a turn being stopped.
          gate.listening = true
          const warning = liveCloudWarning(destination)
          options.notify("Live conversation", warning || LIVE_START_NOTICE, warning ? "warning" : "success")
        } else if (event?.event === "model" && event.state === "loading") {
          options.notify("Live conversation", "Loading the local recognizer. The microphone is already buffering your words.", "default")
        }
      },
    }
  }

  async function stop(notice = true) {
    attempt += 1
    preparing = false
    const running = mode
    const origin = pinned
    if (!running) {
      clearPin(origin)
      options.onActive(false)
      options.onPhase("idle")
      settleBusy()
      return
    }
    if (notice) options.notify("Live conversation", LIVE_OFF_NOTICE, "default")
    await running.stop()
    if (mode === running) mode = null
    clearPin(origin)
    settleBusy()
  }

  type Pinned = {
    target: DesktopLiveTarget; model: ModelPin | undefined; origin?: Origin;
    gate: CaptureGate; transport: Transport; tab?: string; directory?: string; off: (() => void)[]
  }
  let pinned: Pinned | null = null
  const selectedPin = () => liveModelPin(host.screen.current()?.composer?.model?.())

  function clearPin(pin: Pinned | null) {
    if (!pin || pinned !== pin) return
    pinned = null
    for (const off of pin.off.splice(0)) off()
    options.onTarget?.(null)
  }

  function stopFor(pin: Pinned, message: string) {
    if (pinned !== pin || !mode?.active) return
    void stop(false).then(() => options.notify("Live conversation", message, "default"))
  }

  function watchOrigin(pin: Pinned) {
    const data = pin.transport.connection.data as {on?: (type: string, use: (event: any) => void) => () => void} | undefined
    if (!data?.on) return
    const on = (type: string, use: (data: any) => void) => {
      pin.off.push(data.on!(type, (event: any) => {
        if (event?.data?.sessionID === pin.target.id) use(event.data)
      }))
    }
    for (const type of ["session.archived", "session.deleted", "session.moved"]) {
      on(type, () => stopFor(pin, ORIGINAL_CHAT_GONE))
    }
    // Wake the stop path even when the original chat's composer is unmounted,
    // including while a send is waiting on the old model's catalog.
    on("session.model.selected", data => {
      if (!samePin(pin.model, liveCommittedModel(data.model))) stopFor(pin, ORIGINAL_MODEL_CHANGED)
    })
    // The endpoint can change without changing the stored provider/model id.
    // These events have no changed-model ID, so invalidate all matching
    // location updates. Stop aborts any catalog or final session read in flight.
    for (const type of ["model.updated", "provider.updated", "models-dev.refreshed", "config.updated", "location.shutdown"]) {
      pin.off.push(data.on(type, (event: any) => {
        const directory = event?.location?.directory
        if (!directory || !pin.directory || directory === pin.directory) stopFor(pin, ORIGINAL_CONFIG_CHANGED)
      }))
    }
    // The stream has no replay. Do not attribute a reply across a disconnect.
    pin.off.push(data.on("server.connected", () => stopFor(pin, ORIGINAL_CHAT_GONE)))
  }

  function titleOf(session: DesktopLiveSession) {
    try {
      const title = session.server.data?.session?.get?.(session.id)?.title
      if (typeof title === "string" && title.trim()) return title.trim().replace(/\s+/g, " ").slice(0, 160)
    } catch { /* A missing title does not change which chat owns Live. */ }
    return "the original chat"
  }

  /** True only when main answers in time and supports this window's Live speech. */
  function mainRunsLive() {
    return new Promise<boolean>(resolve => {
      const timer = setTimeout(() => resolve(false), LIVE_CAPABILITY_TIMEOUT_MS)
      ;(timer as { unref?: () => void }).unref?.()
      Promise.resolve()
        .then(() => voice.status({ signal: options.signal }))
        .then(
          status => {
            clearTimeout(timer)
            resolve(status?.live === true && status.liveSpeechProtocol === LIVE_SPEECH_PROTOCOL)
          },
          () => { clearTimeout(timer); resolve(false) },
        )
    })
  }

  async function start() {
    const session = host.sessions.current()
    const chat = liveChatKey(session)
    if (!session || !chat) {
      options.notify("Live conversation", "Open a chat to start Live conversation.", "default")
      return
    }
    // Pin the full selection (provider, model and variant) at the moment the
    // user turned Live on, before any preparation can let it change.
    const model = selectedPin()
    const mine = ++attempt
    preparing = true
    settleBusy()
    options.onActive(true)
    options.onPhase("starting")
    try {
      // Capture connection and tab identity before the capability RPC or any
      // dictation drain awaits. A same-ID replacement is not the original.
      const connection = liveConnection(session)!
      const transport = bindTransport(host, session, connection)
      const originalTab = session.tab
      const gate: CaptureGate = { confirmed: false, listening: false }
      const origin = options.keepAcrossChats && model
        ? bindOrigin(host, session, transport, model, () => canContinue(gate)) : undefined
      // A stale main can run plain dictation, or support Live capture but
      // silently drop sentence batches and playback duration. Refuse either
      // mismatch before preparing anything or reserving the microphone.
      if (!await mainRunsLive()) {
        if (mine === attempt) {
          options.notify("Live conversation", LIVE_MAIN_OUTDATED, "error")
          options.onActive(false)
          options.onPhase("idle")
        }
        return
      }
      if (mine !== attempt) return
      await options.beforeStart()
      if (mine !== attempt) return
      // Re-read the route and model: either may have changed while dictation finished.
      const now = host.sessions.current()
      if (liveChatKey(now) !== chat || now?.tab !== originalTab ||
          !transport.valid() || !sameLiveConnection(connection, liveConnection(now)) || (origin && !origin.available())) {
        options.notify("Live conversation", "The open chat changed. Start Live conversation in the chat you want to use.", "default")
        options.onActive(false)
        options.onPhase("idle")
        return
      }
      if (model && !samePin(model, selectedPin())) {
        options.notify("Live conversation", "The selected model changed while Live was starting. Turn it on again to use the new model.", "default")
        options.onActive(false)
        options.onPhase("idle")
        return
      }
      destination = null
      options.onDestination(null)
      const pin: Pinned = {
        target: { id: session.id, serverID: session.server.id, chatKey: chat, title: titleOf(session) },
        model, origin, gate, transport, tab: originalTab, directory: session.location?.directory, off: [],
      }
      pinned = pin
      const adapter = createDesktopLiveAdapter(host, session, { allowPrivateNetwork: options.allowPrivateNetwork, origin, transport })
      const created = new LiveConversationMode(adapter, audio(session.id, gate), hooks(chat, connection, gate),
        {earlyQueue: true, drainTimeoutMs: options.drainTimeoutMs})
      created.setMuted(muted)
      mode = created
      const opening = created.start(session.id)
      watchOrigin(pin)
      if (pinned === pin && origin) options.onTarget?.(pin.target)
      await opening
      // A refused start (busy chat, no model) leaves the mode closed.
      if (!created.busy && mode === created) {
        mode = null
        clearPin(pin)
      }
    } catch (error) {
      options.notify("Live conversation", String((error as any)?.message || error), "error")
      if (mine === attempt) await stop(false)
    } finally {
      if (mine === attempt) preparing = false
      // A refused or failed start ends here; only now is Live really free.
      settleBusy()
    }
  }

  return {
    /** True while starting, running or finishing a stop. */
    get busy() { return preparing || Boolean(mode?.busy) },
    get sessionID() { return mode?.sessionID ?? null },
    get muted() { return muted },
    get destination() { return destination },
    /** On when Off, Off when starting or On: decided from state readable now, so repeated presses are safe. */
    toggle(): Promise<void> {
      return preparing || mode?.busy ? stop() : start()
    },
    /** Explicit target state for the settings switch; a same-state call does nothing. */
    set(on: boolean): Promise<void> {
      const busy = preparing || Boolean(mode?.busy)
      if (on === busy) return Promise.resolve()
      return on ? start() : stop()
    },
    stop,
    setMuted(value: boolean) {
      muted = value
      mode?.setMuted(value)
    },
    /**
     * Live's own replies are never also read by ordinary read-aloud. `chat` is
     * `liveChatKey` of the chat the reply arrived in.
     */
    ownsMessage(chat: string | undefined, messageID: string | undefined) {
      return Boolean(chat && messageID && owned.has(ownedKey(chat, messageID)))
    },
    /** Both the actual route and the composer slot must be the original tab. */
    showsWordsIn(session: DesktopLiveSession | undefined) {
      const pin = pinned
      const now = host.sessions.current()
      if (!mode?.active || !pin || !pin.transport.valid() || (pin.origin && !pin.origin.available())) return false
      return [session, now].every(value => liveChatKey(value) === pin.target.chatKey && value?.tab === pin.tab &&
        value?.server.connected !== false && value?.server.compatible !== false &&
        sameLiveConnection(pin.transport.connection, liveConnection(value)))
    },
    /** The foreground model is read only in its own chat; other routes never rebind Live. */
    checkRoute() {
      // `active` is false once a stop has begun, so one change stops Live once.
      const pin = pinned
      if (!mode?.active || !pin) return
      if (!pin.transport.valid() || (pin.origin && !pin.origin.available())) {
        stopFor(pin, ORIGINAL_CHAT_GONE)
        return
      }
      const now = host.sessions.current()
      if (liveChatKey(now) !== pin.target.chatKey) {
        if (!pin.origin || !canContinue(pin.gate)) {
          stopFor(pin, "Live conversation stopped because you switched chats. Unsent words stay in that chat's draft.")
        }
        return
      }
      if (!sameLiveConnection(pin.transport.connection, liveConnection(now)) || now?.tab !== pin.tab) {
        stopFor(pin, ORIGINAL_CHAT_GONE)
        return
      }
      if (!samePin(pin.model, selectedPin())) stopFor(pin, ORIGINAL_MODEL_CHANGED)
    },
  }
}

export type DesktopLive = ReturnType<typeof createDesktopLive>

/**
 * Unsent Live words per chat. The Desktop composer can only write the routed
 * chat's draft, so words for a chat that is not open wait here until it is.
 */
export class LiveDraftQueue {
  private drafts: {chatKey: string; connection?: DesktopLiveConnection; text: string}[] = []

  add(chatKey: string, text: string, connection?: DesktopLiveConnection) {
    const value = text.trim()
    if (!chatKey || !value) return
    const previous = this.drafts.find(row => row.chatKey === chatKey && sameLiveConnection(row.connection, connection))
    if (previous) previous.text = joinDictation(previous.text, value)
    else this.drafts.push({chatKey, connection, text: value})
    // Bounded: a handful of chats at most, never unbounded growth.
    if (this.drafts.length > 32) this.drafts.shift()
  }

  take(chatKey: string, connection?: DesktopLiveConnection): string | undefined {
    const index = this.drafts.findIndex(row => row.chatKey === chatKey && sameLiveConnection(row.connection, connection))
    return index < 0 ? undefined : this.drafts.splice(index, 1)[0].text
  }

  has(chatKey: string, connection?: DesktopLiveConnection) {
    return this.drafts.some(row => row.chatKey === chatKey && sameLiveConnection(row.connection, connection))
  }
  get size() { return this.drafts.length }
}
