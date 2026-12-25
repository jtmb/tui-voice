/** Owns one microphone/session lifecycle; normal dictation never enters this path. */
import { LiveConversationController, type LiveSpeechFeed } from "./live_controller.ts"
import { createOpenCodeLiveAdapter, liveMessageID } from "./opencode_live.ts"

export type LiveCapture = {
  done: Promise<unknown>
  stop(): void
  cancel(): void
}

export type LiveAudio = {
  listen(emit: (event: any) => void): LiveCapture
  speak(text: string, phrases?: readonly string[]): Promise<void>
  streamSpeech?(first: string, feed: LiveSpeechFeed): Promise<void>
  stopSpeech(): void
  warm(): void
}

export type LiveDestinationInfo = {
  cloud: boolean
  baseURL?: string
  providerID: string
  modelID: string
}

export type LiveModeHooks = {
  active(value: boolean): void
  state(value: "idle" | "listening" | "transcribing" | "thinking" | "speaking" | "error"): void
  /** The run is fully closed (ended, failed or stopped); fires once per run. */
  onIdle?(): void
  error(error: unknown): void
  restoreDraft(sessionID: string, text: string): void
  /**
   * Local words being recognized or submitted, or held on the terminal.
   * Desktop clears previews on admission and shows the turn as chat history
   * once the host delivers it.
   */
  view?(sessionID: string, text: string, status: "saying" | "queued" | "sending"): void
  captureEvent?(event: any): void
  /** Where the selected conversation model sends finalized turns and replies. */
  destination?(value: LiveDestinationInfo): void
  /** A reply (assistant message) now belongs to Live; ordinary read-aloud must skip it. */
  owned?(messageID: string): void
  /** The user's microphone mute changed while Live stays on. */
  micMuted?(muted: boolean): void
}

type Adapter = ReturnType<typeof createOpenCodeLiveAdapter>
type Run = {
  sessionID: string
  abort: AbortController
  controller?: LiveConversationController
  capture?: LiveCapture
  unsubscribe?: () => void
  stopping: boolean
  failed: boolean
  /** A problem closing Live's waiting message was already shown to the user. */
  cleanupReported?: boolean
  hardCancelled?: boolean
  stopTask?: Promise<void>
  /**
   * Whether Live's reply-style note is in this chat's instructions: added,
   * unknown (the write never answered and may still land), or not added.
   */
  styled?: Promise<"added" | "unknown" | "none">
  /** The user muted the microphone: the capture is closed on purpose and Live stays on. */
  micMuted?: boolean
  /** Serializes mute and unmute, so two presses never open two captures. */
  micTask?: Promise<void>
  /**
   * The highest turn number any capture of this run used. A reopened helper
   * numbers its turns from 1 again; the controller ignores numbers it has
   * already handled, so each new capture's turns continue after this.
   */
  turnMax?: number
}

/** Settle within `ms`: the value, "error", or "timeout". Never waits longer. */
function bounded<T>(work: () => Promise<T> | T, ms: number): Promise<T | "error" | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    Promise.resolve().then(work).catch(() => "error" as const),
    new Promise<"timeout">(resolve => {
      timer = setTimeout(() => resolve("timeout"), ms)
      ;(timer as {unref?: () => void}).unref?.()
    }),
  ]).finally(() => { if (timer) clearTimeout(timer) })
}

const DEFAULT_DRAIN_TIMEOUT_MS = 8000

export class LiveConversationMode {
  private run: Run | null = null
  private muted = false
  private ownedMessages = new Set<string>()
  private adapter: Adapter
  private audio: LiveAudio
  private hooks: LiveModeHooks
  private drainTimeoutMs: number
  private earlyAdmission: boolean

  constructor(adapter: Adapter, audio: LiveAudio, hooks: LiveModeHooks, options: {drainTimeoutMs?: number; earlyAdmission?: boolean} = {}) {
    this.adapter = adapter
    this.audio = audio
    this.hooks = hooks
    this.drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS
    this.earlyAdmission = options.earlyAdmission === true
  }

  get active() { return Boolean(this.run && !this.run.stopping) }
  get busy() { return this.run !== null }
  get sessionID() { return this.run?.sessionID ?? null }
  ownsMessage(messageID: string | undefined) { return Boolean(messageID && this.ownedMessages.has(messageID)) }

