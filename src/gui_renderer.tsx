import { ComposerPill, Command, Plugin, SettingsPage, Slot, Store, type ComposerPillView } from "@opencode/plugin/gui"
import { Schema } from "effect"
import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { Voice } from "./ipc"
import { applyDictation, cleanTranscript, composerForSession, joinDictation, LiveDictation } from "./live_dictation"
import { desktopDraftEditor, replaceDesktopDraftSuffix } from "./desktop_draft"
import { PendingBuffer, mergePending } from "./pending_buffer"
import { createStallGuard } from "./stall_guard"
import { lastAssistantText } from "../read_last"
import { nameOf, resolveVoice, voiceSample } from "../voices"
import { VoiceLibrary, type CloneInfo } from "./voice_library"
import {
  READ_ALOUD_DEFAULT,
  isChosenReadAloud,
  isReadAloudUserOrigin,
  isReadAloudSurface,
  normalizeReadAloudState,
  planReadAloudWrite,
  reconcileReadAloud,
  shouldAdoptWriteReply,
  type ReadAloudDecision,
  type ReadAloudState,
  type ReadAloudUserOrigin,
} from "./read_aloud_prefs"
import { ReadAloudSync } from "./read_aloud_sync"
import { KeybindSync } from "./keybind_sync"
import {
  defaultStoredKeybinds,
  parseStoredKeybinds,
  type StoredVoiceKeybinds,
  type WireKeybindRecord,
} from "./keybind_record"
import { desktopCommandBind } from "./keybind_ui"
import { platformOf, type VoiceActionId, type VoiceBindOverrides } from "./keybinds"
import { hostEnv } from "./runtime_safe"
import { createDesktopLive, liveChatKey, liveConnection, sameLiveConnection, LiveDraftQueue,
  type DesktopLiveConnection, type DesktopLivePhase, type DesktopLiveTarget } from "./live_desktop"
import type { LiveDestinationInfo } from "../live_mode"

const liveGraphemes = new Intl.Segmenter(undefined, {granularity: "grapheme"})

function liveWordsLabel(text: string, status: "saying" | "queued" | "sending"): string {
  const prefix = status === "sending" ? "Sending…" : status === "queued" ? "Waiting…" : ""
  // The host caps the label at 260px and clips from the right. The SDK exposes
  // no width for the lane, so leave room for the pill chrome and other items
  // and budget wide characters conservatively. Prefer whole words.
  const budget = prefix ? 14 : 18
  const clipped = text.length > 512
  const sample = text.slice(-512).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ")
  const tail = clipped ? sample.replace(/^\S*/, "") : sample
  const words = tail.trim().split(/\s+/u)
  let start = words.length
  let remaining = budget
  while (start > 0) {
    remaining -= words[start - 1].replace(/[^\x20-\x7e]/gu, "xx").length
    if (remaining < (start > 1 || clipped ? 2 : 0)) break
    start--
    remaining-- // space before the next word
  }
  const latest = words.slice(start).join(" ")
  if (latest) return [prefix, start > 0 || clipped ? `… ${latest}` : latest].filter(Boolean).join(" ")

  // Some languages don't put spaces between words. For one long token use a
  // short suffix of complete characters rather than hiding the words entirely.
  const last = sample.trim().split(/\s+/u).at(-1) ?? ""
  const glyphs = Array.from(liveGraphemes.segment(last), value => value.segment)
  let suffix = ""
  remaining = budget - 2 // leave room for the leading ellipsis
  for (let i = glyphs.length - 1; i >= 0; i--) {
    remaining -= /^[\x20-\x7e]$/.test(glyphs[i]) ? 1 : 2
    if (remaining < 0) break
    suffix = glyphs[i] + suffix
  }
  return suffix ? [prefix, `… ${suffix}`].filter(Boolean).join(" ") : prefix || "Live · hearing you"
}

export const definition = Plugin.define({
  os: ["windows", "macos", "linux"],
  stores: {
    // Off by default: reading replies aloud is a visible choice, never a
    // surprise from a plugin install. The shared read-aloud file is the source
    // of truth; this store is the window's cache and keeps its original key.
    prefs: Store.global(
      Schema.Struct({
        readAloud: Schema.Boolean,
        voice: Schema.String,
        // Set only by an explicit user write. Legacy values lack both fields
        // and migrate to Off instead of re-enabling speech on load.
        readAloudOrigin: Schema.optional(Schema.String),
        readAloudUpdatedAt: Schema.optional(Schema.Number),
        // Live conversation. Live itself is never stored: it always starts Off.
        // Its mute is its own and never changes read-aloud.
        liveMuted: Schema.optional(Schema.Boolean),
        liveSilence: Schema.optional(Schema.Number),
      }),
      { readAloud: false, voice: "heart" },
    ),
  },
})

type Phase = "idle" | "starting" | "listening" | "transcribing" | "speaking" | "error"
type SpokenReply = { text: string; sessionID: string; visit?: object; voice: string; chunk: number }
type QueuedReply = { text: string; sessionID: string; visit?: object; voice?: string }
const SPEECH_QUEUE_LIMIT = 8
const SETTINGS_ID = "tui-voice"
// How often the window retries an unconfirmed startup On after the first retry.
const READ_ALOUD_GATE_RETRY_MS = 1000
// A local Ipc call must never leave the fail-closed path waiting forever.
const READ_ALOUD_IPC_TIMEOUT = "read-aloud ipc timeout"
const READ_ALOUD_IPC_TIMEOUT_MS = 5000
// The keybind read must never block setup or opening Settings indefinitely.
const KEYBIND_IPC_TIMEOUT = "keybind ipc timeout"
const KEYBIND_IPC_TIMEOUT_MS = 2000

function readAloudIpcTimeoutMs(): number {
  const raw = Number(hostEnv().TUI_VOICE_READ_ALOUD_IPC_TIMEOUT_MS)
  if (Number.isFinite(raw) && raw >= 10) return Math.min(Math.trunc(raw), 60_000)
  return READ_ALOUD_IPC_TIMEOUT_MS
}

/** Bound one keybind Ipc await so a missing main keeps the defaults. */
function withKeybindIpcTimeout<T>(work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(KEYBIND_IPC_TIMEOUT)), KEYBIND_IPC_TIMEOUT_MS)
    ;(timer as unknown as {unref?: () => void}).unref?.()
    work.then(
      value => { clearTimeout(timer); resolve(value) },
      error => { clearTimeout(timer); reject(error) },
    )
  })
}

/** Bound one local Ipc await so a hung call still reaches the retry/finally. */
function withReadAloudIpcTimeout<T>(work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(READ_ALOUD_IPC_TIMEOUT)), readAloudIpcTimeoutMs())
    ;(timer as unknown as {unref?: () => void}).unref?.()
    work.then(
      value => { clearTimeout(timer); resolve(value) },
      error => { clearTimeout(timer); reject(error) },
    )
  })
}

