/** Owns one microphone/session lifecycle; normal dictation never enters this path. */
import { LiveConversationController } from "./live_controller.ts"
import { createOpenCodeLiveAdapter, liveMessageID } from "./opencode_live.ts"

export type LiveCapture = {
  done: Promise<unknown>
  stop(): void
  cancel(): void
}

export type LiveAudio = {
  listen(emit: (event: any) => void): LiveCapture
  speak(text: string, phrases?: readonly string[]): Promise<void>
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
   * Desktop shows accepted turns only in the server's native queue.
   */
  view?(sessionID: string, text: string, status: "saying" | "queued" | "sending"): void
  captureEvent?(event: any): void
  /** Where the selected conversation model sends finalized turns and replies. */
  destination?(value: LiveDestinationInfo): void
  /** A reply (assistant message) now belongs to Live; ordinary read-aloud must skip it. */
  owned?(messageID: string): void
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
  private earlyQueue: boolean

  constructor(adapter: Adapter, audio: LiveAudio, hooks: LiveModeHooks, options: {drainTimeoutMs?: number; earlyQueue?: boolean} = {}) {
    this.adapter = adapter
    this.audio = audio
    this.hooks = hooks
    this.drainTimeoutMs = options.drainTimeoutMs ?? DEFAULT_DRAIN_TIMEOUT_MS
    this.earlyQueue = options.earlyQueue === true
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
        stopSpeech: () => this.audio.stopSpeech(),
        onState: state => {
          if (this.run === run && !run.stopping && state !== "stopped") this.hooks.state(state)
        },
        onError: error => this.fail(run, error),
        onCleanupError: error => this.cleanupFailed(run, error),
        onUnsent: text => this.hooks.restoreDraft(sessionID, text),
        onView: (text, status) => { if (this.run === run) this.hooks.view?.(sessionID, text, status) },
      }, {earlyQueue: this.earlyQueue, inboxCleanupMs: Math.max(1, Math.floor(this.drainTimeoutMs * 0.9))})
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
        ...(this.earlyQueue ? {
          onStepEnded: event => controller.stepEnded(event),
          onInboxEnqueued: event => controller.inboxEnqueued(event),
        } : {}),
        onInboxDelivered: event => controller.inboxDelivered(event),
        onInboxCancelled: event => controller.inboxCancelled(event),
        onExecutionStarted: event => controller.executionStarted(event),
        onExecutionEnded: event => controller.executionEnded(event),
        onError: event => {
          if (!this.earlyQueue) this.fail(run, new Error(event.message))
          // A failed model step can be retried by the host. The whole
          // execution failing is the boundary for closing Desktop Live.
          else if (!event.assistantMessageID) controller.executionEnded({...event, outcome: "failed", reason: event.message})
        },
      })
      this.audio.warm()
      run.capture = this.audio.listen(event => {
        // A graceful OFF can still deliver the last recognized words. The
        // stopped controller restores them to the draft and cannot submit them.
        if (this.run !== run) return
        controller.capture(event)
        if (!run.stopping) {
          if (event.event === "listening") this.hooks.state("listening")
          this.hooks.captureEvent?.(event)
        }
      })
      void run.capture.done.then(() => {
        if (!run.stopping) this.fail(run, new Error("The live microphone stopped. Restart Live conversation to reconnect."))
      }, error => {
        if (!run.stopping) this.fail(run, error)
      })
    } catch (error) {
      if (this.run === run && !run.stopping) {
        this.fail(run, error)
        await run.stopTask
      }
    }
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
    const capture = await this.closeCapture(run)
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