  async start(sessionID: string): Promise<void> {
    if (this.run) throw new Error("The previous voice conversation is still finishing.")
    const run: Run = {sessionID, abort: new AbortController(), stopping: false, failed: false}
    this.run = run
    this.hooks.active(true)
    this.hooks.state("thinking")
    try {
      const snapshot = await this.adapter.snapshot(sessionID, {signal: run.abort.signal})
      if (this.run !== run || run.stopping) return
      // Ask for spoken-style replies through the chat's own instructions, not
      // a message: nothing extra shows in the chat. A host without the API, or
      // a failed write, leaves Live working with the agent's normal style.
      // The write is bounded like every other network step, so a host that
      // never answers cannot hold Live's start (or its later Off) open.
      run.styled = bounded(() => this.adapter.spokenStyle?.(sessionID, true, {signal: run.abort.signal}) ?? false, this.drainTimeoutMs)
        // A write cut short by Off may still have landed: try to remove it.
        .then(result => result === true ? "added"
          : result === "timeout" || (result === "error" && run.abort.signal.aborted) ? "unknown" : "none")
      await run.styled
      if (this.run !== run || run.stopping) return
      this.hooks.destination?.({
        cloud: snapshot.cloud,
        ...(snapshot.baseURL ? {baseURL: snapshot.baseURL} : {}),
        providerID: snapshot.model.providerID,
        modelID: snapshot.model.modelID,
      })
      const controller = new LiveConversationController({
        prompt: (text, options) => this.adapter.prompt(snapshot, text, {
          signal: options?.early ? AbortSignal.any([run.abort.signal, options.early.signal]) : run.abort.signal,
          ...(options?.id ? {id: options.id} : {}),
          ...(options?.early ? {early: {park: options.early.park, onDispatch: options.early.onDispatch}} : {}),
        }),
        newInboxID: () => liveMessageID(),
        chatBusy: () => this.adapter.busy(sessionID),
        isPending: id => this.adapter.isPending(sessionID, id),
        readAdmission: (id, signal) => this.adapter.readAdmission(sessionID, id, signal),
        cancelPending: (id, signal) => this.adapter.cancelPending(sessionID, id, signal),
        speak: (text, phrases) => this.audio.speak(text, phrases),
        ...(this.audio.streamSpeech ? {streamSpeech: this.audio.streamSpeech} : {}),
        stopSpeech: () => this.audio.stopSpeech(),
        onState: state => {
          if (this.run === run && !run.stopping && state !== "stopped") this.hooks.state(state)
        },
        onError: error => this.fail(run, error),
        onCleanupError: error => this.cleanupFailed(run, error),
        onUnsent: text => this.hooks.restoreDraft(sessionID, text),
        onView: (text, status) => { if (this.run === run) this.hooks.view?.(sessionID, text, status) },
      }, {earlyAdmission: this.earlyAdmission, inboxCleanupMs: Math.max(1, Math.floor(this.drainTimeoutMs * 0.9))})
      run.controller = controller
      controller.setMuted(this.muted)
      run.unsubscribe = this.adapter.subscribe(sessionID, {
        onStepStarted: event => {
          if (controller.stepStarted(event)) {
            this.ownedMessages.add(event.assistantMessageID)
            if (this.ownedMessages.size > 256) this.ownedMessages.delete(this.ownedMessages.values().next().value!)
            this.hooks.owned?.(event.assistantMessageID)
          }
        },
        onTextDelta: event => controller.textDelta(event),
        onTextEnded: event => controller.textEnded(event),
        ...(this.earlyAdmission ? {
          onStepEnded: event => controller.stepEnded(event),
          onInboxEnqueued: event => controller.inboxEnqueued(event),
        } : {}),
        onInboxDelivered: event => controller.inboxDelivered(event),
        onInboxCancelled: event => controller.inboxCancelled(event),
        onExecutionStarted: event => controller.executionStarted(event),
        onExecutionEnded: event => controller.executionEnded(event),
        onError: event => {
          if (!this.earlyAdmission) this.fail(run, new Error(event.message))
          // A failed model step can be retried by the host. The whole
          // execution failing is the boundary for closing Desktop Live.
          else if (!event.assistantMessageID) controller.executionEnded({...event, outcome: "failed", reason: event.message})
        },
      })
      this.audio.warm()
      this.openCapture(run, controller)
    } catch (error) {
      if (this.run === run && !run.stopping) {
        this.fail(run, error)
        await run.stopTask
      }
    }
  }

