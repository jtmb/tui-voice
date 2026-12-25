import { Plugin, usePlugin } from "@opencode/plugin/tui"
import { createEffect, createSignal, For, onCleanup, Show } from "solid-js"
import { spawn, execFileSync, type ChildProcess } from "node:child_process"
import { closeSync, mkdirSync, openSync, readFileSync, rmSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { readLastReply } from "./read_last"
import { jsonLines, LiveDraft, locateComposer } from "./live_draft"
import type { DraftOrigin } from "./live_draft"
import { DraftQueue } from "./src/draft_queue"
import { createOpenCodeLiveAdapter } from "./opencode_live"
import { LiveConversationMode, type LiveCapture } from "./live_mode"
import { fitLiveCaption, registerLiveCaption, type LiveCaption } from "./live_caption"
import { killTree } from "./src/helper_control"
import { cancelDictationTurn, stopVoiceHelper } from "./src/voice_control"
import { liveCloudWarning, liveDestinationDetail, liveDestinationLabel, type LiveDestination } from "./src/live_destination"
import { liveToggleAction } from "./src/live_toggle"
import { unloadVoiceModels } from "./src/voice_unload"
import {
  DEFAULT_VOICE_IDLE_MINUTES,
  VOICE_IDLE_CHOICES,
  nextVoiceIdle,
  voiceIdleLabel,
} from "./src/voice_idle"
import { SETTINGS_TABS, stepTab, tabOf, type SettingsTabId } from "./src/settings_tabs"
import {
  KEYBIND_RESTART_LIMITATION,
  keybindRowsTui,
  keybindStoreNotice,
  tuiCommandBindPair,
} from "./src/keybind_ui"
import {
  KEYBIND_DIALOG_EFFECTIVE_LABEL,
  KEYBIND_HOST_SETTINGS_NOTICE,
  resolveVoiceBind,
  type VoiceActionId,
  type VoiceBindOverrides,
} from "./src/keybinds"
import {
  clearStoredBind,
  defaultStoredKeybinds,
  readKeybindStore,
  setStoredBind,
  updateKeybindStore,
  type StoredVoiceKeybinds,
} from "./src/keybind_store"
import {
  isChosenReadAloud,
  normalizeReadAloudState,
  planReadAloudWrite,
  reconcileReadAloud,
  shouldAdoptSharedReadAloud,
  type ReadAloudOrigin,
  type ReadAloudState,
  type ReadAloudUserOrigin,
} from "./src/read_aloud_prefs"
import {
  commitSharedReadAloudAsync,
  readAloudPollMs,
} from "./src/read_aloud_file"
import {
  DeferredReadAloudResume,
  READ_ALOUD_PERSIST_FAILURE,
  applyReadAloudToggle,
  commitStartupReadAloud,
  pollReadAloudChange,
  readAloudAdoptionDecision,
  readAloudSpeechContext,
  readAloudStartupFollowUp,
  readAloudToggleToast,
  readReadAloudStartupSnapshot,
  type ReadAloudStartupSnapshot,
} from "./src/read_aloud_lifecycle"
import { appendBoundedLine, rotateIfOversized, SETUP_LOG_MAX_BYTES, VOICE_LOG_MAX_BYTES } from "./src/log_rotation"

const HERE = dirname(fileURLToPath(import.meta.url))
const HELPER = join(HERE, "voice_helper.py")
const WINDOWS = process.platform === "win32"
// Mirror host_platform.runtime_dir()/state_dir() so the TUI and helper agree.
function windowsToken(): string {
  return (process.env.USERNAME || "user").replace(/[^A-Za-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "") || "user"
}
const RUNTIME_ROOT = WINDOWS
  ? join(tmpdir(), `tui-voice-${windowsToken()}`)
  : (process.env.XDG_RUNTIME_DIR || "/tmp")
const SPEECH_DIR = join(RUNTIME_ROOT, "tui-voice")
const LOG_DIR = process.env.TUI_VOICE_LOG_DIR ||
  (WINDOWS
    ? join(process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "tui-voice", "state")
    : join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "tui-voice"))
const LOG_FILE = join(LOG_DIR, "voice.log")
const SETUP_LOG = join(LOG_DIR, "setup.log")
// The helper must run in the interpreter that owns the local speech stack.
// Resolution lives in voice_config.py so the TUI, helper and workers agree:
// TUI_VOICE_PYTHON, then the configured stack's venv, then python3.
function helperPython(): string {
  if (process.env.TUI_VOICE_PYTHON) return process.env.TUI_VOICE_PYTHON
  // The Store python alias exits nonzero, so each candidate is probed first.
  const candidates = WINDOWS ? ["python", "py", "python3"] : ["python3", "python"]
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ["-c", "import sys"], {
        encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
      })
    } catch { continue }
    try {
      const resolved = execFileSync(candidate, [join(HERE, "voice_config.py"), "--python"], {
        encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
      }).trim()
      if (resolved) return resolved
    } catch {}
  }
  return WINDOWS ? "python" : "python3"
}
// The stack's interpreter can appear while the TUI is open (first-run install),
// so it is resolved per use, not once at startup. A short cache keeps rapid
// spawns cheap.
let cachedPython = ""
let cachedPythonAt = 0
function pythonPath(): string {
  if (process.env.TUI_VOICE_PYTHON) return process.env.TUI_VOICE_PYTHON
  const now = Date.now()
  if (!cachedPython || now - cachedPythonAt > 1500) {
    cachedPython = helperPython()
    cachedPythonAt = now
  }
  return cachedPython
}

// True while this TUI's own background installer is provisioning the stack.
let speechInstalling = false
const NEEDS_STACK = new Set(["dictate", "listen", "say", "transcribe", "warm"])

function logError(where: string, error: any, detail?: string) {
  try {
    mkdirSync(dirname(LOG_FILE), {recursive: true})
    const record: any = {
      time: new Date().toISOString(), level: "error", source: "plugin", where,
      message: String(error?.message ?? error ?? "unknown error"),
    }
    if (detail) record.detail = detail.slice(-2000)
    appendBoundedLine(LOG_FILE, JSON.stringify(record) + "\n", VOICE_LOG_MAX_BYTES)
  } catch {}
}

function logEvent(where: string, detail: Record<string, unknown> = {}) {
  try {
    mkdirSync(dirname(LOG_FILE), {recursive: true})
    appendBoundedLine(
      LOG_FILE,
      JSON.stringify({
        time: new Date().toISOString(), level: "info", source: "plugin", where, ...detail,
      }) + "\n",
      VOICE_LOG_MAX_BYTES,
    )
  } catch {}
}

type Phase = "idle" | "listening" | "transcribing" | "thinking" | "speaking" | "error"
type Settings = {
  mic: string
  voice: string
  threshold: number
  gain: number
  readAloud: boolean
  /** Set only by an explicit user write; legacy values lack both fields. */
  readAloudOrigin?: ReadAloudOrigin
  readAloudUpdatedAt?: number
  idleMinutes?: number
  /** Live Conversation only: silence that ends one spoken turn, in seconds. */
  liveSilence?: number
}

// How long the loaded voice models may sit unused before they are unloaded to
// free memory. 0 = Off (never auto-unload). They reload on the next use, and
// dictation says so while that happens.
const IDLE_CHOICES = VOICE_IDLE_CHOICES
const DEFAULT_IDLE_MINUTES = DEFAULT_VOICE_IDLE_MINUTES
const idleMinutes = () => Number(settings.idleMinutes ?? DEFAULT_IDLE_MINUTES)
const idleLabel = voiceIdleLabel

class VoiceCancelled extends Error {
  constructor() {
    super("Voice cancelled")
    this.name = "VoiceCancelled"
  }
}

const [active, setActive] = createSignal(false)
const [phase, setPhase] = createSignal<Phase>("idle")
const [settingsOpen, setSettingsOpen] = createSignal(false)
// Live Conversation is optional and always starts Off; only the user turns it
// on, and its mute is its own state so it can never write read-aloud.
const [liveEnabled, setLiveEnabled] = createSignal(false)
const [livePreparing, setLivePreparing] = createSignal(false)
const [liveMuted, setLiveMuted] = createSignal(false)
// Last destination Live checked. Kept after Off so the Live settings row can
// still say whether the selected conversation model is local or remote.
const [liveDestination, setLiveDestination] = createSignal<LiveDestination | null>(null)
let liveMode: LiveConversationMode | null = null
let liveAttempt = 0
let liveSpeech: {child?: ChildProcess; control?: string} | null = null
let settings: Settings = {
  mic: "", voice: "heart", threshold: -35, gain: 6, readAloud: false,
}
let updateSettings: ((mutation: (draft: Settings) => void) => Promise<void>) | undefined

// Shared voice shortcuts, read on startup and whenever the settings dialog
// opens. The same signal feeds the keymap layer and the Keybinds rows, so a
// save applies to this TUI immediately. The Desktop picks it up on next start.
const [voiceKeybindRecord, setVoiceKeybindRecord] =
  createSignal<StoredVoiceKeybinds>(defaultStoredKeybinds())
const [voiceKeybindStatus, setVoiceKeybindStatus] = createSignal("missing")
const voiceKeybinds = (): VoiceBindOverrides => voiceKeybindRecord().binds

function refreshVoiceKeybinds() {
  try {
    const read = readKeybindStore()
    setVoiceKeybindRecord(read.record)
    setVoiceKeybindStatus(read.status)
  } catch (error) {
    logError("keybind read", error)
  }
}

