import { randomBytes } from "node:crypto"
import { voiceGrants, type Peer, type Pipe } from "./voice_grants.ts"
import { browserConversation } from "./browser_conversation.ts"
import { LiveConversationController } from "../live_controller.ts"
import type { NativeConversation } from "./native_live.ts"
import type { CaptureIssue } from "./helper_pipe.ts"

/** "page": the document sends sound. "helper": the local helper records. */
export type CaptureSource = "page" | "helper"
type CaptureState = { listening: boolean; level: number; ended: boolean; issue?: CaptureIssue; words?: string }

// One registry per native host, never one per request. The host supplies
// verified pairing state and a disconnect signal, not client JSON fields.
export function nativeDraft(origin: string, launch: (
  run: bigint, turn: bigint, emit: (event: Record<string, unknown>) => void,
  failed: (issue?: CaptureIssue) => void, mode: "draft" | "live", source: CaptureSource,
) => Pipe) {
  let next: {run: bigint; turn: bigint; source: CaptureSource; ended: (issue?: CaptureIssue) => void} | undefined
  const grants = voiceGrants(origin, (mode, emit, failed) => {
    if (next === undefined) throw Error("Missing capture identity")
    const { run, turn, source, ended } = next
    return launch(run, turn, emit, issue => { ended(issue); failed() }, mode, source)
  })
  return {
    dispose: grants.dispose,
    connect(verified: () => Peer | undefined, disconnected: AbortSignal, live?: NativeConversation,
      source: CaptureSource = "page") {
      const peer = verified()
      if (!peer || disconnected.aborted) throw Error("Pairing required")
      const identity = { ...peer }
      const token = grants.issue(identity)
      const run = randomBytes(8).readBigUInt64BE()
      let turn = 1n, paused = false
      let text = ""
      let retract = false
      // What the window may learn about a helper-owned microphone.
      let state: CaptureState = { listening: false, level: 0, ended: false }
      // A host that steers admits each finished turn at once, also while the
      // chat works. A busy server may take several seconds to accept one.
      const controller = live && new LiveConversationController(live, {recoverOnClose:true,
        ...(live.steersWhileBusy ? {earlyAdmission:true, admissionTimeoutMs:20000} : {})})
      if (controller) live?.attach?.(controller)
      const conversation = browserConversation(controller ? { mode: "live", controller } : {
        mode: "draft", update(edit) { text = edit(text) }, words(value) { state.words = value },
        retract() { retract = true },
      })
      let closing: Promise<void> | undefined
      let release = () => grants.revoke(identity, token)
      function cancel() {
        disconnected.removeEventListener("abort", lost)
        conversation.detach()
        text = ""
        // Resolve any pending withdrawal before returning the final partial.
        return closing ??= Promise.all([release(), controller?.stop()]).then(() => {
          controller?.captureClosed()
        })
      }
      function lost() { void cancel().catch(() => {}) }
      function check() {
        const current = verified()
        if (closing || disconnected.aborted || current?.principal !== identity.principal ||
            current?.origin !== identity.origin) {
          lost()
          throw Error("Pairing ended")
        }
      }
      function begin() {
        try {
          const current: CaptureState = state = { listening: false, level: 0, ended: false }
          next = {run, turn, source, ended(issue) { current.ended = true; current.issue = issue }}
          const receive = conversation.begin()
          release = grants.start(identity, token, controller ? "live" : "draft", event => {
            check()
            if (event.event === "listening") current.listening = true
            else if (event.event === "level") {
              if (typeof event.value === "number" && Number.isFinite(event.value))
                current.level = Math.max(0, Math.min(1, event.value))
              return
            }
            receive(event)
          })
        } catch (error) {
          lost()
          throw error
        } finally {
          next = undefined
        }
      }
      begin()
      disconnected.addEventListener("abort", lost, { once: true })
      return {
        run: String(run), turn: "1", cancel,
        get retract() { return retract },
        status() {
          check()
          return { ...state, paused }
        },
        async pause() {
          check()
          if (!controller || paused) throw Error("No active Live capture")
          paused = true
          conversation.detach()
          await grants.pause(identity, token)
          check()
          controller.captureClosed()
        },
        keepPaused() {
          check()
          if (!controller || !paused) throw Error("Not muted")
          grants.check(identity, token)
        },
        resume() {
          check()
          if (!controller || !paused) throw Error("Not muted")
          turn++
          begin()
          paused = false
          return {run:String(run),turn:String(turn)}
        },
        async push(packet: Uint8Array) {
          check()
          await grants.push(identity, token, packet)
          check()
        },
        async finish() {
          try {
            check()
            await grants.finish(identity, token)
            check()
            return text
          } finally { await cancel() }
        },
      }
    },
  }
}