  /** Open one microphone capture for this run; a capture closed by mute is not a failure. */
  private openCapture(run: Run, controller: LiveConversationController) {
    const base = run.turnMax ?? 0
    const capture = this.audio.listen(raw => {
      // A graceful OFF can still deliver the last recognized words. The
      // stopped controller restores them to the draft and cannot submit them.
      // The same holds for a mute: words already spoken finish normally.
      if (this.run !== run) return
      let event = raw
      if (Number.isSafeInteger(raw?.turn_id) && raw.turn_id > 0) {
        event = base ? {...raw, turn_id: raw.turn_id + base} : raw
        run.turnMax = Math.max(run.turnMax ?? 0, event.turn_id)
      }
      controller.capture(event)
      if (!run.stopping) {
        if (event.event === "listening" && !run.micMuted) this.hooks.state("listening")
        this.hooks.captureEvent?.(event)
      }
    })
    run.capture = capture
    const ended = (error?: unknown) => {
      if (run.stopping || run.capture !== capture || run.micMuted) return
      this.fail(run, error ?? new Error("The live microphone stopped. Restart Live conversation to reconnect."))
    }
    void capture.done.then(() => ended(), ended)
  }

  get micMuted() { return Boolean(this.run?.micMuted) }

  /**
   * Mute closes the microphone (the helper's graceful stop, so a sentence
   * already finished is still sent) while Live keeps speaking replies; unmute
   * opens a new capture in the same run. Returns once the change has settled.
   */
  setMicMuted(muted: boolean): Promise<void> {
    const run = this.run
    if (!run || run.stopping || !run.controller) return Promise.resolve()
    const step = async () => {
      if (this.run !== run || run.stopping || Boolean(run.micMuted) === muted) return
      run.micMuted = muted
      if (muted) {
        run.capture?.stop()
        const closed = await this.closeCapture(run)
        if (this.run !== run || run.stopping) return
        if (closed.timedOut) run.capture?.cancel()
        // This capture can say nothing more. A turn it never finished (no final
        // before the close, a helper that had to be ended) would otherwise block
        // every later turn; its words go back to the draft, as on Off.
        run.controller?.captureClosed()
        this.hooks.micMuted?.(true)
      } else {
        this.hooks.micMuted?.(false)
        this.openCapture(run, run.controller!)
      }
    }
    run.micTask = (run.micTask ?? Promise.resolve()).then(step, step)
    return run.micTask
  }

  /**
   * A problem closing Live's own waiting message is shown even when Live already
   * failed for another reason: the first error must not hide that a voice message
   * may still run. It never starts a second stop.
   */
  private cleanupFailed(run: Run, error: unknown) {
    if (this.run !== run || run.cleanupReported) return
    run.cleanupReported = true
    this.hooks.error(error)
  }

  private fail(run: Run, error: unknown) {
    if (this.run !== run || run.failed) return
    run.failed = true
    this.hooks.error(error)
    if (!run.stopping) void this.stop()
  }

  setMuted(muted: boolean) {
    this.muted = muted
    this.run?.controller?.setMuted(muted)
  }

  checkRoute() {
    if (this.run && this.adapter.currentSession() !== this.run.sessionID) void this.stop()
  }

  stop(cancelCapture = false): Promise<void> {
    const run = this.run
    if (!run) return Promise.resolve()
    if (run.stopTask) {
      if (cancelCapture) { run.hardCancelled = true; run.capture?.cancel() }
      return run.stopTask
    }
    run.stopping = true
    run.hardCancelled = cancelCapture
    run.abort.abort()
    this.hooks.active(false)
    run.unsubscribe?.()
    run.unsubscribe = undefined
    // Silence is immediate; network acknowledgement and final ASR drain are
    // asynchronous, and none of them may restart speech or submit another turn.
    this.audio.stopSpeech()
    const stopped = run.controller?.stop() ?? Promise.resolve()
    if (run.capture) {
      this.hooks.state(run.failed ? "error" : "transcribing")
      if (cancelCapture) run.capture.cancel()
      else run.capture.stop()
    }
    run.stopTask = this.finishStop(run, stopped)
    return run.stopTask
  }