/** Save one chord, or clear it back to the registered default with null. */
function persistVoiceKeybind(action: VoiceActionId, value: string | null): string | null {
  try {
    const time = Date.now()
    const result = updateKeybindStore(current => value === null
      ? clearStoredBind(current, action, time)
      : setStoredBind(current, action, value, time))
    if (!result.ok) {
      refreshVoiceKeybinds()
      logError("keybind save", new Error(result.error))
      return result.error
    }
    const next = result.record
    setVoiceKeybindRecord(next)
    setVoiceKeybindStatus("ok")
    logEvent("keybind save", {action, value: next.binds[action] ?? null})
    return null
  } catch (error) {
    logError("keybind save", error)
    return String((error as Error)?.message ?? error)
  }
}
type DictationTurn = {
  id: number
  sessionID: string
  child: ChildProcess | null
  ready: boolean
  listening: boolean
  loading: boolean
  cancelled: boolean
  stopRequested: boolean
  control?: string
  /** Resolves exactly once, on every terminal path, so Live can wait for it. */
  finished: Promise<void>
  finish(): void
}
let dictationTurn: DictationTurn | null = null
let dictationCounter = 0
type DraftReceipt = {sessionID: string; text: string; origin: DraftOrigin}
type Draft = {writer: LiveDraft; final: boolean}
const pendingDrafts = new DraftQueue<DraftReceipt, Draft>()
const composers = new Map<string, {marker: any; normal: () => boolean}>()
let lastMicrophone = ""
let lastDictation: DraftReceipt | null = null
let pendingFlush = false
let speechQueue: Promise<void> = Promise.resolve()
let speechChild: ChildProcess | null = null
let speechGeneration = 0
let speechJobCounter = 0
let speechState: {text: string; voice: string; startChunk: number; progressFile: string; sessionID?: string; control?: string} | null = null
type InterruptedSpeech = {text: string; voice: string; startChunk: number; sessionID?: string}
let interruptedSpeech: InterruptedSpeech | null = null
// The single pending resume across a Live turn. Live owns the microphone while
// busy; this holds only the interrupted ordinary reply, never Live's speech.
const deferredReadAloudResume = new DeferredReadAloudResume<InterruptedSpeech>()
// A stop or timeout is an expected exit, not a helper failure to log.
const expectedExit = new WeakSet<ChildProcess>()
let lastReadAloud: boolean | null = null
// Read-aloud is fail-closed until the startup reconciliation has completed.
let readAloudReady = false
// Invalidates a poll adoption that is superseded by a user write.
let readAloudSeq = 0
let readAloudWriteQueue: Promise<unknown> = Promise.resolve()
let lastSession = ""
let onToggle: () => void = () => {}
let onMute: () => void = () => {}

function phaseLabel() {
  return phase() === "idle" ? "Voice" : phase() === "transcribing" ? "Transcribing"
    : phase() === "thinking" ? "Thinking" : phase() === "speaking" ? "Speaking"
    : phase() === "error" ? "Try again" : "Listening"
}

function toast(context: any, message: string, variant: "info" | "success" | "warning" | "error" = "info",
  duration = 3500) {
  context.ui.toast.show({message, variant, duration})
}

// Helpers inherit the user's idle-unload choice. Without an explicit choice the
// environment (TUI_VOICE_WARM_IDLE) or the built-in default applies.
function helperEnv() {
  if (settings.idleMinutes === undefined) return process.env
  return {...process.env, TUI_VOICE_WARM_IDLE: String(idleMinutes() * 60)}
}

function helperPayload(args: string[], timeoutMs: number | null, track?: (child: ChildProcess | null) => void,
  onEvent?: (event: any) => void, input?: string): Promise<any> {
  if (speechInstalling && NEEDS_STACK.has(args[0])) {
    return Promise.reject(new Error("Speech models are still installing. Try again when “Local speech is ready” appears."))
  }
  return new Promise((resolve, reject) => {
    const childProcess = spawn(pythonPath(), [HELPER, ...args],
      {stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], env: helperEnv(), windowsHide: true})
    track?.(childProcess)
    if (input !== undefined) {
      // Reply text travels on stdin: a long reply overflows the Windows
      // command line limit, and this keeps it out of a shell-quoted argument.
      childProcess.stdin?.on("error", () => {})
      childProcess.stdin?.end(input)
    }
    let stdout = ""
    let stderr = ""
    const timer = timeoutMs === null ? undefined : setTimeout(() => {
      expectedExit.add(childProcess)
      childProcess.kill("SIGTERM")
      logError("helper timeout", new Error("Voice helper timed out"), args.join(" "))
      reject(new Error("Voice helper timed out"))
    }, timeoutMs)
    const events = jsonLines(event => { if (event.event) onEvent?.(event) })
    childProcess.stdout?.setEncoding("utf8")
    childProcess.stdout?.on("data", data => {
      stdout += data
      if (onEvent) {
        // Streaming helpers can stay open for hours. Retain only the last
        // complete JSON line and the unfinished line, not the whole session.
        const previousLine = stdout.lastIndexOf("\n", stdout.length - 2)
        if (previousLine >= 0) stdout = stdout.slice(previousLine + 1)
        try { events(data) } catch (error) {
          expectedExit.add(childProcess)
          childProcess.kill("SIGTERM")
          reject(error)
        }
      }
    })
    childProcess.stderr?.on("data", data => { stderr = (stderr + String(data)).slice(-8192) })
    childProcess.on("error", error => {
      clearTimeout(timer)
      track?.(null)
      logError("helper spawn", error, args.join(" "))
      reject(error)
    })
    childProcess.on("close", code => {
      clearTimeout(timer)
      track?.(null)
      if (expectedExit.has(childProcess)) {
        reject(new VoiceCancelled()); return
      }
      let payload: any = null
      try { payload = JSON.parse(stdout.trim().split("\n").at(-1) || "{}") } catch {}
      if (payload?.ok === false) {
        logError("helper failed", payload.error || "Voice helper failed", stderr.trim())
        reject(new Error(payload.error || "Voice helper failed")); return
      }
      if (code !== 0) {
        if (code !== null) logError("helper exit", new Error(`Voice helper exited ${code}`), stderr.trim())
        reject(new Error(stderr.trim() || `Voice helper exited ${code}`))
        return
      }
      if (!payload) {
        logError("helper output", new Error("Voice helper returned unreadable output"), stdout.slice(-2000))
        reject(new Error("Voice helper returned unreadable output")); return
      }
      resolve(payload)
    })
  })
}

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// Start (or restore after an idle unload) the warm workers that are needed.
// Dictation loads its own recognizer and reports it, so it does not call this.
function prewarmWorkers(kind: "asr" | "tts" | "both" = "both") {
  if (speechInstalling) return
  try {
    const worker = spawn(pythonPath(), [HELPER, "warm", "--start", "--kind", kind],
      {detached: true, stdio: "ignore", env: helperEnv(), windowsHide: true})
    worker.on("error", () => {})
    worker.unref()
  } catch {}
}

// Run a long installer detached, with its output in setup.log instead of nowhere.
function background(command: string, args: string[], onExit?: (code: number | null) => void) {
  try {
    mkdirSync(LOG_DIR, {recursive: true})
    rotateIfOversized(SETUP_LOG, SETUP_LOG_MAX_BYTES)
    const fd = openSync(SETUP_LOG, "a")
    const child = spawn(command, args, {detached: true, stdio: ["ignore", fd, fd], windowsHide: true})
    closeSync(fd)
    child.on("error", error => {
      logError("background spawn", error, args.join(" "))
      onExit?.(null)
    })
    child.on("exit", code => onExit?.(code))
    child.unref()
  } catch (error) {
    logError("background spawn", error)
    onExit?.(null)
  }
}

const shellWords = (words?: string[]) => (words ?? []).join(" ")

// Detect the host OS once per session, install the allow-listed audio packages
// through its own package manager, and provision the local speech models when
// they are absent. Disabled with TUI_VOICE_AUTO_INSTALL=0; the helper reports
// the exact command when it cannot install without privileges.
async function prepareDependencies(context: any) {
  try {
    const report = await helperPayload(["doctor"], 15000)
    const autoInstall = report?.auto_install !== false
    const missing: string[] = report?.required_missing ?? []
    const audioFix = shellWords(report?.fix) || `${pythonPath()} ${HELPER} doctor --install`
    if (missing.length) {
      if (!autoInstall) {
        toast(context, `Missing ${missing.join(", ")}: run ${audioFix}`, "warning")
      } else {
        toast(context, `Preparing local audio dependencies (${missing.join(", ")})…`, "info")
        background(pythonPath(), [HELPER, "doctor", "--install"], code => {
          if (code === 0) return
          logError("audio install", new Error(`doctor --install exited ${code}`))
          toast(context, `Could not install ${missing.join(", ")}: run ${audioFix} (see ${SETUP_LOG})`, "warning")
        })
      }
    }
    const speech = report?.speech
    if (!speech || speech.ready !== false) return
    const speechFix = shellWords(speech.fix) || `${pythonPath()} ${join(HERE, "setup_stack.py")} --install`
    if (speech.supported === false) {
      toast(context, `Speech models cannot be installed here: ${speech.reason}`, "warning")
    } else if (!autoInstall) {
      toast(context, `Speech models are not installed: run ${speechFix}`, "warning")
    } else {
      const megabytes = Math.round((speech.download_bytes ?? 0) / 1e6)
      const size = megabytes > 0 ? `about ${megabytes} MB of models plus Python packages` : "Python packages"
      toast(context, `Installing local speech models (one time, ${size})…`, "info")
      speechInstalling = true
      background(pythonPath(), [join(HERE, "setup_stack.py"), "--install", "--json"], async code => {
        speechInstalling = false
        cachedPython = "" // the stack's own interpreter exists now
        let ready = false
        try { ready = (await helperPayload(["doctor"], 15000))?.speech?.ready === true } catch {}
        if (ready) {
          prewarmWorkers()
          toast(context, "Local speech is ready", "success")
          return
        }
        if (code === 0) return // another installer holds the lock and will finish
        logError("speech install", new Error(`setup_stack exited ${code}`))
        toast(context, `Speech install failed (see ${SETUP_LOG}); retry with ${speechFix}`, "warning")
      })
    }
  } catch (error) {
    logError("dependency check", error)
  }
}

function ownsDictation(turn: DictationTurn) {
  return dictationTurn === turn && !turn.cancelled
}

function beginDictation(): DictationTurn {
  let finish = () => {}
  const finished = new Promise<void>(resolve => { finish = resolve })
  const turn: DictationTurn = {
    id: ++dictationCounter, sessionID: "", child: null, ready: false, listening: false, loading: false,
    cancelled: false, stopRequested: false, finished, finish,
  }
  dictationTurn = turn
  setActive(true)
  setPhase("thinking")
  return turn
}

// A stop which cannot be delivered kills the helper's tree instead of leaving
// the TUI waiting for an answer. A delivered stop still gets its grace to
// finish, because capture helpers transcribe what they already recorded.
// Every path also records the exit as expected so a forced stop is not
// reported as a helper failure.
function stopHelperChild(child: ChildProcess, endpoint: string | null | undefined,
  options: {graceMs?: number; onKill?: (child: ChildProcess) => void} = {}) {
  void stopVoiceHelper(child, endpoint, {
    ...options,
    onKill: target => {
      expectedExit.add(target)
      options.onKill?.(target)
    },
  })
}

// A warm dictation request may spend up to 120 s in the local ASR worker
// (voice_helper.py warm_transcribe); the grace only has to cover that deadline
// plus encoding and cleanup. A stop which never arrived is killed immediately.
const DICTATION_STOP_GRACE_MS = 150000
// Live already allows its final drain 8 s (live_mode.ts); a delivered stop gets
// the same window, and an undelivered one is killed without waiting for it.
const LIVE_STOP_GRACE_MS = 8000