export const setup: Plugin.Setup<typeof definition> = (ctx) => {
  const voice = ctx.main(Voice)
  const readAloudSync = ctx.main(ReadAloudSync)
  const keybindSync = ctx.main(KeybindSync)
  const prefs = ctx.stores.prefs
  const [keybindRecord, setKeybindRecord] = createSignal<StoredVoiceKeybinds>(defaultStoredKeybinds())
  const [keybindStatus, setKeybindStatus] = createSignal<string>("loading")
  // The platform main reports with the record. Until it lands the renderer
  // detects it from `navigator`, so the registered chords already match the OS.
  const [keybindPlatform, setKeybindPlatform] = createSignal<string | undefined>(undefined)
  const [capturing, setCapturing] = createSignal(false)
  const keybinds = (): VoiceBindOverrides => keybindRecord().binds
  const keybindRulesPlatform = () => platformOf(keybindPlatform())

  /** Renderer diagnostics only; never throws while setup is running. */
  function logKeybind(problem: unknown, action = "read") {
    try {
      const sink = (globalThis as {console?: {warn?: (...args: unknown[]) => void}}).console
      sink?.warn?.(`tui-voice: keybind ${action} failed`, problem)
    } catch {}
  }

  /** Apply a record from main, validating it again in the window. */
  function applyKeybindRecord(record: WireKeybindRecord, platform: string | undefined): boolean {
    const parsed = parseStoredKeybinds(record, platformOf(platform))
    if (!parsed.ok) {
      logKeybind(`invalid record: ${parsed.reason}`, "read")
      setKeybindStatus(parsed.status)
      return false
    }
    setKeybindRecord(parsed.record)
    return true
  }

  let keybindToken = 0
  let latestKeybindApplied = 0
  let latestKeybindSave = 0

  /**
   * Load the shared record without blocking setup. The dialog and the command
   * getters already work with the defaults; a slow or failed read only means
   * the saved chords arrive later (or keep the defaults, with a log line).
   */
  async function refreshKeybinds(): Promise<void> {
    const token = ++keybindToken
    const current = () => !ctx.signal.aborted && token >= Math.max(latestKeybindApplied, latestKeybindSave)
    try {
      const reply = await withKeybindIpcTimeout(keybindSync.read({signal: ctx.signal}))
      if (!current()) return
      latestKeybindApplied = token
      if (reply.platform) setKeybindPlatform(reply.platform)
      if (reply.status === "ok" && !applyKeybindRecord(reply.record, reply.platform)) {
        setKeybindRecord(defaultStoredKeybinds())
        return
      }
      if (reply.status !== "ok") setKeybindRecord(defaultStoredKeybinds())
      setKeybindStatus(reply.status)
    } catch (error) {
      if (!current()) return
      latestKeybindApplied = token
      logKeybind(error)
      setKeybindRecord(defaultStoredKeybinds())
      setKeybindStatus("unavailable")
    }
  }

  /** Bound the UI wait without pretending to cancel the main-process write. */
  async function writeKeybind(action: VoiceActionId, value?: string): Promise<{ ok: boolean; error?: string }> {
    const token = latestKeybindSave = ++keybindToken
    const kind = value === undefined ? "reset" : "save"
    const options = {signal: ctx.signal}
    let work: ReturnType<typeof keybindSync.set> | undefined
    const refresh = () => { if (!ctx.signal.aborted) void refreshKeybinds() }
    try {
      work = value === undefined ? keybindSync.clear({action}, options) : keybindSync.set({action, value}, options)
      const reply = await withKeybindIpcTimeout(work)
      if (!reply.ok) {
        refresh()
        return {ok: false, error: reply.error ?? `Could not ${kind} the shortcut.`}
      }
      if (!ctx.signal.aborted && token === latestKeybindSave && token >= latestKeybindApplied && reply.record) {
        // Also fence off reads that started while this write was in flight.
        latestKeybindApplied = ++keybindToken
        if (reply.platform) setKeybindPlatform(reply.platform)
        if (applyKeybindRecord(reply.record, reply.platform)) setKeybindStatus(reply.status ?? "ok")
        else refresh()
      } else {
        refresh()
      }
      return {ok: true}
    } catch (error) {
      logKeybind(error, kind)
      const detail = String((error as Error)?.message ?? error)
      refresh()
      if (detail === KEYBIND_IPC_TIMEOUT) {
        // This read may also beat the write; reconcile again when it settles.
        void work?.then(refresh, refresh)
        return {ok: false, error: "The shortcut service did not answer. The result is unknown; checking saved shortcuts."}
      }
      return {ok: false, error: detail}
    }
  }

  void refreshKeybinds()

  const [phase, setPhase] = createSignal<Phase>("idle")
  const [listening, setListening] = createSignal(false)
  // The helper loads Whisper while recording already runs. It reports
  // `model` (loading) and later `ready-model`; this flag must clear on the
  // latter or on any end of the turn, never stay stuck on "Loading".
  const [modelLoading, setModelLoading] = createSignal(false)
  const [speaking, setSpeaking] = createSignal(false)
  const [preview, setPreview] = createSignal("")
  const [previewError, setPreviewError] = createSignal("")
  let speechRequest: string | undefined
  let spokenReply: SpokenReply | undefined
  let interruptedReply: SpokenReply | undefined
  const speechQueue: QueuedReply[] = []
  const [transcript, setTranscript] = createSignal("")
  const [detail, setDetail] = createSignal("")
  const [clones, setClones] = createSignal<readonly CloneInfo[]>([])
  const [models, setModels] = createSignal(true)
  const [cloning, setCloning] = createSignal(false)
  const [cloneStatus, setCloneStatus] = createSignal("")
  const [cloneError, setCloneError] = createSignal("")
  let countdown: ReturnType<typeof setInterval> | undefined
  let dictationSession = ""
  type DesktopTurn = {id: string; sessionID?: string; stage: "starting" | "listening" | "stopping"}
  let activeDictation: DesktopTurn | undefined
  let previewOwner: ReturnType<typeof chatComposer>
  let previewDetached = false
  let dictationDisposed = false
  let draftTurn: (DesktopTurn & {
    editor: HTMLElement
    live: LiveDictation
  }) | undefined
  const [draftAvailable, setDraftAvailable] = createSignal(false)
  const live = new LiveDictation()
  const pending = new PendingBuffer<{owner: NonNullable<typeof previewOwner>; writer: LiveDictation}>()
  const spoken = new Set<string>()

  // Only phase boundaries change the deadline; progress cannot extend a stop.
  const START_STALL_MS = 120_000
  const STOP_STALL_MS = 90_000
  const stall = createStallGuard(() => abandonDictation("Voice stopped responding and was reset."))
  const clearStall = () => stall.clear()
  const armStall = (ms: number) => stall.arm(ms)

  function clearDictationTurn() {
    clearStall()
    activeDictation = draftTurn = undefined
    dictationSession = ""
    setListening(false)
    setModelLoading(false)
    setDetail("")
    setTranscript("")
  }

  /** Drop the renderer's turn and abandon that exact backend reservation. */
  function abandonDictation(detail: string, cancelled = false) {
    const owned = activeDictation
    clearDictationTurn()
    previewOwner = undefined
    previewDetached = false
    live.reset()
    pending.clear()
    setPhase("idle")
    if (owned) void requestAbandon(owned)
    notify(cancelled ? "Voice cancelled" : "Voice reset", detail, cancelled ? "default" : "error")
  }

  async function requestAbandon(turn: DesktopTurn) {
    // A cleanup request cannot use the already-aborted component signal.
    try { await voice.dictation({action: "abandon", turnID: turn.id}) } catch {}
  }

  onCleanup(() => stall.dispose())
  onCleanup(() => {
    dictationDisposed = true
    if (activeDictation) void requestAbandon(activeDictation)
    activeDictation = undefined
    pending.clear()
    dictationSession = ""
    draftTurn = previewOwner = undefined
    previewDetached = false
    live.reset()
  })

  const activeVoice = () => resolveVoice(prefs.value.voice, clones())
  const readAloudVoice = () => nameOf(prefs.value.voice, clones())

  /** The host store as a normalised record; unmarked values are legacy. */
  const storedReadAloud = (): ReadAloudState => normalizeReadAloudState({
    readAloud: prefs.value.readAloud,
    updatedAt: prefs.value.readAloudUpdatedAt ?? 0,
    origin: prefs.value.readAloudOrigin,
    surface: "desktop",
  }, "desktop")

  /**
   * Fail closed: a value only counts when it carries a legal user origin and a
   * real timestamp. An unmarked legacy `true` reads as Off even before the
   * startup reconciliation has replaced the store, and never enables speech.
   */
  const readAloud = () => {
    const state = storedReadAloud()
    return isChosenReadAloud(state) ? state.readAloud : READ_ALOUD_DEFAULT
  }

  // Set only after the startup reconciliation (or a user write) has settled, so
  // a reply can never be read aloud from an unreconciled snapshot.
  let readAloudReady = false
  // Invalidates an in-flight read when a user write, remote event or adopted
  // stamp makes the snapshot stale.
  let readAloudSeq = 0
  // Strictly increasing request number for this window's ordered Ipc writes.
  let writeSeq = 0
  // Identifies this window instance. Main keeps its duplicate guard per token,
  // so a reload or second window is not denied by an earlier window's sequence.
  const surfaceToken = `desktop-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  let writeQueue: Promise<unknown> = Promise.resolve()

  function enqueueWrite<T>(task: () => Promise<T>): Promise<T> {
    const result = writeQueue.then(task, task)
    writeQueue = result.then(() => undefined, () => undefined)
    return result
  }

  /**
   * One gated shared write. Only a transient failure is retried; a stale,
   * invalid or no-op refusal is final because replaying the same action time
   * cannot win, and a retry would only delay the adoption of the winner.
   */
  async function sendReadAloudWrite(input: {
    readAloud: boolean
    updatedAt: number
    origin: ReadAloudUserOrigin
    surface: "desktop"
    from: boolean
    /** The shared record's action time, so a same-value newer choice confirms. */
    fromUpdatedAt?: number
  }): Promise<{ok: boolean; applied?: boolean; error?: string; state?: ReadAloudState; detail?: string}> {
    const final = new Set([
      "stale", "stale-intent", "unchanged", "not-a-user-origin", "invalid-surface", "missing-time",
    ])
    let last: {ok: boolean; applied?: boolean; error?: string; state?: ReadAloudState; detail?: string} =
      {ok: false}
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const reply = await withReadAloudIpcTimeout(
          readAloudSync.write({...input, seq: ++writeSeq, token: surfaceToken}),
        )
        last = {
          ok: reply.ok,
          applied: reply.applied,
          error: reply.error,
          state: reply.state ? normalizeReadAloudState(reply.state, "desktop") : undefined,
        }
      } catch (problem) {
        const detail = String((problem as Error)?.message ?? problem)
        last = {
          ok: false,
          error: detail === READ_ALOUD_IPC_TIMEOUT ? "io" : detail,
          detail,
        }
      }
      if (last.ok) break
      if (attempt === 0 && last.error && final.has(last.error)) break
      // A hung call already consumed the Ipc timeout; let the 1 s gate retry
      // make the next attempt instead of stacking a second multi-second wait.
      if (attempt === 0 && last.detail === READ_ALOUD_IPC_TIMEOUT) break
      if (attempt === 0) await new Promise(done => setTimeout(done, 150))
    }
    return last
  }

  function storeReadAloud(state: ReadAloudState) {
    prefs.set({
      ...prefs.value,
      readAloud: state.readAloud,
      readAloudOrigin: state.origin,
      readAloudUpdatedAt: state.updatedAt,
    })
  }

  /** Stop local speech when another surface turns read-aloud Off. */
  function applyRemoteOff() {
    speechQueue.length = 0
    interruptedReply = spokenReply
    if (speaking()) {
      void stopSpeaking().catch(() => notify("Read aloud", "Could not stop local speech.", "error"))
    }
  }

  /**
   * Adopt the record a write reply selected, including a refused reply whose
   * `state` is the newer winner. A reply only replaces a record this window has
   * not already moved past (`shouldAdoptWriteReply`), so a slow reply can never
   * rewind a newer event or write. An adopted Off stops ordinary playback.
   */
  function adoptWriteReply(state: ReadAloudState | undefined): boolean {
    if (!state) return false
    const next = normalizeReadAloudState(state, "desktop")
    if (!isChosenReadAloud(next)) return false
    const local = storedReadAloud()
    if (!shouldAdoptWriteReply(local, next)) return false
    readAloudSeq += 1
    storeReadAloud(next)
    // The user's own Off is stopped (and its reply captured) by `toggleAuto`;
    // only an adopted record that actually turns speech Off stops it here.
    if (!next.readAloud && local.readAloud) applyRemoteOff()
    return true
  }

  onCleanup(() => clearInterval(countdown))

  function notify(
    title: string,
    message?: string,
    variant: "default" | "success" | "error" = "default",
  ) {
    ctx.toast.show({ title, description: message, variant })
  }

  /**
   * The only path that changes the Desktop read-aloud value. The local store is
   * updated at once so the switch and the speech path agree; the shared file is
   * written through a serialized per-surface queue and the main-process gate.
   * A failed persist keeps this session's choice but never reports success and
   * never opens speech: an On is gated until its write (or a later retry/marked
   * read) is confirmed.
   */
  async function writeReadAloud(next: boolean, origin: ReadAloudUserOrigin): Promise<boolean> {
    const current = readAloud()
    const requestedAt = Date.now()
    const plan = planReadAloudWrite({
      surface: "desktop", origin, current, next, updatedAt: requestedAt,
    })
    if (!plan.ok) return false
    readAloudSeq += 1
    const intent = readAloudSeq
    // Off is always safe. On is not speech-ready until the shared file confirms
    // this exact record; a busy/io reply must leave the gate closed.
    readAloudReady = !next
    storeReadAloud({readAloud: plan.to, updatedAt: requestedAt, origin, surface: "desktop"})

    const response = await enqueueWrite(() => sendReadAloudWrite({
      readAloud: plan.to,
      updatedAt: requestedAt,
      origin,
      surface: "desktop",
      from: current,
    }))

    if (intent !== readAloudSeq) {
      // A newer user action owns readiness now; still adopt a newer winner so
      // this slower reply cannot rewind the store.
      if (response.ok || response.state) adoptWriteReply(response.state)
      return response.ok
    }

    if (response.ok) {
      adoptWriteReply(response.state)
      // This exact intent is persisted (or idempotently already on disk).
      readAloudReady = true
      return true
    }

    if ((response.error === "stale" || response.error === "stale-intent") && response.state) {
      // A newer choice on the other surface won. Show it instead of silently
      // keeping a value the shared file does not hold. An adopted winner is the
      // record the file holds, so it is safe to open the gate for it.
      if (adoptWriteReply(response.state)) {
        readAloudReady = true
        notify("Read aloud", "Another surface changed read-aloud; showing its value.", "default")
      }
      return false
    }

    notify("Read aloud",
      `Could not save read-aloud; ${next ? "On" : "Off"} may not survive a restart.`, "error")
    if (next) scheduleReadAloudReconcile(1, READ_ALOUD_GATE_RETRY_MS)
    return false
  }

  // One delayed retry when a startup mirror (or a user On) could not be confirmed.
  let reconcileRetry: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => { if (reconcileRetry) clearTimeout(reconcileRetry) })

  /** Arm the single pending gate retry; never loop unthrottled or stack timers. */
  function scheduleReadAloudReconcile(attempt: number, delay: number) {
    if (ctx.signal.aborted || reconcileRetry) return
    const timer = setTimeout(() => {
      reconcileRetry = undefined
      if (!ctx.signal.aborted) void reconcileReadAloudNow(attempt)
    }, delay)
    // A pending confirmation must not keep the host process alive on exit.
    ;(timer as unknown as {unref?: () => void}).unref?.()
    reconcileRetry = timer
  }

  /**
   * True when the shared record already holds this local value at an action time
   * at least as new as the local one. An Off value is always safe on its own.
   */
  function mirrorConfirmed(state: ReadAloudState | undefined): boolean {
    if (!state) return false
    const shared = normalizeReadAloudState(state, "desktop")
    const local = storedReadAloud()
    if (!isChosenReadAloud(shared) || !isChosenReadAloud(local)) return false
    return local.readAloud === shared.readAloud && local.updatedAt <= shared.updatedAt
  }

  /**
   * Read the shared choice, re-read the live store and apply the newest marked
   * choice. A token makes a snapshot from before a concurrent write inert, so
   * startup can never overwrite the user's choice. A failed read is fail-closed:
   * the legacy store is reconciled against no shared choice.
   *
   * Speech stays gated while a local On could not be confirmed in the shared
   * file. The mirror write is retried once; after that the gate opens only on a
   * successful read/write or a poll/event that carries the chosen record.
   */
  async function reconcileReadAloudNow(attempt = 0): Promise<void> {
    let decision: ReadAloudDecision | undefined
    let confirmed = false
    let persisted = false
    try {
      const token = readAloudSeq
      let shared: ReadAloudState | undefined
      try {
        const reply = await withReadAloudIpcTimeout(
          readAloudSync.read({signal: ctx.signal}),
        )
        if (ctx.signal.aborted || token !== readAloudSeq) return
        if (reply.found && typeof reply.readAloud === "boolean" &&
          typeof reply.updatedAt === "number") {
          shared = normalizeReadAloudState(reply, "desktop")
        }
      } catch {
        // Main or the shared file is unavailable; reconcile fail-closed below.
      }
      if (ctx.signal.aborted || token !== readAloudSeq) return

      // Read the store again after the await: a write that landed while the file
      // read was in flight is newer than the snapshot.
      const local = storedReadAloud()
      decision = reconcileReadAloud(local, shared, "desktop")

      if (decision.writeLocal) {
        readAloudSeq += 1
        storeReadAloud(decision)
        if (!decision.readAloud && speaking()) {
          speechQueue.length = 0
          interruptedReply = spokenReply
          void stopSpeaking().catch(() => {})
        }
      }
      if (decision.writeShared) {
        // The gate compares the value the shared file holds with the value this
        // local marker writes. `local.readAloud` is the destination, so passing
        // it here would be refused as `unchanged` for a local-newer marker.
        const from = shared ? shared.readAloud : READ_ALOUD_DEFAULT
        if (decision.reason === "migrate-legacy") {
          try {
            const reply = await withReadAloudIpcTimeout(readAloudSync.migrate())
            if (reply.ok) {
              confirmed = true
            } else if ((reply.error === "stale" || reply.error === "stale-intent") &&
              reply.state) {
              // A real choice raced the silent migration. Adopt its winner; the
              // window must not stay Off while the shared file holds On.
              const winner = normalizeReadAloudState(reply.state, "desktop")
              if (adoptWriteReply(winner)) {
                persisted = true
                confirmed = true
              } else {
                confirmed = !decision.readAloud
              }
            } else {
              // busy/io (or an unexpected refusal): Off is already safe; a newer
              // On will arrive through the main poll. On would stay gated.
              confirmed = !decision.readAloud
            }
          } catch {
            // A timeout/thrown Ipc is a failed persist: Off is already the local
            // value; a newer On arrives through the poll.
            confirmed = !decision.readAloud
          }
        } else if (shared && isChosenReadAloud(shared) &&
          shared.readAloud === decision.readAloud && shared.updatedAt === decision.updatedAt) {
          // Value and action time are already persisted; only the origin differs,
          // so even an `unchanged` reply cannot add anything.
          confirmed = true
        } else {
          const reply = await sendReadAloudWrite({
            readAloud: decision.readAloud,
            updatedAt: decision.updatedAt,
            origin: decision.origin as ReadAloudUserOrigin,
            surface: "desktop",
            from,
            // A missing or legacy file is time 0, so an Off re-statement still
            // persists its newer action time instead of being a no-op.
            fromUpdatedAt: shared ? shared.updatedAt : 0,
          })
          // A refused reply carries the winner. Adopt it even when this intent
          // lost, and stop ordinary speech if the winner is Off.
          if (adoptWriteReply(reply.state)) persisted = true
          confirmed = reply.ok || persisted || mirrorConfirmed(reply.state)
        }
      } else {
        // No mirror is needed: the shared file already holds the local choice.
        confirmed = true
      }
      if (decision.writeLocal && !decision.writeShared) {
        void readAloudSync.note({
          origin: decision.origin,
          from: local.readAloud,
          to: decision.readAloud,
          reason: decision.reason,
        }).catch(() => {})
      }
    } finally {
      if (!ctx.signal.aborted) {
        const localNow = storedReadAloud()
        if (!localNow.readAloud || persisted) {
          // Off is always safe, and an adopted winner is what the file holds.
          readAloudReady = true
        } else if (decision && localNow.readAloud === decision.readAloud &&
          localNow.updatedAt === decision.updatedAt && !decision.writeShared) {
          readAloudReady = true
        } else if (decision && localNow.readAloud === decision.readAloud &&
          localNow.updatedAt === decision.updatedAt) {
          // A newer event or user write owns the flag; only settle this decision.
          readAloudReady = confirmed
        }
        if (!readAloudReady) {
          // Keep trying while a local On is unconfirmed: a transient main or
          // filesystem outage must never leave read-aloud disabled forever. The
          // first retry is quick; later attempts follow the shared poll cadence.
          scheduleReadAloudReconcile(attempt + 1, attempt === 0 ? 250 : READ_ALOUD_GATE_RETRY_MS)
        }
      }
    }
  }

  // A newer TUI choice is pushed by main and applied here without a write back.
  const offReadAloudEvents = readAloudSync.on("changed", remote => {
    if (ctx.signal.aborted) return
    const shared = normalizeReadAloudState(remote, "desktop")
    if (!isChosenReadAloud(shared)) return
    const local = storedReadAloud()
    if (local.readAloud === shared.readAloud && local.updatedAt === shared.updatedAt &&
      local.origin === shared.origin) {
      // A poll that observed this exact chosen record confirms it is persisted.
      readAloudReady = true
      return
    }
    // An older event never rewinds a newer local choice; an exact tie follows
    // the shared file, matching the pure reconciler.
    if (isChosenReadAloud(local) && local.updatedAt > shared.updatedAt) return
    readAloudSeq += 1
    readAloudReady = true
    storeReadAloud(shared)
    if (!shared.readAloud) applyRemoteOff()
    void readAloudSync.note({
      origin: shared.origin,
      from: local.readAloud,
      to: shared.readAloud,
      reason: "shared-newer",
    }).catch(() => {})
  })
  onCleanup(offReadAloudEvents)

  void reconcileReadAloudNow()

  function chatComposer(sessionID: string) {
    const session = ctx.sessions.current()
    const screen = ctx.screen.current()
    const composer = composerForSession(sessionID, session?.id, screen?.composer)
    if (session && screen && composer) return {screen, composer, visit: session.visit}
  }

  // SDK 2.3.2 gives the screen mount and routing visit stable identities.
  // Composer has no editor ID; additionally require the same handle. If the
  // host swaps wrappers, do not infer ownership from matching draft text.
  function sameChatComposer(a: NonNullable<typeof previewOwner>, b: NonNullable<typeof previewOwner>) {
    return a.visit === b.visit && a.screen === b.screen && a.composer === b.composer
  }

  function liveDictation(text: string) {
    const owner = chatComposer(dictationSession)
    if (!owner || previewDetached) return
    if (previewOwner && !sameChatComposer(previewOwner, owner)) {
      previewDetached = true
      return
    }
    const {composer} = owner
    const current = composer.text()
    const edit = live.partialEdit(current, text)
    if (!edit) return
    // Prefer insert(): it keeps mention chips, attachments and the caret. Only
    // an open-phrase revision (no range-replace API in the host) uses setText.
    if (edit.append !== undefined) composer.insert(edit.append)
    else composer.setText(edit.full)
    previewOwner = owner
  }

  function deliver(text: string, sessionID: string) {
    if (dictationDisposed || ctx.signal.aborted) return
    // Whisper emits `[BLANK_AUDIO]` and similar markers for silent audio; they
    // are not speech and must never reach the draft or a notification.
    const typed = cleanTranscript(text)
    const painted = previewOwner
    const detached = previewDetached
    previewOwner = undefined
    previewDetached = false
    const session = ctx.sessions.current()
    const owner = chatComposer(sessionID)
    if (session && session.id !== sessionID) {
      live.reset()
      if (typed) notify("Voice", "This transcript belongs to another chat. Open it and dictate again.", "default")
      return
    }
    if (detached || (painted && (
      (session && session.visit !== painted.visit) || (owner && !sameChatComposer(painted, owner))
    ))) {
      live.reset()
      if (typed) notify("Voice", "The original draft changed. The final was not inserted.", "default")
      return
    }
    const composer = owner?.composer
    if (!composer) {
      // The message box is not available yet (for example a reply is running).
      // A painted turn must finish against its own writer and exact owner.
      // An unpainted turn has no revision to replay, only fresh draft text.
      if (painted) pending.setPreview(sessionID, text, {owner: painted, writer: live.fork()})
      else if (typed) pending.set(sessionID, typed)
      live.reset() // the turn ended; keep no stale hand-over state
      flushPending()
      return
    }
    if (!applyDictation(live, composer, text) && typed) {
      notify("Voice", "The transcript is ready, but the message box is not available.", "default")
    }
  }

  /** Insert a buffered final into its originating chat exactly once. */
  function flushPending() {
    if (dictationDisposed || ctx.signal.aborted) {
      pending.clear()
      return
    }
    // Read both reactive signals before any early return so createEffect keeps
    // tracking them even while the buffer is empty.
    const session = ctx.sessions.current()
    const screen = ctx.screen.current()
    const composer = screen?.composer
    if (previewOwner && session?.id === dictationSession && composer && screen &&
      !sameChatComposer(previewOwner, {composer, screen, visit: session.visit})) {
      previewDetached = true
    }
    const queued = pending.get()
    if (!queued || !session) return
    if (session.id !== queued.sessionID ||
      (queued.preview && queued.preview.owner.visit !== session.visit)) {
      // The originating chat is no longer routed; never leak into the new one.
      pending.clear()
      return
    }
    if (!composer || !screen) return
    const entry = pending.takeEntry(session.id)
    if (!entry) return
    if (entry.preview) {
      const {owner, writer} = entry.preview
      if (sameChatComposer(owner, {composer, screen, visit: session.visit})) {
        applyDictation(writer, composer, entry.text)
      } else if (cleanTranscript(entry.text)) {
        notify("Voice", "The original draft changed. The final was not inserted.", "default")
      }
      return
    }
    const current = composer.text()
    const next = mergePending(current, entry.text)
    if (next !== current) {
      if (current && next.startsWith(current)) composer.insert(next.slice(current.length))
      else composer.setText(next)
    }
    if (next !== current) composer.focus?.()
  }

  // Reactive delivery: the composer can appear after a reply finishes. Reading
  // both signals here re-runs the effect when the session screen or its routed
  // session changes, so a buffered final is delivered when its box returns.
  createEffect(flushPending)

  function currentDraftEditor() {
    return !ctx.sessions.current() && typeof document !== "undefined" ? desktopDraftEditor(document) : undefined
  }

  async function stopDictationTurn(turn: DesktopTurn) {
    if (activeDictation !== turn || turn.stage === "stopping") return
    turn.stage = "stopping"
    setListening(false)
    setPhase("transcribing")
    // Bound the wait even if the helper never reports the stop.
    armStall(STOP_STALL_MS)
    try {
      const result = await voice.dictation({action: "stop", turnID: turn.id}, {signal: ctx.signal})
      if (!result.ok && activeDictation === turn) throw new Error(result.error)
    } catch (error) {
      if (activeDictation === turn) abandonDictation(String(error))
    }
  }

  function startDraftTurn(editor: HTMLElement) {
    if (!editor.ownerDocument.getSelection() || typeof editor.ownerDocument.execCommand !== "function") {
      notify("Voice input unavailable", "This Desktop editor does not support native draft insertion.", "error")
      return
    }
    const live = new LiveDictation()
    live.start(editor.textContent ?? "")
    const turn: NonNullable<typeof draftTurn> = {id: crypto.randomUUID(), stage: "starting", editor, live}
    draftTurn = turn
    return startDictationTurn(turn)
  }

  async function startDictationTurn(turn: DesktopTurn) {
    activeDictation = turn
    setDetail("")
    setModelLoading(false)
    setPhase("starting")
    armStall(START_STALL_MS)
    try {
      // Reservation is made before lookup; neither control waits for this RPC.
      const result = await voice.dictation({
        action: "start", turnID: turn.id, ...(turn.sessionID ? {sessionID: turn.sessionID} : {}),
      }, {signal: ctx.signal})
      if (activeDictation !== turn) return
      if (!result.ok) throw new Error(result.error)
      if (draftTurn === turn && currentDraftEditor() !== draftTurn.editor) await stopDictationTurn(turn)
    } catch (error) {
      if (activeDictation !== turn) return
      abandonDictation(String(error))
      setPhase("error")
    }
  }

  function applyDraftTurn(turn: NonNullable<typeof draftTurn>, text: string, final: boolean) {
    const visible = cleanTranscript(text, {partial: !final})
    if (!final && !visible) return
    if (currentDraftEditor() !== turn.editor) {
      if (final && visible) notify("Voice", "The original draft is no longer open. No text was inserted.", "default")
      return
    }
    const current = turn.editor.textContent ?? ""
    const live = turn.live.fork()
    const result = final ? live.finish(current, text) : undefined
    const next = result
      ? result.action === "drop" ? undefined : result.action === "append" ? joinDictation(current, result.text) : result.text
      : live.partialEdit(current, text)?.full
    if (next === undefined || replaceDesktopDraftSuffix(turn.editor, current, next)) turn.live = live
    else if (final) notify("Voice", "The transcript could not be inserted into this draft.", "error")
  }

  async function toggleDictation() {
    if (dictationDisposed || ctx.signal.aborted) return
    if (!activeDictation && desktopLive.busy) {
      // Live owns the single microphone reservation while it is On.
      notify("Voice", "Live conversation is using the microphone. Turn it off to dictate.", "default")
      return
    }
    if (activeDictation) {
      if (activeDictation.stage === "stopping") {
        abandonDictation("Transcription cancelled; the final was not inserted.", true)
        return
      }
      return stopDictationTurn(activeDictation)
    }
    const session = ctx.sessions.current()
    if (!session) {
      const editor = currentDraftEditor()
      if (editor && !listening() && phase() !== "transcribing" && phase() !== "starting") {
        return startDraftTurn(editor)
      }
      notify("Voice", "Open a chat or its New Session composer to dictate.", "default")
      return
    }
    // A new turn supersedes any buffered final from an earlier turn.
    pending.clear()
    dictationSession = session.id
    previewOwner = undefined
    previewDetached = false
    live.start(chatComposer(session.id)?.composer.text() ?? "")
    setTranscript("")
    return startDictationTurn({id: crypto.randomUUID(), sessionID: session.id, stage: "starting"})
  }

  async function speak(
    text: string,
    sessionID: string,
    previewID?: string,
    resume?: SpokenReply,
    queuedVoice?: string,
  ) {
    const value = text.trim()
    if (!value) return
    const requestID = crypto.randomUUID()
    speechRequest = requestID
    const selected = previewID ?? resume?.voice ?? queuedVoice ?? activeVoice()
    spokenReply = previewID ? undefined : {
      text: value, sessionID, visit: ctx.sessions.current()?.visit, voice: selected, chunk: resume?.chunk ?? 0,
    }
    setPreview(previewID ?? "")
    setPreviewError("")
    if (!listening() && phase() !== "starting" && phase() !== "transcribing") setPhase("speaking")
    setSpeaking(true)
    try {
      const result = await voice.speak(
        { text: value, sessionID, voice: selected, requestID, startChunk: spokenReply?.chunk },
        { signal: ctx.signal },
      )
      if (!result.ok) finishSpeech(requestID, result.error ?? "Could not start local speech.")
    } catch (error) {
      finishSpeech(requestID, String((error as Error)?.message ?? error))
    }
  }

  function finishSpeech(requestID: string, error?: string) {
    if (speechRequest !== requestID) return
    const wasPreview = Boolean(preview())
    speechRequest = undefined
    spokenReply = undefined
    setPreview("")
    setSpeaking(false)
    if (phase() === "speaking") setPhase(error && !wasPreview ? "error" : "idle")
    if (error && wasPreview) setPreviewError(error)
    else if (error) notify("Read aloud failed", error, "error")
    // A new completed line must never cut off the current reply. If another
    // auto-read arrived while this one played, start it now that the player is
    // idle.
    flushSpeechQueue()
  }

  function queueReply(text: string, sessionID: string) {
    const value = text.trim()
    if (!value) return
    if (speechQueue.length >= SPEECH_QUEUE_LIMIT) speechQueue.shift()
    speechQueue.push({
      text: value,
      sessionID,
      visit: ctx.sessions.current()?.visit,
      voice: activeVoice(),
    })
  }

  function flushSpeechQueue() {
    // Live owns the speaker while it is on or finishing; its idle edge flushes.
    if (speechRequest || speaking() || desktopLive.busy) return
    if (!readAloud()) {
      speechQueue.length = 0
      return
    }
    const session = ctx.sessions.current()
    while (speechQueue.length) {
      const next = speechQueue.shift()!
      if (!session || next.visit !== session.visit || next.sessionID !== session.id) continue
      void speak(next.text, next.sessionID, undefined, undefined, next.voice)
      return
    }
  }

  async function stopSpeaking() {
    const requestID = speechRequest
    speechQueue.length = 0
    if (!requestID) return
    finishSpeech(requestID)
    await voice.stopSpeech({ requestID }, { signal: ctx.signal })
  }

  async function readLast() {
    if (desktopLive.busy) {
      // Live owns the speaker while it is on; replacing its phrase would cut it off.
      notify("Read aloud", "Live conversation is speaking replies. Turn Live off to read the last reply.", "default")
      return
    }
    const session = ctx.sessions.current()
    if (!session) {
      notify("Read aloud", "Open a chat to read its last reply.", "default")
      return
    }
    if (speaking()) {
      speechQueue.length = 0
      interruptedReply = undefined
      await stopSpeaking()
      return
    }
    speechQueue.length = 0
    const messages = session.server.data.session.message.list(session.id)
    const text = lastAssistantText(messages as any[])
    if (!text) {
      notify("Read aloud", "This chat has no completed reply yet.", "default")
      return
    }
    await speak(text, session.id)
  }

  async function toggleAuto(origin: ReadAloudUserOrigin, next = !readAloud()): Promise<void> {
    // A same-state callback is a no-op: the gate refuses it before any store,
    // shared-file or speech work happens.
    const saved = await writeReadAloud(next, origin)
    // A newer remote choice won while this write was queued; leave its state.
    if (readAloud() !== next) return
    speechQueue.length = 0
    if (saved) {
      notify("Read aloud", next ? "New replies will be read aloud." : "New replies will stay silent.", "default")
    }
    if (!next) {
      interruptedReply = spokenReply
      if (speaking()) void stopSpeaking().catch(() => notify("Read aloud", "Could not stop local speech.", "error"))
    } else if (saved && readAloudReady) {
      // Resume only after this On is confirmed. A failed/unresolved persist
      // keeps speech gated, so the interrupted reply is not replayed.
      const pending = interruptedReply
      interruptedReply = undefined
      if (pending && pending.visit === ctx.sessions.current()?.visit) {
        void speak(pending.text, pending.sessionID, undefined, pending)
      }
    }
  }

  function selectVoice(id: string) {
    prefs.set({ ...prefs.value, voice: id })
    previewVoice(id)
  }

  // ---- Live conversation (owner decision 2026-12-04) -----------------------
  // Off until the user turns it on. Speech stays local; finalized turns go to
  // the model selected in the open chat, which can be a cloud model.
  const [liveOn, setLiveOn] = createSignal(false)
  const [livePhase, setLivePhase] = createSignal<DesktopLivePhase>("idle")
  const [liveDestination, setLiveDestination] = createSignal<LiveDestinationInfo | null>(null)
  const [liveTarget, setLiveTarget] = createSignal<DesktopLiveTarget | null>(null)
  const keepLiveAcrossChats = Boolean(Slot && typeof ctx.tabs?.open === "function"
    && typeof ctx.sessions.list === "function")
  const liveMuted = () => prefs.value.liveMuted === true
  const liveSilence = () => {
    const value = prefs.value.liveSilence
    return typeof value === "number" && Number.isFinite(value) ? Math.min(5, Math.max(0.2, value)) : 0.8
  }
  const liveDrafts = new LiveDraftQueue()

  // Preview text belongs to the original Live run. The composer lane reads it
  // as a label; the editor remains entirely in the user's hands.
  const [liveCaption, setLiveCaption] = createSignal<{
    chatKey: string; label: string; connection: DesktopLiveConnection
  } | null>(null)
  function showLiveWords(chatKey: string, text: string, status: "saying" | "queued" | "sending", connection: DesktopLiveConnection) {
    setLiveCaption(text.trim() ? {chatKey, label: liveWordsLabel(text, status), connection} : null)
  }

  /**
   * Unsent Live words land in their own chat's draft, never another chat's.
   * Compare the live connection as well as the two IDs. A replacement server
   * connection can reuse both IDs without owning the original transcript.
   */
  function flushLiveDrafts() {
    const session = ctx.sessions.current()
    const key = liveChatKey(session)
    const connection = liveConnection(session)
    if (!session || !key || !connection || !liveDrafts.has(key, connection)) return
    const composer = chatComposer(session.id)?.composer
    if (!composer) return
    const text = liveDrafts.take(key, connection)
    if (!text) return
    const current = composer.text()
    const next = mergePending(current, text)
    if (next === current) return
    if (current && next.startsWith(current)) composer.insert(next.slice(current.length))
    else composer.setText(next)
    composer.focus?.()
  }
  /** Live owns the microphone and speaker: finish manual dictation and stop ordinary speech first. */
  async function prepareLive() {
    const turn = activeDictation
    if (turn) {
      if (turn.stage !== "stopping") void stopDictationTurn(turn)
      notify("Voice", "Finishing dictation into the draft before starting Live conversation…", "default")
      const deadline = Date.now() + STOP_STALL_MS
      while (activeDictation && Date.now() < deadline && !ctx.signal.aborted) {
        await new Promise(resolve => setTimeout(resolve, 100))
      }
      if (activeDictation) throw new Error("Dictation is still finishing. Try Live conversation again in a moment.")
    }
    speechQueue.length = 0
    interruptedReply = undefined
    await stopSpeaking().catch(() => {})
  }

  const desktopLive = createDesktopLive({
    host: ctx,
    keepAcrossChats: keepLiveAcrossChats,
    onTarget: setLiveTarget,
    voice: voice as any,
    voiceId: () => activeVoice(),
    silence: liveSilence,
    // Host toasts have no warning variant; the cloud notice keeps its wording.
    notify: (title, message, variant) => notify(title, message, variant === "warning" ? "default" : variant),
    onPhase: setLivePhase,
    onActive: active => {
      if (!active) setLiveCaption(null)
      setLiveOn(active)
    },
    // Live released the speaker on whatever path (stop, failure, refused
    // start): play the ordinary replies that waited for it.
    onReleased: () => flushSpeechQueue(),
    onDestination: setLiveDestination,
    restoreDraft: (chatKey, text, connection) => {
      liveDrafts.add(chatKey, text, connection)
      flushLiveDrafts()
    },
    view: showLiveWords,
    beforeStart: prepareLive,
    newID: () => crypto.randomUUID(),
    signal: ctx.signal,
    allowPrivateNetwork: hostEnv().TUI_VOICE_LIVE_ALLOW_PRIVATE === "1",
  })
  desktopLive.setMuted(liveMuted())
  onCleanup(() => { void desktopLive.stop(false) })


  // Track the pin from the moment Live starts, so closing its tab or losing
  // its server is detected even before the first navigation.
  createEffect(() => {
    liveTarget()
    ctx.sessions.current()
    ctx.screen.current()?.composer?.model?.()
    flushLiveDrafts()
    desktopLive.checkRoute()
  })

  function toggleLive() {
    if (ctx.signal.aborted) return
    return desktopLive.toggle()
  }

  function setLiveMuted(next: boolean) {
    prefs.set({ ...prefs.value, liveMuted: next })
    desktopLive.setMuted(next)
  }

  function setLiveSilence(seconds: number) {
    prefs.set({ ...prefs.value, liveSilence: Math.min(5, Math.max(0.2, seconds)) })
  }

  const liveLabel = () => {
    switch (livePhase()) {
      case "starting": return "Starting Live…"
      case "listening": return "Live · listening"
      case "transcribing": return "Live · hearing you"
      case "thinking": return "Live · thinking"
      case "speaking": return "Live · speaking"
      case "error": return "Live · stopped"
      default: return "Live"
    }
  }

  async function refreshClones() {
    try {
      const result = await voice.clones({ signal: ctx.signal })
      setClones(result.clones)
      setModels(result.models)
      // A saved id whose clone was removed falls back to Heart instead of
      // failing every later read-aloud.
      const resolved = resolveVoice(prefs.value.voice, result.clones)
      if (resolved !== prefs.value.voice) prefs.set({ ...prefs.value, voice: resolved })
    } catch {
      // Main is not ready yet; the next open retries.
    }
  }

  function beginCountdown(seconds: number) {
    clearInterval(countdown)
    let left = Math.max(0, Math.round(seconds))
    setCloneStatus(left > 0 ? `Recording… ${left}s left` : "Recording…")
    countdown = setInterval(() => {
      left -= 1
      if (left <= 0) {
        clearInterval(countdown)
        countdown = undefined
        setCloneStatus("Finishing the sample…")
        return
      }
      setCloneStatus(`Recording… ${left}s left`)
    }, 1000)
  }

  function stopCountdown() {
    clearInterval(countdown)
    countdown = undefined
  }

  function previewVoice(id: string) {
    if (desktopLive.busy) {
      setPreviewError("Live conversation is using the speaker. Turn Live off to preview voices.")
      return
    }
    speechQueue.length = 0
    void speak(voiceSample(id, clones()), ctx.sessions.current()?.id ?? "", id)
  }

  function stopPreview() {
    if (preview()) void stopSpeaking().catch(() => setPreviewError("Could not stop the preview."))
  }

  async function recordClone(name: string, seconds: number) {
    setCloneError("")
    setCloneStatus("Opening the microphone…")
    setCloning(true)
    try {
      const result = await voice.recordClone({ name, seconds }, { signal: ctx.signal })
      if (!result.ok) {
        setCloning(false)
        stopCountdown()
        setCloneStatus("")
        setCloneError(result.error ?? "Could not start the recording.")
      }
    } catch (problem) {
      setCloning(false)
      stopCountdown()
      setCloneStatus("")
      setCloneError(String((problem as Error)?.message ?? problem))
    }
  }

  async function setupCloning() {
    setCloneError("")
    setCloneStatus("Downloading the cloning models…")
    setCloning(true)
    try {
      const result = await voice.setupClones({ signal: ctx.signal })
      if (!result.ok) {
        setCloning(false)
        setCloneStatus("")
        setCloneError(result.error ?? "Could not install the cloning models.")
      }
    } catch (problem) {
      setCloning(false)
      setCloneStatus("")
      setCloneError(String((problem as Error)?.message ?? problem))
    }
  }

  async function importClone(name: string, path: string) {
    setCloneError("")
    setCloneStatus("Reading the recording…")
    setCloning(true)
    try {
      const result = await voice.importClone({ name, path }, { signal: ctx.signal })
      if (!result.ok) {
        setCloning(false)
        setCloneStatus("")
        setCloneError(result.error ?? "Could not import the recording.")
      }
    } catch (problem) {
      setCloning(false)
      setCloneStatus("")
      setCloneError(String((problem as Error)?.message ?? problem))
    }
  }

  async function removeClone(id: string) {
    try {
      const result = await voice.removeClone({ id }, { signal: ctx.signal })
      if (!result.ok) {
        notify("Local voices", result.error ?? "Could not remove that voice.", "error")
      }
      await refreshClones()
    } catch (problem) {
      notify("Local voices", String((problem as Error)?.message ?? problem), "error")
    }
  }

  function openVoiceSettings() {
    ctx.layout.settings(SETTINGS_ID)
  }

  ctx.add(SettingsPage, {
    id: SETTINGS_ID,
    icon: "outline-audio",
    title: "Voice",
    entries: [{ id: SETTINGS_ID, title: "Voice", keywords: "voice microphone dictation read aloud speech cloned voices shortcuts keybinds" }],
    render: () => (
      <VoiceLibrary
        ctx={ctx}
        onOpen={() => {
          void refreshKeybinds()
          void refreshClones()
        }}
        current={activeVoice}
        currentName={readAloudVoice}
        preview={preview}
        previewError={previewError}
        onStopPreview={stopPreview}
        clones={clones}
        models={models}
        busy={cloning}
        status={cloneStatus}
        error={cloneError}
        readAloud={readAloud}
        onSetReadAloud={next => toggleAuto("desktop-tab", next)}
        liveOn={liveOn}
        livePhase={liveLabel}
        onSetLive={next => void desktopLive.set(next)}
        liveMuted={liveMuted}
        onSetLiveMuted={setLiveMuted}
        liveSilence={liveSilence}
        onSetLiveSilence={setLiveSilence}
        liveDestination={liveDestination}
        keybinds={keybinds}
        keybindStatus={keybindStatus}
        onCaptureChange={active => setCapturing(active)}
        onSaveKeybind={writeKeybind}
        onResetKeybind={writeKeybind}
        onPick={id => selectVoice(id)}
        onPreview={id => previewVoice(id)}
        onRecord={(name, seconds) => void recordClone(name, seconds)}
        onSetup={() => void setupCloning()}
        onImport={(name, path) => void importClone(name, path)}
        onRemove={id => void removeClone(id)}
        onCancel={() => {
          setCloning(false)
          stopCountdown()
          setCloneStatus("")
          void voice.stopClone({ signal: ctx.signal })
        }}
      />
    ),
  })

  voice.on("dictation", event => {
    if (dictationDisposed || ctx.signal.aborted) return
    const turn = activeDictation
    if (!turn || event.turnID !== turn.id || event.sessionID !== turn.sessionID) return
    const draft = draftTurn
    if (event.phase === "ready" || event.phase === "error" || event.phase === "idle") {
      clearDictationTurn()
      setPhase(event.phase === "error" ? "error" : "idle")
      if (event.phase === "ready") {
        if (draft) applyDraftTurn(draft, event.text || "", true)
        else if (turn.sessionID) deliver(event.text || "", turn.sessionID)
      } else {
        previewOwner = undefined
        previewDetached = false
        live.reset()
        if (event.phase === "error") notify("Voice input failed", event.detail, "error")
      }
      return
    }
    if (turn.stage === "stopping") return // late progress cannot wake or disarm it
    if (event.phase === "ready-model") {
      setModelLoading(false)
      setDetail("")
      return
    }
    if (event.phase === "listening") {
      turn.stage = "listening"
      clearStall()
      setListening(true)
      setPhase("listening")
      setDetail(event.detail || "")
    } else if (event.phase === "partial") {
      if (draft) applyDraftTurn(draft, event.text || "", false)
      else {
        setTranscript(cleanTranscript(event.text || "", { partial: true }))
        liveDictation(event.text || "")
      }
    } else if (event.phase === "model") {
      // Recording is already running; keep the listening state and add the notice.
      setModelLoading(true)
    }
  })

  voice.on("speech", event => {
    if (event.requestID !== speechRequest) return
    if (event.phase === "playing" && spokenReply && typeof event.chunk === "number") spokenReply.chunk = event.chunk
    else if (event.phase === "ready") finishSpeech(event.requestID)
    else if (event.phase === "error") finishSpeech(event.requestID, event.detail ?? "Local speech failed.")
  })

  voice.on("clone", event => {
    if (event.phase === "starting") {
      setCloneError("")
      setCloning(true)
      setCloneStatus("Opening the microphone…")
      return
    }
    if (event.phase === "setting-up") {
      setCloning(true)
      setCloneError("")
      setCloneStatus("Downloading the cloning models (about 125 MB)…")
      return
    }
    if (event.phase === "setup-ready") {
      setCloning(false)
      setCloneStatus("")
      setCloneError("")
      void refreshClones()
      notify("Local voices", "Voice cloning is ready.", "success")
      return
    }
    if (event.phase === "recording") {
      beginCountdown(event.seconds ?? 20)
      return
    }
    if (event.phase === "ready") {
      setCloning(false)
      stopCountdown()
      setCloneStatus("")
      setCloneError("")
      const label = event.name || "The new voice"
      void refreshClones().then(() => {
        notify("Local voices", `${label} is ready.`, "success")
      })
      return
    }
    if (event.phase === "error") {
      setCloning(false)
      stopCountdown()
      setCloneStatus("")
      setCloneError(event.detail || event.error || "Could not create that voice.")
    }
  })

  void refreshClones()

  // Read a new completed reply once, only when this window's chat produced it
  // and the user turned read-aloud on. Startup history never plays.
  createEffect(() => {
    const session = ctx.sessions.current()
    const visit = session?.visit
    if (spokenReply && spokenReply.visit !== visit) void stopSpeaking().catch(() => {})
    if (interruptedReply && interruptedReply.visit !== visit) interruptedReply = undefined
    speechQueue.splice(0, speechQueue.length, ...speechQueue.filter(item => item.visit === visit))
    if (!session) return
    const off = session.server.data.on("session.text.ended", event => {
      // The reconciliation flag is the gate: a reply can never be spoken from a
      // snapshot that has not been compared with the shared file yet.
      if (!readAloudReady || !readAloud()) return
      if (ctx.sessions.current()?.visit !== visit) return
      if (event.data.sessionID !== session.id) return
      // Live speaks its own replies as a spoken summary; ordinary read-aloud
      // never speaks them a second time.
      if (desktopLive.ownsMessage(liveChatKey(session), event.data.assistantMessageID)) return
      const key = `${session.key}:${event.data.assistantMessageID}:${event.data.ordinal}`
      if (spoken.has(key)) return
      spoken.add(key)
      if (spoken.size > 1024) spoken.delete(spoken.values().next().value!)
      const text = String(event.data.text || "")
      // Never interrupt the reply already playing; queue this one and start it
      // when the current speech reports ready. Explicit read-last still stops.
      // While Live owns the speaker (on, or still finishing), an ordinary reply
      // waits in the same queue and plays once Live releases it.
      if (speechRequest || speaking() || desktopLive.busy) {
        queueReply(text, session.id)
        return
      }
      void speak(text, session.id)
    })
    onCleanup(off)
  })

  // This is the host's bottom slot, not an overlay or a mutation of the
  // composer UI. Mounted chats keep their existing ComposerPill.
  if (Slot) ctx.add(Slot, {
    at: "window.bottom",
    render: () => {
      createEffect(() => {
        const mounted = ctx.sessions.current()
        ctx.router?.path()
        const update = () => {
          const editor = currentDraftEditor()
          setDraftAvailable(!mounted && !!editor)
          if (draftTurn && editor !== draftTurn.editor) void stopDictationTurn(draftTurn)
        }
        update()
        if (mounted || typeof MutationObserver === "undefined" || typeof document === "undefined" || !document.body) return
        const observer = new MutationObserver(update)
        observer.observe(document.body, {
          childList: true, subtree: true, attributes: true,
          attributeFilter: ["hidden", "inert", "aria-hidden", "contenteditable", "dir"],
        })
        onCleanup(() => observer.disconnect())
      })
      const backgroundLive = () => {
        const target = liveTarget()
        return keepLiveAcrossChats && liveOn() && target && target.chatKey !== liveChatKey(ctx.sessions.current())
          ? target : null
      }
      return (
        <>
          <Show when={backgroundLive()}>
            {(target: () => DesktopLiveTarget) => (
              <div
                data-tui-voice="live-background"
                style={{
                  padding: "8px 12px",
                  "border-top": "0.5px solid var(--v2-border-border-base, #0000001a)",
                  display: "flex",
                  "flex-wrap": "wrap",
                  "align-items": "center",
                  gap: "8px",
                }}
              >
                <span role="status" style={{
                  "font-size": "13px",
                  "font-weight": "440",
                  color: "var(--v2-text-text-base, #161616)",
                  "overflow-wrap": "anywhere",
                }}>Live is on in {target().title}</span>
                <ctx.ui.Button size="small" variant="neutral" onClick={() => {
                  const {id, serverID} = target()
                  ctx.tabs.open({server: serverID, id}, {focus: true})
                }}>Return to chat</ctx.ui.Button>
                <ctx.ui.Button size="small" variant="ghost" onClick={() => void desktopLive.stop()}>
                  Turn Live off
                </ctx.ui.Button>
              </div>
            )}
          </Show>
          <Show when={!ctx.sessions.current() && draftAvailable()}>
            <div style={{display: "flex", "justify-content": "center"}}>
              <ctx.ui.Button
                size="small"
                variant="ghost-muted"
                icon="outline-audio"
                onClick={() => void toggleDictation()}
              >
                {phase() === "transcribing" ? "Cancel transcription" :
                  phase() === "starting" ? (modelLoading() ? "Stop dictation (loading voice model…)" : detail() || "Stop dictation (opening mic…)") :
                    listening() ? "Stop dictation (listening…)" : "Start dictation"}
              </ctx.ui.Button>
            </div>
          </Show>
        </>
      )
    },
  })

  ctx.add(ComposerPill, {
    id: "voice",
    order: 10,
    show: (input): ComposerPillView => {
      const active = listening() || phase() === "starting" || phase() === "transcribing"
      const live = liveOn()
      const caption = live ? liveCaption() : null
      const routed = input?.session
      const visible = caption && desktopLive.showsWordsIn(routed) &&
        caption.chatKey === liveChatKey(routed) && sameLiveConnection(caption.connection, liveConnection(routed))
      const label = live
        ? visible ? caption.label : liveLabel()
        : phase() === "transcribing"
          ? "Transcribing…"
          : phase() === "starting"
            ? modelLoading() ? "Loading voice model…" : detail() || "Opening mic…"
            : listening()
              ? modelLoading() ? "Listening · loading model…" : "Listening…"
              : speaking()
                ? "Reading aloud"
                : "Voice"
      return {
        label,
        icon: live ? "speech-bubble" : "outline-audio",
        tone: live ? (livePhase() === "speaking" ? "success" : "warning") : listening() ? "warning" : speaking() ? "success" : undefined,
        title: "Local voice",
        rows: [
          {
            id: "dictate",
            label: phase() === "transcribing"
              ? "Cancel transcription"
              : active ? "Stop dictation" : "Start dictation",
            icon: phase() === "transcribing" ? "circle-ban-sign" : "outline-audio",
            detail: transcript() ? transcript().slice(-60) : undefined,
            run: () => void toggleDictation(),
          },
          {
            id: "live",
            label: live ? "Stop Live conversation" : "Start Live conversation",
            icon: live ? "stop" : "speech-bubble",
            detail: live
              ? liveDestination()?.cloud ? `${liveLabel()} · cloud model` : liveLabel()
              : "Hands-free chat with this chat's model",
            run: () => void toggleLive(),
          },
          ...(live ? [{
            id: "live-mute",
            label: `Live reply sound: ${liveMuted() ? "Off" : "On"}`,
            icon: (liveMuted() ? "circle-ban-sign" : "circle-check") as "circle-ban-sign" | "circle-check",
            run: () => setLiveMuted(!liveMuted()),
          }] : []),
          {
            id: "read",
            label: speaking() ? "Stop reading" : "Read last reply",
            icon: speaking() ? "stop" : "outline-wave-audio",
            run: () => void readLast(),
          },
          {
            id: "auto",
            label: `Read replies aloud: ${readAloud() ? "On" : "Off"}`,
            icon: readAloud() ? "circle-check" : "circle-ban-sign",
            run: () => toggleAuto("pill-row"),
          },
          {
            id: "settings",
            label: "Voice settings",
            icon: "settings-gear",
            detail: readAloudVoice(),
            run: openVoiceSettings,
          },
        ],
      }
    },
  })

  ctx.add(Command, (): Command => ({
    id: "dictate",
    title: "Voice: start or stop dictation",
    description: "Local microphone input, inserted into the prompt for review",
    keywords: "microphone speech transcribe",
    section: "prompt",
    bind: desktopCommandBind(keybinds(), "dictate", keybindRulesPlatform()) ?? undefined,
    editable: true,
    slash: { name: "voice" },
    run: () => {
      // A capture armed in the Keybinds tab owns the keyboard. Returning false
      // declines the key the host's capture-phase dispatcher already saw.
      if (capturing()) return false
      void toggleDictation()
    },
  }))

  ctx.add(Command, (): Command => ({
    id: "read-last",
    title: "Voice: read the last reply aloud",
    description: "Speak the last completed assistant reply with the local voice",
    keywords: "speak speech tts listen",
    section: "session",
    bind: desktopCommandBind(keybinds(), "read-last", keybindRulesPlatform()) ?? undefined,
    slash: { name: "read-last" },
    run: () => {
      if (capturing()) return false
      return readLast()
    },
  }))

  ctx.add(Command, (): Command => ({
    id: "read-aloud",
    title: "Voice: toggle reading replies aloud",
    description: "Read each new completed reply once with the local voice",
    keywords: "mute speaker auto",
    section: "session",
    bind: desktopCommandBind(keybinds(), "read-aloud", keybindRulesPlatform()) ?? undefined,
    run: () => {
      if (capturing()) return false
      return toggleAuto("command")
    },
  }))

  ctx.add(Command, (): Command => ({
    id: "live",
    title: "Voice: start or stop Live conversation",
    description: "Hands-free spoken chat with this chat's model; speech stays on this machine",
    keywords: "live conversation hands-free talk speak realtime",
    section: "session",
    bind: desktopCommandBind(keybinds(), "live", keybindRulesPlatform()) ?? undefined,
    slash: { name: "voice-live" },
    run: () => {
      if (capturing()) return false
      // Never keep the command pending for the whole run; the toggle decides
      // On or Off from the state readable now.
      void toggleLive()
    },
  }))

  ctx.add(Command, (): Command => ({
    id: "voices",
    title: "Voice: local voices and cloned voices",
    description: "Pick a read-aloud voice, record a new voice from the mic, or remove a clone",
    keywords: "clone timbre speaker voice library",
    section: "session",
    bind: desktopCommandBind(keybinds(), "voices", keybindRulesPlatform()) ?? undefined,
    slash: { name: "voices" },
    run: () => {
      if (capturing()) return false
      openVoiceSettings()
    },
  }))
}