  /**
   * Take Live's reply-style note out of the chat's instructions, bounded by the
   * drain deadline. A failure is reported once: typed replies in that chat
   * would otherwise keep the spoken style.
   */
  private async removeStyle(run: Run) {
    // The start write is already bounded; a stop during it waits at most that.
    const state = run.styled ? await run.styled : "none"
    if (state === "none") return
    const abort = new AbortController()
    const result = await bounded(() => this.adapter.spokenStyle?.(run.sessionID, false, {signal: abort.signal}), this.drainTimeoutMs)
    if (result === "timeout") abort.abort()
    // A note that may never have been written is not reported as left behind.
    if ((result === "timeout" || result === "error") && state === "added") this.cleanupFailed(run, new Error(
      "Live could not remove its spoken-reply note from this chat. Turn Live on and off again to clear it."))
  }

  /**
   * Finish an OFF without letting an unacknowledged helper stop hold it open.
   * If the capture never closes, terminate it (the same escalation a missing
   * stop channel gets) and report that the helper had to be ended.
   */
  private async finishStop(run: Run, stopped: Promise<void>): Promise<void> {
    // Cancelling Live's pending message is a network call. Bound it with the same
    // deadline as the capture drain so a server that never answers cannot hold OFF open.
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<"timeout">(resolve => {
      timer = setTimeout(() => resolve("timeout"), this.drainTimeoutMs)
      ;(timer as {unref?: () => void}).unref?.()
    })
    const interruption = await Promise.race([
      stopped.then(() => ({status: "fulfilled" as const}), reason => ({status: "rejected" as const, reason})),
      deadline,
    ])
    if (timer) clearTimeout(timer)
    // The clean-up of Live's own waiting message may not have finished (no answer
    // by the deadline, or it was rejected). When Live had already failed for another
    // reason that must still reach the user, once: the first error must not hide
    // that a voice message may still run.
    if (interruption === "timeout") {
      const error = new Error("OpenCode did not confirm that Live's waiting message was cancelled. Live stopped waiting; check the chat.")
      if (!run.failed) { run.failed = true; this.hooks.error(error) } else this.cleanupFailed(run, error)
    } else if (interruption.status === "rejected") {
      if (!run.failed) { run.failed = true; this.hooks.error(interruption.reason) } else this.cleanupFailed(run, interruption.reason)
    }
    const [capture] = await Promise.all([this.closeCapture(run), this.removeStyle(run)])
    // The helper is gone: a turn it never finished keeps its words as unsent text.
    run.controller?.captureClosed()
    if (capture.timedOut) {
      run.hardCancelled = true
      run.capture?.cancel()
      if (!run.failed) {
        run.failed = true
        // Cancel asks for the helper to be ended; whether it was is reported by
        // the surface that owns it, so this message does not claim it.
        this.hooks.error(new Error("The live microphone did not finish closing in time. Live stopped waiting and asked for the helper to be ended."))
      }
    } else if (capture.error !== undefined && !run.hardCancelled && !run.failed) {
      run.failed = true
      this.hooks.error(capture.error)
    }
    if (this.run === run) {
      this.run = null
      this.hooks.state(run.failed ? "error" : "idle")
      // The only observable "not busy" edge: a deferred resume waits for it
      // instead of polling the plain getter.
      this.hooks.onIdle?.()
    }
  }

  private async closeCapture(run: Run): Promise<{error?: unknown; timedOut?: boolean}> {
    const capture = run.capture
    if (!capture) return {}
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<"timeout">(resolve => {
      timer = setTimeout(() => resolve("timeout"), this.drainTimeoutMs)
      ;(timer as {unref?: () => void}).unref?.()
    })
    try {
      const outcome = await Promise.race([
        capture.done.then(() => "done" as const, error => { throw error }),
        timeout,
      ])
      return outcome === "timeout" ? {timedOut: true} : {}
    } catch (error) {
      return {error}
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}