// A helper that starts the player can be stopped by killing only that child and
// still leave a detached player talking. Windows needs the whole tree; the
// killTree fallback lives in src/helper_control.ts so it is testable.
function requestDictationStop(turn: DictationTurn) {
  turn.stopRequested = true
  const child = turn.child
  // The helper explicitly acknowledges that its stop channel is installed.
  if (!child || !turn.ready || !ownsDictation(turn)) return
  if (WINDOWS) {
    if (!turn.control) {
      // No channel means no graceful stop can arrive. Ending the helper is
      // better than a microphone which records with no way to switch it off.
      logEvent("dictation stop without channel", {pid: child.pid})
      stopHelperChild(child, null, {
        onKill: () => logEvent("dictation stop killed", {pid: child.pid}),
      })
      return
    }
    stopHelperChild(child, turn.control, {
      graceMs: DICTATION_STOP_GRACE_MS,
      // Undelivered immediately, or delivered and still unanswered after the
      // ASR deadline; either way the microphone is ended instead of left on.
      onKill: () => logEvent("dictation stop killed", {pid: child.pid}),
    })
    return
  }
  try { child.kill("SIGUSR1") } catch {}
}

function cancelDictation() {
  const turn = dictationTurn
  if (!turn) return
  // Cancel always resolves `turn.finished`, so a Live start waiting on a
  // cancelled dictation can never hang on a route change or an error.
  cancelDictationTurn(turn, child => expectedExit.add(child))
  dictationTurn = null
  setActive(false)
  setPhase("idle")
}

function finishDictation(turn: DictationTurn) {
  turn.finish()
  if (dictationTurn !== turn) return
  dictationTurn = null
  setActive(false)
  setPhase("idle")
}

function stopVoice() {
  cancelDictation()
}

function stopSpeech() {
  speechGeneration += 1
  const state = speechState
  const child = speechChild
  speechState = null
  logEvent("read-aloud stop", { hasState: Boolean(state), hasChild: Boolean(child), control: Boolean(state?.control) })
  if (!child) return
  expectedExit.add(child)
  speechChild = null
  if (state?.control) {
    // Let the helper stop its own player and remove the WAV; only an
    // undelivered request or a helper which ignores it gets the tree killed.
    stopHelperChild(child, state.control)
    return
  }
  killTree(child)
}

function speechProgressFile() {
  mkdirSync(SPEECH_DIR, {recursive: true, mode: 0o700})
  return join(SPEECH_DIR, `speech-${process.pid}-${++speechJobCounter}.json`)
}

function writeDraft(context: any, receipt: DraftReceipt, draft: Draft) {
  const route = context.ui.router.current()
  if (route?.type !== "session" || route.sessionID !== receipt.sessionID || settingsOpen()) return "blocked"
  const entry = composers.get(receipt.sessionID)
  if (!entry?.normal() || context.keymap.mode.current() !== "base") return "blocked"
  return draft.writer.apply(locateComposer(entry.marker), receipt.text, {origin: receipt.origin, partial: !draft.final})
}

async function flushPending(context: any) {
  if (pendingFlush) return
  pendingFlush = true
  try {
    const end = Date.now() + 300000
    while (pendingDrafts.size && Date.now() < end) {
      const route = context.ui.router.current()
      pendingDrafts.flush(route?.type === "session" ? route.sessionID : undefined,
        (receipt, draft) => writeDraft(context, receipt, draft))
      await delay(150)
    }
  } finally {
    pendingFlush = false
  }
}

function queueDraft(context: any, receipt: DraftReceipt, active?: Draft) {
  pendingDrafts.enqueue(receipt, () => active ?? {writer: new LiveDraft(), final: true})
  void flushPending(context)
}

async function ensureSession(context: any) {
  let route = context.ui.router.current()
  if (route?.type === "session") return route
  const created: any = await context.client.session.create({ location: context.location })
  const sessionID = created?.data?.id ?? created?.id
  if (!sessionID) throw new Error("Could not create a chat session.")
  context.ui.router.navigate({type: "session", sessionID})
  await delay(250)
  route = context.ui.router.current()
  if (route?.type === "session") return route
  throw new Error("Could not open the new chat session.")
}

async function toggleVoice(context: any) {
  // F9/the original microphone always means Dictation. Switching away from
  // Live drains its unfinished words into a draft before another mic opens.
  if (livePreparing() || liveMode?.busy) {
    liveAttempt += 1
    setLivePreparing(false)
    await liveMode?.stop()
  }
  if (active()) {
    const turn = dictationTurn
    if (turn && !turn.stopRequested) {
      requestDictationStop(turn)
      toast(context, "Finishing…", "info")
    } else {
      toast(context, "Working…", "info")
    }
    return
  }
  const turn = beginDictation()
  let draft: Draft | null = null
  let receipt: DraftReceipt | null = null
  try {
    const route = await ensureSession(context)
    if (!ownsDictation(turn)) return
    turn.sessionID = route.sessionID
    receipt = {sessionID: turn.sessionID, text: "", origin: "manual"}
    draft = {writer: new LiveDraft(), final: false}
    toast(context, "Opening microphone…", "info")
    const args = [
      "dictate",
      "--threshold", String(settings.threshold ?? -35),
      "--gain", String(settings.gain ?? 0),
    ]
    const mic = settings.mic || lastMicrophone
    if (mic) args.push("--mic", mic)
    const capture = () => helperPayload(args, null, process => {
      if (!ownsDictation(turn)) return
      turn.child = process
      turn.ready = false
    }, event => {
      if (!ownsDictation(turn) || !draft || !receipt) return
      if (event.event === "starting") {
        turn.ready = true
        if (typeof event.control === "string") turn.control = event.control
        if (turn.stopRequested) requestDictationStop(turn)
      } else if (event.event === "listening") {
        lastMicrophone = event.device || ""
        turn.listening = true
        setPhase("listening")
        // One message: a second toast would replace this one before it is read.
        toast(context, turn.loading
          ? "Microphone on. Loading the voice model: keep talking, your words will appear when it is ready."
          : "Microphone on. Press F9 or the mic again to stop.", "info", turn.loading ? 6000 : 3500)
      } else if (event.event === "model") {
        if (event.state === "loading") {
          turn.loading = true
          if (turn.listening) {
            toast(context, "Loading the voice model: keep talking, your words will appear when it is ready.", "info", 6000)
          }
        } else if (event.state === "ready") {
          turn.loading = false
          toast(context, "Voice model ready.", "success")
        } else if (event.state === "failed") {
          turn.loading = false
          toast(context, `Fast voice model unavailable (${event.error || "unknown error"}). Using the slower fallback.`,
            "warning", 6000)
        }
      } else if (event.event === "transcribing") {
        setPhase("transcribing")
      } else if (event.event === "partial" && typeof event.text === "string") {
        receipt.text = event.text
        lastDictation = receipt
        queueDraft(context, receipt, draft)
      }
    })
    let heard: any
    try {
      heard = await capture()
    } catch (error) {
      // A device can disappear between turns. Only retry an automatic cached
      // choice, before any transcript, never an explicitly selected device.
      if (!mic || settings.mic || receipt.text || !ownsDictation(turn) || turn.stopRequested) throw error
      lastMicrophone = ""
      args.splice(args.indexOf("--mic"), 2)
      heard = await capture()
    }
    if (!ownsDictation(turn)) return
    const text = String(heard.text || "").trim()
    if (!text) { toast(context, "I did not catch that. Try again.", "warning"); return }
    receipt.text = text
    lastDictation = receipt
    queueDraft(context, receipt, draft)
    if (writeDraft(context, receipt, draft) === "blocked") {
      toast(context, "Transcribed. Draft will update when its message box returns.", "info")
    }
  } catch (error: any) {
    if (error?.name === "VoiceCancelled" || turn.cancelled || dictationTurn !== turn) return
    // A stop that arrives before the helper installs SIGUSR1 can terminate it
    // with a signal; the user asked to cancel this turn, not to see an error.
    if (turn.stopRequested && /exited null|returned no audio/.test(String(error?.message || ""))) return
    logError("dictation", error)
    lastMicrophone = ""
    cancelDictation()
    setPhase("error")
    toast(context, error?.message || "Voice input failed.", "error")
  } finally {
    if (draft) {
      draft.final = true
      if (receipt?.text && !turn.cancelled) queueDraft(context, receipt, draft)
    }
    finishDictation(turn)
  }
}

// Live speech is the same local `say` helper read-aloud uses, so its player is
// stopped the same way: the helper's own stop channel first, then the tree.
function stopLiveSpeech() {
  const state = liveSpeech
  const child = state?.child
  if (!state || !child) return
  liveSpeech = null
  expectedExit.add(child)
  if (state.control) {
    stopHelperChild(child, state.control)
    return
  }
  killTree(child)
}

function liveCapture(deliver: (event: any) => void, showCaptions: boolean): LiveCapture {
  let child: ChildProcess | null = null
  let ready = false
  let stopRequested = false
  let cancelled = false
  // The helper had to be killed to stop, so the final turn may be incomplete.
  let killedByStop = false
  let control: string | undefined
  const requestStop = () => {
    stopRequested = true
    if (!child || !ready) return
    if (WINDOWS) {
      // Node has no SIGUSR1 on Windows: the helper publishes the same
      // token-protected loopback stop channel dictation uses, so OFF still
      // drains the final turn instead of waiting forever.
      if (control) {
        stopHelperChild(child, control, {
          graceMs: LIVE_STOP_GRACE_MS,
          onKill: target => {
            killedByStop = true
            logEvent("live stop not acknowledged", {pid: target.pid})
          },
        })
        return
      }
      // The channel could not be bound (rare). Ending the helper is better
      // than an OFF that never returns; turns already delivered stay in the
      // draft and the controller restores the rest.
      logEvent("live stop without channel", {pid: child.pid})
      const doomed = child
      setTimeout(() => {
        if (doomed.exitCode === null && doomed.signalCode === null) {
          killedByStop = true
          expectedExit.add(doomed)
          killTree(doomed)
        }
      }, 2000)
      return
    }
    try { child.kill("SIGUSR1") } catch {}
  }
  const result: LiveCapture = {
    done: Promise.resolve(),
    stop: requestStop,
    cancel: () => {
      cancelled = true
      if (child) {
        expectedExit.add(child)
        try { child.kill("SIGTERM") } catch {}
      }
    },
  }
  const args = ["listen", "--threshold", String(settings.threshold ?? -35),
    "--gain", String(settings.gain ?? 0), "--silence", String(settings.liveSilence ?? 0.8)]
  if (showCaptions) args.push("--partials")
  const mic = settings.mic || lastMicrophone
  if (mic) args.push("--mic", mic)
  const capture = helperPayload(args, null, process => {
    child = process
    if (child && cancelled) {
      expectedExit.add(child)
      try { child.kill("SIGTERM") } catch {}
    }
  }, event => {
    if (event.event === "starting") {
      ready = true
      if (typeof event.control === "string") control = event.control
      if (stopRequested) requestStop()
    }
    deliver(event)
  })
  // An unacknowledged stop ends the helper, so report that instead of a raw
  // exit code: the words already recognized are kept in the draft.
  result.done = capture.catch(error => {
    if (!killedByStop) throw error
    throw new Error("Live could not confirm the microphone stop and ended the helper. " +
      "Words already recognized stay in the draft.")
  })
  return result
}

function configureLiveMode(context: any) {
  let attached = true
  const captions = registerLiveCaption(context.ui, (read, unmount) => {
    onCleanup(unmount)
    return <LiveCaptionRow read={read} />
  })
  const adapter = createOpenCodeLiveAdapter(context, {
    allowPrivateNetwork: process.env.TUI_VOICE_LIVE_ALLOW_PRIVATE === "1",
  })
  const ownedMode: LiveConversationMode = new LiveConversationMode(adapter, {
    warm: () => prewarmWorkers("tts"),
    listen: deliver => {
      const sessionID = ownedMode.sessionID
      return liveCapture(deliver, Boolean(sessionID && captions.available(sessionID)))
    },
    speak: async text => {
      const state: {child?: ChildProcess; control?: string} = {}
      try {
        await helperPayload(["say", "--stdin", "--voice", settings.voice || "heart"],
          process.env.TUI_VOICE_TTS_PROVIDER?.trim().toLowerCase() === "migraphx" ? 600000 : 120000,
          child => {
            if (child) {
              state.child = child
              liveSpeech = state
            } else if (liveSpeech === state) liveSpeech = null
          }, event => {
            if (liveSpeech === state && typeof event?.control === "string") state.control = event.control
          }, text)
      } finally {
        if (liveSpeech === state) liveSpeech = null
      }
    },
    stopSpeech: stopLiveSpeech,
  }, {
    active: value => {
      if (!attached) return
      // A new Live run owns the microphone turn; a deferred ordinary resume
      // from an earlier run must not fire into it.
      if (value) deferredReadAloudResume.liveStarted()
      else captions.clear()
      setLiveEnabled(value)
    },
    view: (sessionID, text, status) => {
      if (attached && ownedMode.active) captions.view(sessionID, text, status)
    },
    state: value => { if (attached) setPhase(value) },
    onIdle: () => {
      if (!attached) return
      const pending = deferredReadAloudResume.settle({
        enabled: readAloudEnabled(),
        context: readAloudContext(context),
      })
      if (!pending) return
      // A newer reply replaced the interrupted one while Live was busy, or
      // ordinary speech is already running: resuming the old reply would
      // speak something the current context no longer owns.
      if (interruptedSpeech !== pending || speechState) {
        logEvent("read-aloud deferred resume cancelled", {
          reason: interruptedSpeech === pending ? "speech-active" : "reply-changed",
        })
        return
      }
      logEvent("read-aloud deferred resume", {
        startChunk: pending.startChunk,
        sessionID: pending.sessionID,
      })
      resumeInterruptedSpeech(context, pending)
    },
    destination: value => { if (attached) setLiveDestination(value) },
    error: error => {
      if (!attached) return
      const message = String((error as any)?.message || error || "Live conversation failed.")
      // A cancelled helper is an expected stop, not a failure to report.
      if (message === "Voice cancelled") {
        logEvent("live conversation cancelled")
        return
      }
      logError("live conversation", error)
      toast(context, message, "error", 7000)
    },
    restoreDraft: (sessionID, text) => {
      if (!attached || !text.trim()) return
      // A filtered final can reach this hook before its updated view does.
      captions.clear()
      const receipt: DraftReceipt = {sessionID, text, origin: "live-recovery"}
      queueDraft(context, receipt)
      lastDictation = receipt
    },
    captureEvent: event => {
      if (!attached) return
      if (event.event === "listening") {
        lastMicrophone = event.device || ""
        const warning = liveCloudWarning(liveDestination())
        toast(context, warning || "Live conversation on. Speak naturally; Ctrl+Alt+L stops it. Use headphones to avoid echo.",
          warning ? "warning" : "success", warning ? 9000 : 6000)
      } else if (event.event === "model" && event.state === "loading") {
        toast(context, "Loading the local recognizer. The microphone is buffering your words.", "info", 6000)
      } else if (event.event === "model" && event.state === "failed") {
        toast(context, "The local recognizer could not load. Live conversation needs the speech stack to be ready.",
          "warning", 6000)
      }
    },
  })
  liveMode = ownedMode
  ownedMode.setMuted(liveMuted())
  return () => {
    attached = false
    captions.dispose()
    setLiveEnabled(false)
    void ownedMode.stop(true)
  }
}

function LiveCaptionRow(props: {read: () => LiveCaption | null}) {
  const context = usePlugin()
  const [width, setWidth] = createSignal(0)
  let row: {width: number} | undefined
  return (
    <Show when={props.read()}>
      {caption => (
        <box width="100%" minWidth={0} height={1} flexShrink={0}
          ref={node => { row = node; setWidth(node.width) }}
          onSizeChange={() => setWidth(row?.width ?? 0)}>
          <text fg={context.theme.text.muted} selectable={false} wrapMode="none">
            {fitLiveCaption(caption(), width())}
          </text>
        </box>
      )}
    </Show>
  )
}

async function toggleLive(context: any) {
  // The keybind can fire again while the first start is still awaiting the
  // session/model snapshot. Decide from the synchronously readable state so a
  // press during "Starting.", "thinking" or any active phase is an OFF.
  const state = {
    preparing: livePreparing(),
    busy: Boolean(liveMode?.busy),
    enabled: liveEnabled(),
  }
  const action = liveToggleAction(state)
  logEvent("live toggle", {...state, action})
  if (action === "stop") {
    liveAttempt += 1
    setLivePreparing(false)
    setLiveEnabled(false)
    const stopping = liveMode?.stop()
    toast(context, "Live conversation off. Finishing any unsent words into the draft.", "info")
    await stopping
    return
  }
  const attempt = ++liveAttempt
  setLivePreparing(true)
  try {
    const dictation = dictationTurn
    if (dictation) {
      requestDictationStop(dictation)
      toast(context, "Finishing dictation into the draft before starting Live conversation…", "info")
      await dictation.finished
    }
    if (attempt !== liveAttempt) return
    const route = await ensureSession(context)
    if (attempt !== liveAttempt) return
    stopSpeech()
    speechState = null
    interruptedSpeech = null
    // A new Live run owns the microphone turn; an earlier deferred ordinary
    // resume must not fire into it.
    deferredReadAloudResume.cancel()
    setLiveDestination(null)
    await liveMode?.start(route.sessionID)
  } catch (error) {
    logError("start live conversation", error)
    toast(context, String((error as any)?.message || error), "error")
  } finally {
    if (attempt === liveAttempt) setLivePreparing(false)
  }
}

async function toggleMute(context: any) {
  // While Live is active the footer speaker controls Live speech only. It never
  // writes the read-aloud preference: Live has its own mute, default off.
  if (livePreparing() || liveMode?.busy) {
    const muted = !liveMuted()
    setLiveMuted(muted)
    liveMode?.setMuted(muted)
    logEvent("live mute", {muted})
    toast(context, muted ? "Live reply sound muted." : "Live reply sound on.", muted ? "info" : "success")
    return
  }
  const currently = readAloudEnabled()
  const changed = await writeReadAloud(!currently, "tui-footer")
  const notice = readAloudToggleToast({changed, enabled: currently})
  toast(context, notice.message, notice.variant)
}

function interruptSpeech() {
  const state = speechState
  if (state) {
    let chunk = state.startChunk
    try {
      const progress = JSON.parse(readFileSync(state.progressFile, "utf8"))
      if (Number.isInteger(progress?.chunk)) chunk = progress.chunk
    } catch {}
    interruptedSpeech = {...state, startChunk: chunk}
    logEvent("read-aloud interrupt", { chunk, sessionID: state.sessionID })
  }
  stopSpeech()
  speechState = null
}

function resumeInterruptedSpeech(context: any, pending = interruptedSpeech) {
  if (!readAloudEnabled() || !pending) return
  if (interruptedSpeech === pending) interruptedSpeech = null
  logEvent("read-aloud resume", { startChunk: pending.startChunk, sessionID: pending.sessionID })
  speakReply(context, pending.text, {
    startChunk: pending.startChunk,
    voice: pending.voice,
    sessionID: pending.sessionID,
  })
}

/** The chat and model identity a deferred resume must still match. */
function readAloudContext(context: any) {
  return readAloudSpeechContext(context.ui.router.current(), context.ui.model?.current?.())
}

function speakReply(context: any, text: string, options?: {startChunk?: number; voice?: string; sessionID?: string}) {
  const startChunk = Math.max(0, options?.startChunk ?? 0)
  const voice = options?.voice || validVoice(settings.voice)
  const generation = speechGeneration
  const progressFile = speechProgressFile()
  const remaining = Math.max(1, Math.ceil(text.length / 420) - startChunk)
  const base = process.env.TUI_VOICE_TTS_PROVIDER?.trim().toLowerCase() === "migraphx"
    ? 600000 : 240000
  const timeout = Math.min(1800000, Math.max(base, remaining * 60000))
  prewarmWorkers("tts")
  speechQueue = speechQueue.then(async () => {
    logEvent("read-aloud queue start", {
      startChunk, sessionID: options?.sessionID, chars: text.length,
      active: active(), readAloud: readAloudEnabled(), generation,
    })
    const sameSession = () => !options?.sessionID || (
      context.ui.router.current()?.type === "session" &&
      context.ui.router.current()?.sessionID === options.sessionID)
    if (!readAloudEnabled() || generation !== speechGeneration) return
    while (active()) {
      if (generation !== speechGeneration || !sameSession()) return
      await delay(250)
    }
    // Mute or teardown may have happened while dictation was finishing.
    if (!readAloudEnabled() || generation !== speechGeneration || !sameSession()) return
    try { rmSync(progressFile, {force: true}) } catch {}
    const state = {text, voice, startChunk, progressFile, sessionID: options?.sessionID,
      control: undefined as string | undefined}
    speechState = state
    logEvent("read-aloud payload start", { startChunk, chars: text.length })
    try {
      const result = await helperPayload([
        "say", "--stdin", "--voice", voice,
        "--start-chunk", String(startChunk),
        "--progress-file", progressFile,
      ], timeout, process => { if (speechState === state) speechChild = process },
      event => {
        if (speechState === state && typeof event?.control === "string") state.control = event.control
      }, text)
      logEvent("read-aloud payload done", { stopped: Boolean(result?.stopped), startChunk })
      // A requested stop keeps its resume point; a finished reply clears it.
      if (!result?.stopped) interruptedSpeech = null
    } catch (error: any) {
      if (error?.name !== "VoiceCancelled" && speechState === state) {
        logError("read-aloud", error)
        let chunk = startChunk
        try {
          const progress = JSON.parse(readFileSync(progressFile, "utf8"))
          if (Number.isInteger(progress?.chunk)) chunk = progress.chunk
        } catch {}
        // Keep a resume point instead of losing a long reply to the deadline.
        interruptedSpeech = {text, voice, startChunk: chunk, sessionID: options?.sessionID}
        if (readAloudEnabled()) {
          toast(context, `${error?.message || "Local read-aloud failed."} Mute and unmute to resume.`, "error")
        }
      }
    } finally {
      if (speechState === state) speechState = null
      logEvent("read-aloud queue end", { startChunk, stopped: Boolean(interruptedSpeech) })
      try { rmSync(progressFile, {force: true}) } catch {}
    }
  }).catch(() => {})
}

async function chooseMic(context: any) {
  try {
    const data = await helperPayload(["devices"], 30000)
    const devices: string[] = Array.isArray(data.devices) ? data.devices : []
    if (!devices.length) throw new Error("No microphone was found.")
    const choice = await context.ui.dialog.select({
      title: "Microphone",
      current: settings.mic || data.selected,
      options: devices.map(name => ({title: name, value: name})),
    })
    if (choice && updateSettings) {
      await updateSettings(draft => { draft.mic = String(choice) })
      toast(context, "Microphone set to " + choice, "success")
    }
  } catch (error: any) { logError("microphone list", error); toast(context, error?.message || "Could not list microphones.", "error") }
}

type SettingsRow =
  | {kind: "section"; tab: SettingsTabId; title: string}
  | {
      kind: "item"
      tab: SettingsTabId
      id: string
      label: string
      description: string | (() => string)
      value: () => string
      adjust?: (direction: number) => void
      activate?: () => void
    }

const THRESHOLD_CHOICES = [-25, -30, -35, -40, -45]
const GAIN_CHOICES = [0, 3, 6, 9, 12, 15, 18]
const LIVE_SILENCE_CHOICES = [0.5, 0.8, 1.2, 1.8, 2.5]
import { VOICE_PRESETS, nextVoice, validVoice, voiceName, voiceSample } from "./voices"

function storedReadAloud(): ReadAloudState {
  return normalizeReadAloudState({
    readAloud: settings.readAloud,
    updatedAt: settings.readAloudUpdatedAt ?? 0,
    origin: settings.readAloudOrigin,
    surface: "tui",
  }, "tui")
}

/**
 * Fail closed: an unmarked legacy value reads as Off even before the startup
 * reconciliation replaces it, and the marker is what makes a value a choice.
 */
function readAloudEnabled() {
  if (!readAloudReady) return false
  const state = storedReadAloud()
  return isChosenReadAloud(state) ? state.readAloud : false
}

function readAloudVoice() {
  return voiceName(settings.voice)
}

function cycleVoice(direction: number) {
  void saveSetting("voice", nextVoice(settings.voice, direction).id)
}

async function saveSetting(key: keyof Settings, value: string | number | boolean,
  origin?: ReadAloudOrigin, updatedAt?: number) {
  if (!updateSettings) return
  if (key === "readAloud" && !origin) {
    logEvent("read-aloud write rejected", {surface: "tui", reason: "missing-origin", value})
    return
  }
  await updateSettings(draft => {
    (draft as any)[key] = value
    // The marker is what separates a real choice from the old schema default.
    if (key === "readAloud" && origin) {
      draft.readAloudOrigin = origin
      draft.readAloudUpdatedAt = updatedAt ?? Date.now()
    }
  })
}

function enqueueReadAloudWrite<T>(task: () => Promise<T>): Promise<T> {
  const result = readAloudWriteQueue.then(task, task)
  readAloudWriteQueue = result.then(() => undefined, () => undefined)
  return result
}

/** Write an already-gated record into the host store (marker included). */
async function storeReadAloud(state: ReadAloudState) {
  if (!updateSettings) return
  await updateSettings(draft => {
    draft.readAloud = state.readAloud
    draft.readAloudOrigin = state.origin
    draft.readAloudUpdatedAt = state.updatedAt
  })
}

/** Adopt a newer marked choice without writing it back to the shared file. */
async function adoptSharedReadAloud(state: ReadAloudState, reason: string) {
  if (!isChosenReadAloud(state)) return false
  const token = readAloudSeq
  const before = readAloudEnabled()
  let applied = false
  // The store write waits behind user writes. Re-checking at the write point is
  // what stops a slow poll read from overwriting a newer toggle: the token
  // catches a write that started later, and the Desktop reply rule catches a
  // newer record already in the store.
  await enqueueReadAloudWrite(async () => {
    const decision = readAloudAdoptionDecision({
      token,
      currentToken: readAloudSeq,
      local: storedReadAloud(),
      shared: state,
    })
    if (decision !== "adopt") {
      logEvent("read-aloud adopt skipped", {surface: "tui", reason: decision, updatedAt: state.updatedAt})
      return
    }
    readAloudSeq += 1
    await storeReadAloud(state)
    applied = true
  })
  if (!applied) return false
  logEvent("read-aloud sync", {
    surface: "tui",
    reason,
    from: before,
    to: state.readAloud,
    updatedAt: state.updatedAt,
  })
  return true
}

/**
 * The TUI's only read-aloud writer. The shared file is the source of truth, so
 * a Desktop choice appears here and a TUI choice appears on the Desktop; the
 * host store is the reactive cache. Writes are serialized and committed with a
 * compare-and-swap, so a stale whole-file replace cannot beat a newer record.
 */
async function writeReadAloud(next: boolean, origin: ReadAloudUserOrigin) {
  const current = readAloudEnabled()
  const requestedAt = Date.now()
  const plan = planReadAloudWrite({
    surface: "tui", origin, current, next, updatedAt: requestedAt,
  })
  if (!plan.ok) {
    if (plan.reason === "not-a-user-origin") {
      logEvent("read-aloud write rejected", {surface: "tui", origin, reason: plan.reason})
    }
    return false
  }
  readAloudReady = true
  readAloudSeq += 1
  await saveSetting("readAloud", plan.to, origin, plan.state.updatedAt)
  const result = await enqueueReadAloudWrite(async () => {
    try {
      // Async so a transient lock is retried instead of surfacing `busy`.
      return await commitSharedReadAloudAsync({
        readAloud: plan.to,
        requestedAt,
        origin,
        surface: "tui",
      })
    } catch (error) {
      return {ok: false as const, error: "io" as const,
        detail: String((error as Error)?.message ?? error)}
    }
  })
  if (!result.ok) {
    // A newer choice on the other surface wins; adopt it instead of keeping a
    // value the shared file does not hold.
    if (result.state && isChosenReadAloud(result.state)) {
      await adoptSharedReadAloud(result.state, "shared-newer")
    }
    logError("read-aloud persist", result.detail ?? result.error)
    return false
  }
  if (result.state.updatedAt !== plan.state.updatedAt || result.state.origin !== origin) {
    // Main may clamp the timestamp past a future-stamped record; keep the local
    // marker equal to what is on disk so the next poll sees no difference.
    await storeReadAloud(result.state)
  }
  logEvent("read-aloud write", {
    surface: "tui",
    origin,
    from: plan.from,
    to: result.state.readAloud,
    updatedAt: result.state.updatedAt,
  })
  return true
}

function cycleNumber(key: keyof Settings, choices: number[], fallback: number, direction: number) {
  const current = Number((settings as any)[key] ?? fallback)
  let index = choices.findIndex(value => Math.abs(value - current) < 0.001)
  if (index < 0) index = 0
  const next = choices[(index + direction + choices.length) % choices.length]
  void saveSetting(key, next)
}

let idleApplyTimer: ReturnType<typeof setTimeout> | undefined

// Save the choice, then tell any running workers (debounced while cycling).
function chooseIdle(context: any, direction: number) {
  const next = nextVoiceIdle(idleMinutes(), direction)
  void saveSetting("idleMinutes", next).then(() => {
    if (idleApplyTimer) clearTimeout(idleApplyTimer)
    idleApplyTimer = setTimeout(async () => {
      try {
        await helperPayload(["warm", "--set-idle", String(idleMinutes() * 60)], 30000)
        toast(context, idleMinutes() === 0
          ? "Voice models stay loaded."
          : `Voice models unload after ${idleLabel(idleMinutes())} without use.`, "success")
      } catch (error: any) {
        logError("idle setting", error)
        toast(context, `Could not update running voice models: ${error?.message || error}`, "warning", 5000)
      }
    }, 500)
  })
}

async function unloadIdleModels(context: any) {
  const outcome = await unloadVoiceModels({
    live: liveEnabled() || livePreparing(),
    dictating: active(),
    speaking: !!speechChild,
    stop: () => helperPayload(["warm", "--stop"], 30000),
  })
  if (outcome.kind === "refused") toast(context, outcome.message, "warning")
  else if (outcome.kind === "error") {
    logError("unload voice models", new Error(outcome.message))
    toast(context, outcome.message, "warning", 5000)
  } else toast(context, outcome.message, "success")
}

function VoiceSettings(props: {onClose: () => void}) {
  const context = usePlugin()
  const theme = context.theme.surface("dialog")
  context.ui.dialog.set({size: "large", centered: true})
  const [tab, setTab] = createSignal<SettingsTabId>("voices")
  const [selected, setSelected] = createSignal(0)
  const [devices, setDevices] = createSignal<string[]>([])
  const [testStatus, setTestStatus] = createSignal("")
  const activeHint = () => SETTINGS_TABS.find(item => item.id === tab())?.hint ?? ""
  const keybindRows = () => keybindRowsTui({
    overrides: voiceKeybinds(),
    shortcuts: id => context.keymap.shortcuts(id),
  })

  const threshold = () => Number(settings.threshold ?? -35)
  const gain = () => Number(settings.gain ?? 0)
  const mic = () => settings.mic || "Automatic"

  async function selectMic() {
    try {
      const data = await helperPayload(["devices"], 30000)
      const list: string[] = Array.isArray(data.devices) ? data.devices : []
      setDevices(list)
      const options = [{title: "Automatic (best available input)", value: ""},
        ...list.map(name => ({title: name, value: name}))]
      const choice = await context.ui.dialog.select({
        title: "Microphone",
        current: settings.mic || "",
        options,
      })
      if (choice !== undefined) await saveSetting("mic", String(choice))
    } catch (error: any) {
      logError("microphone select", error)
      setTestStatus(error?.message || "Could not list microphones.")
    }
  }

  async function cycleMic(direction: number) {
    let list = devices()
    if (!list.length) {
      try {
        const data = await helperPayload(["devices"], 30000)
        list = Array.isArray(data.devices) ? data.devices : []
        setDevices(list)
      } catch (error: any) {
        logError("microphone list", error)
        setTestStatus(error?.message || "Could not list microphones.")
        return
      }
    }
    const options = ["", ...list]
    const current = settings.mic || ""
    let index = options.indexOf(current)
    if (index < 0) index = 0
    const next = options[(index + direction + options.length) % options.length]
    await saveSetting("mic", next)
  }

  async function testMicrophone() {
    if (active() || liveMode?.busy) {
      setTestStatus("Stop dictation or Live conversation before testing the microphone.")
      return
    }
    setTestStatus("Recording 2 s…")
    try {
      const args = ["record", "--seconds", "2", "--silence", "0", "--gain", String(gain())]
      if (settings.mic) args.push("--mic", settings.mic)
      const result = await helperPayload(args, 30000)
      const level = Number(result.rms || 0)
      const label = level < 20 ? "silent" : level < 100 ? "quiet" : level < 1000 ? "ok" : "strong"
      setTestStatus(`Input level ${Math.round(level)} · ${label} · peak ${result.peak ?? 0}`)
      try { rmSync(result.path, {force: true}) } catch {}
    } catch (error: any) {
      logError("microphone test", error)
      setTestStatus(error?.message || "Microphone test failed.")
    }
  }

  async function resetDefaults() {
    if (!updateSettings) return
    await updateSettings(draft => {
      draft.mic = ""
      draft.threshold = -35
      draft.gain = 6
      draft.voice = "heart"
      draft.idleMinutes = DEFAULT_IDLE_MINUTES
      draft.liveSilence = 0.8
      // Read replies aloud is a separate explicit choice: resetting the
      // microphone, gain or voice must never turn speech on.
    })
    chooseIdle(context, 0)
    setTestStatus("")
    toast(context, "Defaults restored.", "success")
    setSelected(firstItemIndex(visibleRows()))
  }

  function keybindValue(action: VoiceActionId): string {
    const row = keybindRows().find(item => item.action === action)
    if (!row) return "Not set"
    if (!row.available) return `${row.voice} · Desktop only`
    return `${row.voice} · ${KEYBIND_DIALOG_EFFECTIVE_LABEL}: ${row.effective ?? "Not reported"}`
  }

  async function changeKeybind(action: VoiceActionId) {
    const row = keybindRows().find(item => item.action === action)
    if (!row?.available) return
    const stored = voiceKeybinds()[action]
    const operation = await context.ui.dialog.select({
      title: `Shortcut: ${row.label}`,
      current: "change",
      options: [
        {title: "Type a new shortcut…", value: "change"},
        ...(stored !== undefined ? [{title: "Reset to the default", value: "reset"}] : []),
        ...(stored !== "none" ? [{title: "Disable this shortcut", value: "disable"}] : []),
      ],
    })
    if (!operation) return
    if (operation === "reset") {
      const error = persistVoiceKeybind(action, null)
      toast(context, error ?? `Shortcut reset to its default. ${KEYBIND_RESTART_LIMITATION}`,
        error ? "error" : "success", 6000)
      return
    }
    if (operation === "disable") {
      const error = persistVoiceKeybind(action, "none")
      toast(context, error ?? `Shortcut disabled. ${KEYBIND_RESTART_LIMITATION}`,
        error ? "error" : "success", 6000)
      return
    }

    const entered = await context.ui.dialog.prompt({
      title: `Shortcut: ${row.label}`,
      description:
        `${KEYBIND_HOST_SETTINGS_NOTICE} Type a chord such as ctrl+alt+v, or none to disable it. ` +
        KEYBIND_RESTART_LIMITATION,
      placeholder: "ctrl+alt+v",
      value: stored === undefined || stored === "none" ? "" : stored,
    })
    if (entered === undefined) return
    const check = resolveVoiceBind({action, value: entered, current: voiceKeybinds()})
    if (check.blocked) {
      toast(context, check.message, "warning", 7000)
      return
    }
    if (check.requiresConfirmation) {
      const confirmed = await context.ui.dialog.confirm({
        title: "Shortcut already used",
        message: check.message,
        label: {confirm: "Use anyway"},
      })
      if (!confirmed) return
    }
    const error = persistVoiceKeybind(action, check.bind ?? entered)
    toast(context, error ?? `Shortcut saved. ${KEYBIND_RESTART_LIMITATION}`,
      error ? "error" : "success", 6000)
  }

  const rows = () => {
    const list: SettingsRow[] = [
      {
        kind: "item", tab: tabOf("tui", "voice"), id: "voice", label: "Read-aloud voice",
        description: "Local Kokoro voice used for spoken replies. Preview is not required to change it.",
        value: readAloudVoice,
        adjust: cycleVoice,
        activate: () => cycleVoice(1),
      },
      {
        kind: "item", tab: tabOf("tui", "testSpeech"), id: "testSpeech", label: "Test read-aloud",
        description: "Speaks a sample. Use the footer speaker button to mute and unmute; it resumes the sample.",
        value: () => "Play sample",
        activate: () => {
          if (liveMode?.busy) {
            setTestStatus("Stop Live conversation before playing a read-aloud sample.")
            return
          }
          if (!readAloudEnabled()) {
            setTestStatus("Enable Read replies aloud first.")
            return
          }
          setTestStatus("")
          speakReply(context, voiceSample(validVoice(settings.voice)))
        },
      },
      {kind: "section", tab: tabOf("tui", "mic"), title: "Microphone"},
      {
        kind: "item", tab: tabOf("tui", "mic"), id: "mic", label: "Input",
        description: "Automatic chooses the real input before virtual devices. Enter opens the full list.",
        value: mic,
        adjust: cycleMic,
        activate: selectMic,
      },
      {
        kind: "item", tab: tabOf("tui", "threshold"), id: "threshold", label: "Speech threshold",
        description: "Controls which audio is sent to recognition, not when recording stops. Lower it for quieter speech.",
        value: () => `${threshold()} dB`,
        adjust: direction => cycleNumber("threshold", THRESHOLD_CHOICES, -35, direction),
      },
      {
        kind: "item", tab: tabOf("tui", "gain"), id: "gain", label: "Input gain",
        description: "Boosts a quiet microphone. Try 6–12 dB if speech is soft; avoid clipping loud input.",
        value: () => gain() === 0 ? "Off" : `+${gain()} dB`,
        adjust: direction => cycleNumber("gain", GAIN_CHOICES, 0, direction),
      },
      {
        kind: "item", tab: tabOf("tui", "test"), id: "test", label: "Test microphone",
        description: "Records 2 seconds and reports the level. It does not transcribe or send.",
        value: () => testStatus() || "Run test",
        activate: testMicrophone,
      },
      {kind: "section", tab: tabOf("tui", "live"), title: "LIVE CONVERSATION"},
      {
        kind: "item", tab: tabOf("tui", "live"), id: "live", label: "Live conversation",
        description: "Optional hands-free chat with the model selected in OpenCode, local or cloud. Replies stream aloud and stop when you speak. Ctrl+Alt+L toggles it; use headphones. It starts Off and never starts because read-aloud is on.",
        value: () => livePreparing() ? "Starting…" : liveEnabled() ? "On" : "Off",
        adjust: () => { void toggleLive(context) },
        activate: () => { void toggleLive(context) },
      },
      {
        kind: "item", tab: tabOf("tui", "liveDestination"), id: "liveDestination",
        label: "Conversation model destination",
        description: () => `${liveDestinationDetail(liveDestination())} Checked when Live starts; this row does not start it.`,
        value: () => {
          const destination = liveDestination()
          if (!destination) return "Not checked"
          const label = liveDestinationLabel(destination)
          return liveEnabled() || livePreparing() ? label : `Last: ${label}`
        },
      },
      {
        kind: "item", tab: tabOf("tui", "liveSilence"), id: "liveSilence", label: "Pause before replying",
        description: "Live mode only: silence that ends a spoken turn. Increase this if it answers during your pauses. Applies the next time Live starts.",
        value: () => `${settings.liveSilence ?? 0.8} s`,
        adjust: direction => cycleNumber("liveSilence", LIVE_SILENCE_CHOICES, 0.8, direction),
      },
      {kind: "section", tab: tabOf("tui", "idle"), title: "Memory"},
      {
        kind: "item", tab: tabOf("tui", "idle"), id: "idle", label: "Unload voice models when idle",
        description: "Frees memory after this long without dictation or read-aloud. Models reload on the next use and dictation tells you while it loads. Off keeps them loaded.",
        value: () => idleLabel(idleMinutes()),
        adjust: direction => chooseIdle(context, direction),
        activate: () => chooseIdle(context, 1),
      },
      {
        kind: "item", tab: tabOf("tui", "unload"), id: "unload", label: "Unload voice models now",
        description: "Frees memory immediately. Models reload on the next use. End Live, stop dictation or stop read-aloud first.",
        value: () => "Unload",
        activate: () => { void unloadIdleModels(context) },
      },
      {kind: "section", tab: tabOf("tui", "reset"), title: "Behavior"},
      {
        kind: "item", tab: tabOf("tui", "reset"), id: "reset", label: "Reset to defaults",
        description: "Manual on/off recording, -35 dB speech threshold, +6 dB gain, automatic microphone, models unload after 30 min idle.",
        value: () => "Restore",
        activate: resetDefaults,
      },
      {
        kind: "item", tab: tabOf("tui", "readAloud"), id: "readAloud", label: "Read replies aloud",
        description: "Speaks the final assistant reply through the Windows speakers. Turn it off for silent chat.",
        value: () => readAloudEnabled() ? "On" : "Off",
        adjust: () => { void writeReadAloud(!readAloudEnabled(), "tui-row").then(ok => {
          if (!ok) toast(context, READ_ALOUD_PERSIST_FAILURE, "error")
        }) },
        activate: () => { void writeReadAloud(!readAloudEnabled(), "tui-row").then(ok => {
          if (!ok) toast(context, READ_ALOUD_PERSIST_FAILURE, "error")
        }) },
      },
      {kind: "section", tab: tabOf("tui", "keybind-dictate"), title: "Keybinds"},
      {
        kind: "item", tab: tabOf("tui", "keybind-dictate"), id: "keybind-dictate",
        label: "Dictate into message",
        description: `${KEYBIND_HOST_SETTINGS_NOTICE} ${KEYBIND_RESTART_LIMITATION}`,
        value: () => keybindValue("dictate"),
        adjust: () => { void changeKeybind("dictate") },
        activate: () => { void changeKeybind("dictate") },
      },
      {
        kind: "item", tab: tabOf("tui", "keybind-read-last"), id: "keybind-read-last",
        label: "Read the last reply aloud",
        description: `${KEYBIND_HOST_SETTINGS_NOTICE} ${KEYBIND_RESTART_LIMITATION}`,
        value: () => keybindValue("read-last"),
        adjust: () => { void changeKeybind("read-last") },
        activate: () => { void changeKeybind("read-last") },
      },
      {
        kind: "item", tab: tabOf("tui", "keybind-read-aloud"), id: "keybind-read-aloud",
        label: "Toggle reply sound",
        description: `${KEYBIND_HOST_SETTINGS_NOTICE} ${KEYBIND_RESTART_LIMITATION}`,
        value: () => keybindValue("read-aloud"),
        adjust: () => { void changeKeybind("read-aloud") },
        activate: () => { void changeKeybind("read-aloud") },
      },
      {
        kind: "item", tab: tabOf("tui", "keybind-voices"), id: "keybind-voices",
        label: "Open the voice library",
        description: "The voice library opens from the Desktop pill; this TUI has no command for it, so its shortcut is reference only.",
        value: () => keybindValue("voices"),
      },
      {
        kind: "item", tab: tabOf("tui", "keybinds-notice"), id: "keybinds-notice",
        label: "Shortcut behavior",
        description: `${KEYBIND_HOST_SETTINGS_NOTICE} ${KEYBIND_RESTART_LIMITATION}`,
        value: () => keybindStoreNotice(voiceKeybindStatus()) || "Shared with the Desktop",
      },
    ]
    return list
  }

  const visibleRows = () => rows().filter(row => row.tab === tab())
  function firstItemIndex(list: SettingsRow[]) {
    const index = list.findIndex(row => row.kind === "item")
    return index < 0 ? 0 : index
  }
  const current = () => {
    const all = visibleRows()
    let index = selected()
    if (index < 0 || index >= all.length || all[index].kind === "section") {
      index = all.findIndex(row => row.kind === "item")
    }
    return index < 0 ? undefined : all[index]
  }

  function switchTab(next: SettingsTabId) {
    setTab(next)
    setSelected(firstItemIndex(rows().filter(row => row.tab === next)))
  }

  function cycleTab(direction: number) {
    switchTab(stepTab(tab(), direction))
  }

  function move(direction: number) {
    const all = visibleRows()
    if (!all.length) return
    let index = selected()
    for (let step = 0; step < all.length; step++) {
      index = (index + direction + all.length) % all.length
      if (all[index].kind === "item") { setSelected(index); return }
    }
  }

  function adjust(direction: number) {
    const row = current()
    if (row?.kind === "item" && row.adjust) row.adjust(direction)
  }

  function activate() {
    const row = current()
    if (row?.kind !== "item") return
    if (row.activate) row.activate()
    else row.adjust?.(1)
  }

  function back() {
    props.onClose()
  }

  context.keymap.layer(() => ({
    mode: "global",
    priority: 20,
    commands: [
      {id: "tui.voice.settings.up", title: "Up", bind: "up", run: () => move(-1)},
      {id: "tui.voice.settings.down", title: "Down", bind: "down", run: () => move(1)},
      {id: "tui.voice.settings.left", title: "Decrease", bind: "left", run: () => adjust(-1)},
      {id: "tui.voice.settings.right", title: "Increase", bind: "right", run: () => adjust(1)},
      {id: "tui.voice.settings.tab", title: "Next section", bind: "tab", run: () => cycleTab(1)},
      {id: "tui.voice.settings.tab.back", title: "Previous section", bind: "shift+tab", run: () => cycleTab(-1)},
      {id: "tui.voice.settings.enter", title: "Choose", bind: "return", run: () => activate()},
      {id: "tui.voice.settings.back", title: "Back", bind: "escape", run: () => back()},
    ],
    bindings: [
      "tui.voice.settings.up", "tui.voice.settings.down",
      "tui.voice.settings.left", "tui.voice.settings.right",
      "tui.voice.settings.tab", "tui.voice.settings.tab.back",
      "tui.voice.settings.enter", "tui.voice.settings.back",
    ],
  }))

  return (
    <box flexDirection="column" width="100%" backgroundColor={theme.background.raised.base}
      border borderStyle="rounded" borderColor={theme.border.base}
      paddingLeft={2} paddingRight={2} paddingTop={1} paddingBottom={1}>
        <text fg={theme.text.base}>Voice settings</text>
        <text fg={theme.text.muted} wrapMode="word">
          Manual dictation never sends: it types into the message box for review. Optional Live
          conversation sends finalized turns to the model selected in OpenCode, local or cloud, only
          while you turn it on. Audio and speech processing stay on this machine.
        </text>
        <box height={1} />
        <box flexDirection="row" paddingBottom={1}>
          <For each={SETTINGS_TABS}>{item => (
            <box paddingLeft={1} paddingRight={1}
              backgroundColor={tab() === item.id ? theme.background.action.primary.focused : undefined}
              onMouseDown={() => switchTab(item.id)}>
              <text fg={tab() === item.id ? theme.text.action.primary.focused : theme.text.muted}>
                {item.label}
              </text>
            </box>
          )}</For>
        </box>
        <text fg={theme.text.faint} wrapMode="word">{activeHint()}</text>
        <box height={1} />
        <For each={visibleRows()}>{(row, index) => row.kind === "section" ? (
          <box flexDirection="column" paddingTop={index() === 0 ? 0 : 1}>
            <text fg={theme.text.faint}>{row.title}</text>
          </box>
        ) : (
          <box flexDirection="column">
            <box flexDirection="row" paddingLeft={1} paddingRight={1}
              backgroundColor={selected() === index() ? theme.background.action.primary.focused : undefined}
              onMouseDown={() => setSelected(index())}>
              <text fg={selected() === index() ? theme.text.action.primary.focused : theme.text.faint}>
                {selected() === index() ? "▸ " : "  "}
              </text>
              <text fg={selected() === index() ? theme.text.action.primary.focused : theme.text.muted}>{row.label}</text>
              <box flexGrow={1} />
              {row.adjust ? (
                <box flexDirection="row">
                  <box onMouseDown={() => row.adjust?.(-1)}><text fg={theme.text.muted}>‹ </text></box>
                  <text fg={theme.text.base}>{row.value()}</text>
                  <box onMouseDown={() => row.adjust?.(1)}><text fg={theme.text.muted}> ›</text></box>
                </box>
              ) : (
                <box onMouseDown={() => row.activate?.()}>
                  <text fg={selected() === index() ? theme.text.action.primary.focused : theme.text.base}>{row.value()}</text>
                </box>
              )}
            </box>
            {selected() === index() ? (
              <box paddingLeft={4} paddingRight={2}>
                <text fg={theme.text.faint} wrapMode="word">{typeof row.description === "function" ? row.description() : row.description}</text>
              </box>
            ) : null}
          </box>
        )}</For>
        {testStatus() && tab() !== tabOf("tui", "test") ? (
          <box paddingTop={1}>
            <text fg={theme.text.faint} wrapMode="word">{testStatus()}</text>
          </box>
        ) : null}
        <box height={1} />
        <box flexDirection="row" justifyContent="space-between" paddingTop={1}>
          <text fg={theme.text.faint}>tab sections · ↑↓ select · ←→ change</text>
          <box onMouseDown={() => props.onClose()}>
            <text fg={theme.text.muted}>esc close</text>
          </box>
        </box>
    </box>
  )
}

function openSettings(context: any) {
  refreshVoiceKeybinds()
  setSettingsOpen(true)
  context.ui.dialog.set({size: "large", centered: true})
  context.ui.dialog.show(() => (
    <VoiceSettings onClose={() => { setSettingsOpen(false); context.ui.dialog.clear() }} />
  ))
}

function VoiceButton(props: {sessionID?: string; panel: any; theme: any}) {
  let lastAction = 0
  let downAt = 0
  let lastUp = 0
  const activate = () => {
    const now = Date.now()
    if (now - lastAction < 500) return
    lastAction = now
    onToggle()
  }
  const down = () => {
    downAt = Date.now()
    activate()
  }
  const up = () => {
    const now = Date.now()
    if (downAt) { downAt = 0; lastUp = now; return }
    if (now - lastUp < 50) return
    lastUp = now
    activate()
  }
  createEffect(() => {
    if (props.sessionID && props.sessionID !== lastSession) {
      // Thinking/listening belong to the old session and are canceled. A turn
      // already transcribing is allowed to finish and queue into that session.
      if (lastSession && active() && phase() !== "transcribing") cancelDictation()
      lastSession = props.sessionID
    }
  })
  const indicator = () =>
    liveEnabled() && phase() === "listening" ? {glyph: "◉", color: props.theme.text.feedback.success.base}
      : liveEnabled() && phase() === "speaking" ? {glyph: "▶", color: props.theme.text.feedback.success.base}
      : phase() === "listening" ? {glyph: "●", color: props.theme.text.feedback.warning.base}
      : phase() === "transcribing" || phase() === "thinking" ? {glyph: "◐", color: props.theme.text.feedback.info.base}
      : phase() === "error" ? {glyph: "✕", color: props.theme.text.feedback.error.base}
      : {glyph: "○", color: props.theme.text.muted}
  return (
    <box flexDirection="row" backgroundColor={props.panel}
      onMouseDown={down} onMouseUp={up}>
      <text fg={indicator().color} onMouseDown={down} onMouseUp={up}>
        {indicator().glyph}
      </text>
      <text fg={indicator().color} onMouseDown={down} onMouseUp={up}>{"🎙\uFE0E"}</text>
    </box>
  )
}

function MuteButton(props: {panel: any; theme: any}) {
  let lastAction = 0
  let downAt = 0
  let lastUp = 0
  // While Live is on the speaker controls Live's own mute, not read-aloud.
  const silent = () => liveEnabled() ? liveMuted() : !readAloudEnabled()
  const activate = () => {
    const now = Date.now()
    if (now - lastAction < 500) return
    lastAction = now
    onMute()
  }
  const down = () => {
    downAt = Date.now()
    activate()
  }
  const up = () => {
    const now = Date.now()
    if (downAt) { downAt = 0; lastUp = now; return }
    if (now - lastUp < 50) return
    lastUp = now
    activate()
  }
  return (
    <box flexDirection="row" backgroundColor={props.panel}
      onMouseDown={down} onMouseUp={up}>
      <text fg={!silent() ? props.theme.text?.base : props.theme.text?.muted}
        onMouseDown={down} onMouseUp={up}>
        {!silent() ? "🔊\uFE0E" : "🔇\uFE0E"}
      </text>
    </box>
  )
}

export default Plugin.define({
  id: "tui.voice",
  async setup(context) {
    const [stored, update] = context.storage.store<Settings>("tui-voice", {
      // Off by default. The shared read-aloud file is the source of truth; the
      // host store keeps its key as a cache and never writes this default.
      initial: {mic: "", voice: "heart", threshold: -35, gain: 6, readAloud: false},
    })
    settings = stored as Settings
    updateSettings = update
    refreshVoiceKeybinds()

    // Reconcile with the shared choice once, before any reply can end. A
    // legacy true value has no user marker, so it migrates to Off rather than
    // turning speech back on in a fresh TUI. A failed read is fail-closed.
    // The snapshot and file version are captured together, before the first
    // await, so a Desktop write during the host-store update is not skipped. A
    // newer concurrent choice wins at the commit below.
    let startupSnapshot: ReadAloudStartupSnapshot = {shared: null, version: null}
    try {
      startupSnapshot = readReadAloudStartupSnapshot()
    } catch (error) {
      logError("read-aloud read", error)
    }
    const decision = reconcileReadAloud({
      readAloud: settings.readAloud,
      updatedAt: settings.readAloudUpdatedAt ?? 0,
      origin: settings.readAloudOrigin,
      surface: "tui",
    }, startupSnapshot.shared, "tui")
    if (decision.writeLocal) {
      const before = settings.readAloud
      await update(draft => {
        draft.readAloud = decision.readAloud
        draft.readAloudOrigin = decision.origin
        draft.readAloudUpdatedAt = decision.updatedAt
      })
      logEvent(decision.reason === "migrate-legacy" ? "read-aloud migrate" : "read-aloud sync", {
        surface: "tui",
        reason: decision.reason,
        from: before,
        to: decision.readAloud,
        updatedAt: decision.updatedAt,
      })
    }
    // Re-read at commit: a concurrent Desktop choice wins over this snapshot
    // rather than being overwritten by it. The async commit retries a transient
    // lock and never blocks the TUI thread.
    const startup = await commitStartupReadAloud(startupSnapshot, decision)
    const followUp = readAloudStartupFollowUp(startup)
    if (followUp.kind === "adopt") {
      await adoptSharedReadAloud(followUp.state, "shared-newer")
    } else if (followUp.kind === "failure") {
      logError("read-aloud persist", followUp.detail ?? followUp.error)
    }
    readAloudReady = true
    // The first effect run must not treat this load as a user toggle.
    lastReadAloud = readAloudEnabled()

    // Observe a newer Desktop choice while the TUI stays open. The version
    // check keeps the poll to a stat in the common case. Starting from the
    // pre-await snapshot means a write during startup is not skipped.
    let sharedVersion = startupSnapshot.version
    let pollInFlight = false
    const readAloudTimer = setInterval(() => {
      if (pollInFlight) return
      pollInFlight = true
      void (async () => {
        try {
          const change = pollReadAloudChange(sharedVersion)
          if (!change) return
          if (!change.shared) {
            sharedVersion = change.version
            return
          }
          const local = storedReadAloud()
          if (!shouldAdoptSharedReadAloud(local, change.shared)) {
            sharedVersion = change.version
            return
          }
          const adopted = await adoptSharedReadAloud(change.shared, "shared-newer")
          // A superseded adoption leaves the baseline untouched, so the next
          // poll re-reads the record instead of skipping it forever.
          if (adopted) sharedVersion = change.version
        } catch (error) {
          logError("read-aloud sync", error)
        } finally {
          pollInFlight = false
        }
      })()
    }, readAloudPollMs())
    readAloudTimer.unref?.()

    onToggle = () => { void toggleVoice(context) }
    onMute = () => { void toggleMute(context) }
    const disposeLive = configureLiveMode(context)
    prewarmWorkers()
    void prepareDependencies(context)
    context.ui.toast.show({title: "tui-voice", message: "Ready · F9 or Ctrl+Alt+V", variant: "info", duration: 3000})

    createEffect(() => {
      const enabled = readAloudEnabled()
      // Live owns the microphone while busy; the deferred branch only records
      // the interrupted ordinary reply and never touches Live's own speech.
      applyReadAloudToggle({
        enabled,
        previous: lastReadAloud,
        liveBusy: Boolean(liveMode?.busy) || livePreparing(),
        interrupted: interruptedSpeech,
        cancel: () => deferredReadAloudResume.cancel(),
        interrupt: () => interruptSpeech(),
        defer: reply => {
          const contextID = readAloudContext(context)
          // A home or plugin route cannot own the reply; never arm there.
          if (contextID === "route:none") return
          deferredReadAloudResume.defer(reply, contextID)
          logEvent("read-aloud defer", {sessionID: reply.sessionID})
        },
        resume: pending => resumeInterruptedSpeech(context, pending),
      })
      lastReadAloud = enabled
    })

    createEffect(() => {
      const route = context.ui.router.current()
      // A chat switch ends Live; its unfinished words go back to their draft.
      liveMode?.checkRoute()
      // A chat or model change retires a deferred resume for the old context.
      deferredReadAloudResume.retain(readAloudContext(context))
      if (route?.type === "session" &&
          pendingDrafts.hasSession(route.sessionID)) {
        void flushPending(context)
      }
    })

    const stopText = context.data.on("session.text.ended", (event: any) => {
      const route = context.ui.router.current()
      if (route?.type !== "session" || route.sessionID !== event?.data?.sessionID) return
      const text = String(event?.data?.text || "").trim()
      // Only Live-owned replies are suppressed. A manual reply in the same chat
      // still reaches ordinary read-aloud.
      if (text && !liveMode?.ownsMessage(event?.data?.assistantMessageID)) {
        speakReply(context, text, {sessionID: event?.data?.sessionID})
      }
      if (pendingDrafts.hasSession(route.sessionID)) {
        void flushPending(context)
      }
    })

    const offFooter = context.ui.slot({
      append: "prompt.footer",
      render: input => {
        const [marker, setMarker] = createSignal<any>()
        createEffect(() => {
          const node = marker()
          const sessionID = input.sessionID
          if (!node || !sessionID) return
          composers.set(sessionID, {marker: node, normal: () => input.mode === "normal"})
          if (pendingDrafts.size) void flushPending(context)
          onCleanup(() => {
            if (composers.get(sessionID)?.marker === node) composers.delete(sessionID)
          })
        })
        if (settingsOpen()) return <box height={1} />
        const theme = context.theme.surface("dialog")
        const panel = theme.background?.raised?.max
        return (
          <box flexDirection="row" height={1} ref={setMarker}>
            <text fg={panel}>▐</text>
            <box flexDirection="row" height={1} backgroundColor={panel}>
              <VoiceButton sessionID={input.sessionID} panel={panel} theme={theme} />
              <text> </text>
              <text fg={theme.background?.raised?.base}>│</text>
              <MuteButton panel={panel} theme={theme} />
            </box>
            <text fg={panel}>▌</text>
          </box>
        )
      },
    })

    context.keymap.layer(() => {
      // One stored chord drives both surfaces. The TUI's two-id actions apply
      // it to the primary command and leave the legacy `.alt` unbound, so the
      // old chord becomes inert instead of staying active beside the new one.
      const dictateBinds = tuiCommandBindPair(voiceKeybinds(), "dictate")
      const readLastBinds = tuiCommandBindPair(voiceKeybinds(), "read-last")
      const readAloudBinds = tuiCommandBindPair(voiceKeybinds(), "read-aloud")
      const liveBinds = tuiCommandBindPair(voiceKeybinds(), "live")
      return {
        mode: "global",
        commands: [
          {
            id: "tui.voice.live",
            title: "Voice: Toggle Live conversation",
            group: "Voice",
            bind: liveBinds[0] ?? false,
            palette: true,
            slash: {name: "voice-live"},
            // Return void so the host keymap never keeps this command pending
            // for the lifetime of the Live run; the toggle is re-entrant and
            // decides start/stop from the current state on every press.
            run: () => { void toggleLive(context) },
          },
          {
            id: "tui.voice.toggle",
            title: "Voice: Dictate into message",
            group: "Voice",
            bind: dictateBinds[0] ?? false,
            palette: true,
            slash: {name: "dictate", aliases: ["voice"]},
            run: () => toggleVoice(context),
          },
          {
            id: "tui.voice.toggle.alt",
            title: "Voice: Dictate into message (Ctrl+Alt+V)",
            group: "Voice",
            bind: dictateBinds[1] ?? false,
            palette: false,
            run: () => toggleVoice(context),
          },
          {
            id: "tui.voice.recover",
            title: "Voice: Insert last dictation text",
            group: "Voice",
            palette: true,
            slash: {name: "voice-text"},
            run: () => {
              const route = context.ui.router.current()
              if (route?.type !== "session" || lastDictation?.sessionID !== route.sessionID || !lastDictation?.text) {
                toast(context, "No dictation to recover in this chat.", "info")
                return
              }
              // Reuse the exact receipt: repeat only after its pending write succeeds.
              queueDraft(context, lastDictation)
            },
          },
          {
            id: "tui.voice.read-last",
            title: "Voice: Read last reply aloud",
            group: "Voice",
            bind: readLastBinds[0] ?? false,
            palette: true,
            slash: {name: "read-last"},
            run: async () => {
              try {
                await readLastReply(context, {
                  enabled: () => readAloudEnabled() && !liveMode?.busy,
                  generation: () => speechGeneration,
                  notify: message => toast(context, message, "info"),
                  replay: (text, sessionID) => {
                    stopSpeech()
                    speechState = null
                    interruptedSpeech = null
                    speakReply(context, text, {sessionID})
                  },
                })
              } catch (error: any) {
                logError("read-last", error)
                toast(context, "Could not load the last reply. Try /read-last again.", "error")
              }
            },
          },
          {
            id: "tui.voice.mic",
            title: "Voice: Choose microphone",
            group: "Voice",
            palette: true,
            run: () => chooseMic(context),
          },
          {
            id: "tui.voice.mute",
            title: "Voice: Toggle reply sound",
            group: "Voice",
            bind: readAloudBinds[0] ?? false,
            palette: true,
            run: () => toggleMute(context),
          },
          {
            id: "tui.voice.mute.alt",
            title: "Voice: Toggle reply sound (F10)",
            group: "Voice",
            bind: readAloudBinds[1] ?? false,
            palette: false,
            run: () => toggleMute(context),
          },
          {
            id: "tui.voice.settings",
            title: "Voice: Settings",
            group: "Voice",
            bind: "ctrl+alt+s",
            palette: true,
            run: () => openSettings(context),
          },
        ],
      }
    })

    return () => {
      clearInterval(readAloudTimer)
      deferredReadAloudResume.cancel()
      liveAttempt += 1
      setLivePreparing(false)
      disposeLive()
      stopText()
      offFooter()
      stopSpeech()
      stopVoice()
      pendingDrafts.clear()
      composers.clear()
    }
  },
})
