import type { Plugin } from "@opencode/plugin/gui"
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { readFileSync, readdirSync, unlinkSync } from "node:fs"
import { connect } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Voice } from "./ipc"
import { LIVE_SPEECH_PROTOCOL, playbackSeconds, validSpeechBatch } from "./speech_progress"
import { KeybindSync } from "./keybind_sync"
import {
  clearStoredBind,
  readKeybindStore,
  setStoredBind,
  updateKeybindStore,
} from "./keybind_store"
import { toWireKeybinds } from "./keybind_record"
import { hostAlive, hostEnv, hostKillGroup, hostPid, hostPlatformName, hostUid } from "./runtime_safe"
import type { VoiceActionId } from "./keybinds"

declare const __VOICE_BUILD__: string

type Kind = "say" | "clone"
type Job = {
  kind: Kind
  child: ChildProcess
  window: number
  sessionID: string
  control?: string
  stdout: string
  stderr: string
  stopped: boolean
}

type DictationJob = {
  turnID: string
  sessionID?: string
  window: number
  stage: "starting" | "listening" | "stopping" | "terminal" | "abandoned"
  startTimer?: ReturnType<typeof setTimeout>
  stopTimer?: ReturnType<typeof setTimeout>
  registered: boolean
  stopSent: boolean
  stopSocket?: ReturnType<typeof connect>
  control?: string
  capture?: Capture
  /** Live conversation: the helper runs `listen` and its turns go out on `live`. */
  conversation?: boolean
}

const LIVE_CAPTURE_EVENTS = new Set(["speech_start", "speech_end", "partial", "turn"])

/** The helper's end-of-turn silence, clamped to the range it accepts. */
export function liveSilence(value: unknown) {
  const seconds = typeof value === "number" && Number.isFinite(value) ? value : 0.8
  return Math.min(5, Math.max(0.2, seconds))
}

/** The helper arguments for one microphone turn: manual dictation or Live. */
export function captureArgs(helper: string, input: {
  threshold?: number; gain?: number; mic?: string; conversation?: boolean; silence?: number
}) {
  const args = [helper, input.conversation ? "listen" : "dictate",
    "--threshold", String(input.threshold ?? -35), "--gain", String(input.gain ?? 6)]
  // Only Desktop Live asks the helper to commit shorter chunks for previews.
  if (input.conversation) args.push("--silence", String(liveSilence(input.silence)), "--fast-preview")
  if (input.mic) args.push("--mic", input.mic)
  return args
}

/** A validated `live` IPC payload for one helper line, or undefined to drop it. */
export function liveCaptureEvent(turnID: string, value: any) {
  if (!LIVE_CAPTURE_EVENTS.has(value?.event) || !Number.isSafeInteger(value?.turn_id) || value.turn_id < 1) return undefined
  return {
    turnID,
    event: value.event as "speech_start" | "speech_end" | "partial" | "turn",
    turn_id: value.turn_id as number,
    ...(value.event === "turn" || value.event === "partial" ? {text: typeof value.text === "string" ? value.text : ""} : {}),
    ...(typeof value.reason === "string" ? {reason: value.reason} : {}),
  }
}

type Capture = {
  child: ChildProcess
  window: number
  released: Promise<boolean>
  settle: (released: boolean) => void
  reaper?: ReturnType<typeof setTimeout>
  killer?: ChildProcess
  cleanup: "open" | "terminating" | "forcing" | "failed"
  /** The recorder (ffmpeg) the helper reported; it must be gone before release. */
  recorderPid?: number
  /** The turn this capture belongs to; `status` reports it until the recorder is gone. */
  turnID: string
}

/** How long main waits, after the helper exits, for the recorder to be gone. */
const RECORDER_EXIT_BUDGET = 3000

const MAX_LOG = 4000
const MAX_DICTATION_LINE = 1_000_000

// A helper that is alive but silent would otherwise leave the UI in
// "Starting" or "Transcribing" forever. Both budgets end the job with an
// error so the surface can recover.
const DICTATION_START_BUDGET = 45_000
const DICTATION_STOP_BUDGET = 75_000
const DICTATION_EXIT_BUDGET = 3000
const DICTATION_KILL_BUDGET = 2000
const DICTATION_CLEANUP_ERROR = "The previous microphone helper did not close. Close it in your system process manager, then retry Voice."

// The IPC event schema requires non-empty strings for requestID and sessionID.
// Normalise every value that can reach an emit, so a stale intent or an older
// window generation produces a clean error instead of a raw SchemaError.
function asID(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

let cachedHelper: string | undefined

// The host evaluates this bundle as CommonJS text without __dirname, so the
// plugin directory comes from the server's own plugin listing at runtime.
async function helperPath(client: { plugin: { list(input?: unknown): Promise<any> } }, id: string) {
  if (cachedHelper) return cachedHelper
  const result = await client.plugin.list()
  const list = Array.isArray(result?.data) ? result.data : []
  const entry = list.find((item: any) => item?.id === id)
  const directory = entry?.source?.path
  if (!directory) throw new Error(`Could not locate the ${id} plugin directory.`)
  cachedHelper = join(directory, "voice_helper.py")
  return cachedHelper
}

let cachedPython: string | undefined

// The helper switches itself into the stack interpreter; this only needs a
// working Python to start with, the same probe the TUI uses.
function python() {
  if (cachedPython) return cachedPython
  const override = hostEnv().TUI_VOICE_PYTHON
  const candidates = override
    ? [override]
    : hostPlatformName() === "win32"
      ? ["python", "py", "python3"]
      : ["python3", "python"]
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ["-c", "import sys"], {
      stdio: "ignore",
      timeout: 5000,
      windowsHide: true,
    })
    if (probe.status === 0) {
      cachedPython = candidate
      return candidate
    }
  }
  throw new Error(
    "No Python interpreter was found for local speech. Set TUI_VOICE_PYTHON or run the tui-voice installer.",
  )
}

function killTree(child: ChildProcess) {
  if (hostPlatformName() === "win32" && child.pid) {
    const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    })
    killer.on("error", () => {
      try {
        child.kill()
      } catch {}
    })
    return
  }
  try {
    child.kill("SIGTERM")
  } catch {}
}

// Quit-time teardown: the app may exit before an async taskkill is even
// scheduled, so block until the player tree is gone. Only used while closing.
function killTreeSync(child: ChildProcess) {
  if (hostPlatformName() === "win32" && child.pid) {
    try {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
        timeout: 3000,
      })
      return
    } catch {}
  }
  try {
    // Let the helper's SIGTERM path close its control channel and unlink its
    // current chunk instead of leaking the WAV to a SIGKILL.
    child.kill("SIGTERM")
  } catch {}
}

function scratchDir() {
  if (hostPlatformName() === "win32") {
    const token =
      (hostEnv().USERNAME || "user")
        .replace(/[^A-Za-z0-9_.-]+/g, "-")
        .replace(/^-+|-+$/g, "") || "user"
    return join(tmpdir(), `tui-voice-${token}`)
  }
  const runtime = hostEnv().XDG_RUNTIME_DIR
  if (runtime) return join(runtime, "tui-voice")
  return join(tmpdir(), `tui-voice-${hostUid()}`)
}

function controlPid(endpoint?: string) {
  if (!endpoint) return undefined
  try {
    const payload = JSON.parse(readFileSync(endpoint, "utf8"))
    return typeof payload?.pid === "number" ? payload.pid : undefined
  } catch {
    return undefined
  }
}

// A hard-killed player cannot run its `finally` cleanup. Remove only this
// helper's reply WAVs; the filename carries the helper's own pid.
function purgeSpeechWavs(pid?: number) {
  if (!pid) return
  try {
    const prefix = `tui-voice-reply-${pid}-`
    for (const name of readdirSync(scratchDir())) {
      if (!name.startsWith(prefix) || !name.endsWith(".wav")) continue
      try {
        unlinkSync(join(scratchDir(), name))
      } catch {}
    }
  } catch {}
}

// The helper publishes a token-protected loopback endpoint; a stop request runs
// in the helper, which owns the player, so no orphan process keeps talking.
function sendStop(endpoint?: string) {
  if (!endpoint) return false
  try {
    const payload = JSON.parse(readFileSync(endpoint, "utf8"))
    const socket = connect({ host: payload.host, port: Number(payload.port) })
    socket.setTimeout(3000)
    socket.on("connect", () => socket.write(`token ${payload.token}\nstop\n`))
    socket.on("timeout", () => socket.destroy())
    socket.on("error", () => socket.destroy())
    return true
  } catch {
    return false
  }
}

/**
 * Main owns `keybinds.json`, exactly like `ReadAloudSync` owns its file. A
 * window reads the record and saves or clears one chord over this Ipc, so the
 * renderer never imports `node:fs` and a slow disk cannot block plugin setup.
 * Main re-reads before every write, so a chord saved for another action is
 * preserved instead of being clobbered by this window's copy.
 */
export function keybindService(ctx: Parameters<Plugin.MainSetup>[0]): () => void {
  const platform = () => hostPlatformName()
  function update(kind: "save" | "reset", action: VoiceActionId, value?: string) {
    const time = Date.now()
    const result = updateKeybindStore(base => kind === "reset"
      ? clearStoredBind(base, action, time)
      : setStoredBind(base, action, value, time))
    if (!result.ok) {
      ctx.log.write("warn", `tui-voice keybind ${kind} failed`, {action, status: result.status, error: result.error})
      return {...result, platform: platform()}
    }
    ctx.log.write("info", kind === "save" ? "tui-voice keybind saved" : "tui-voice keybind reset", {action})
    return {...result, platform: platform(), record: toWireKeybinds(result.record)}
  }
  const provider = ctx.provide(KeybindSync, {
    read: () => {
      const read = readKeybindStore()
      return {status: read.status, platform: platform(), record: toWireKeybinds(read.record)}
    },
    set: input => update("save", input.action as VoiceActionId, input.value),
    clear: input => update("reset", input.action as VoiceActionId),
  })
  return () => provider.dispose()
}

export const main: Plugin.MainSetup = (ctx) => {
  let dictation: DictationJob | undefined
  let capture: Capture | undefined
  let disposed = false
  const usedTurns = new Set<string>()
  let speech: (Job & { requestID: string; closed: Promise<void> }) | undefined
  let speechIntent: { window: number; requestID: string; sessionID: string } | undefined
  let clone: Job | undefined

  const provider = ctx.provide(Voice, {
    dictation: (input, caller) => {
      const turnID = asID(input.turnID)
      const rejected = (error: string) => ({ok: false, phase: "error", error})
      if (disposed || caller.signal.aborted || !turnID) return rejected("No active voice request.")
      if (input.action !== "start") {
        const job = dictation
        if ((input.action !== "stop" && input.action !== "abandon") ||
          !job || job.turnID !== turnID || job.window !== caller.window)
          return rejected("This voice turn is no longer active in this window.")
        if (input.action === "abandon") {
          endDictation(job, "idle", {}, "abandon")
          return {ok: true, phase: "idle"}
        }
        if (job.stage !== "stopping") {
          job.stage = "stopping"
          job.stopTimer = setTimeout(() => failDictation(job,
            "Transcription did not finish. Voice was reset; nothing was inserted."), DICTATION_STOP_BUDGET)
          requestCaptureStop(job)
        }
        return {ok: true, phase: "transcribing"}
      }
      const sessionID = asID(input.sessionID)
      if (turnID === sessionID || usedTurns.has(turnID)) return rejected("This voice turn ID has already been used or is invalid.")
      if (dictation) return rejected("A microphone turn is already active.")
      if (capture?.cleanup === "failed") return rejected(DICTATION_CLEANUP_ERROR)
      // Reserve before any asynchronous lookup, so stop and abandon can
      // target the turn immediately, including from a waiting footer.
      const job: DictationJob = {
        turnID, sessionID, window: caller.window, stage: "starting",
        registered: false, stopSent: false, conversation: input.conversation === true,
      }
      dictation = job
      usedTurns.add(turnID)
      job.startTimer = setTimeout(() => failDictation(job,
        "The voice helper did not start. Voice was reset."), DICTATION_START_BUDGET)
      void launchDictation(job, input)
      // Echo Live so the window can tell this main from one loaded before Live
      // existed (that one ignores `conversation` and starts plain dictation).
      return {ok: true, phase: "starting", ...(job.conversation ? {conversation: true} : {})}
    },
    speak: async (input, caller) => {
      // Guard before touching any shared state. A missing/empty requestID must
      // never reach an emit: the speech event schema rejects it with
      // `SchemaError(Missing key at ["requestID"])`.
      const requestID = asID(input?.requestID)
      const sessionID = asID(input?.sessionID) ?? ""
      if (!requestID) return { ok: false, error: "Read aloud failed: missing request id." }
      const phrases = input.phrases
      if (phrases !== undefined && !validSpeechBatch(phrases, input.text))
        return { ok: false, error: "Local speech could not read the Live sentence batch." }
      const intent = { window: caller.window, requestID, sessionID }
      const previous = speechIntent
      speechIntent = intent
      try {
        // Notify the previous window that its playback was superseded. This
        // used to run before the try and with unverified fields; a stale or
        // partial intent could throw straight out of the handler.
        // Same-window supersedes need it too: Live waits for each phrase's
        // terminal event, so a Read Last or preview that replaces it must end it.
        if (previous && previous.requestID !== intent.requestID && asID(previous.requestID)) {
          provider.emit("speech", {
            requestID: previous.requestID, sessionID: asID(previous.sessionID) ?? "", phase: "ready",
          }, previous.window)
        }
        // Do not start a new player until the old one has actually exited.
        await stopSpeech()
        if (speechIntent !== intent || caller.signal.aborted) return { ok: true }
        const helper = await helperPath(ctx.client as any, ctx.id)
        if (speechIntent !== intent || caller.signal.aborted) return { ok: true }
        const start = Math.max(0, Math.trunc(input.startChunk ?? 0))
        const child = spawn(
          python(),
          [helper, "say", phrases ? "--stdin-phrases" : "--stdin", "--voice", input.voice || "heart", "--start-chunk", String(start)],
          {
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
            env: { ...hostEnv(), PYTHONIOENCODING: "utf-8" },
          },
        )
        const job = {
          ...intent,
          kind: "say" as const,
          child,
          stdout: "",
          stderr: "",
          stopped: false,
          closed: new Promise<void>(resolve => child.once("close", () => resolve())),
        }
        speech = job
        attach(job)
        // Reply text travels on stdin: long replies exceed the Windows command
        // line limit and never pass through a shell.
        child.stdin?.on("error", () => {})
        child.stdin?.end(phrases ? JSON.stringify(phrases) : input.text)
        provider.emit("speech", { requestID, sessionID, phase: "starting" }, caller.window)
        return { ok: true }
      } catch (error) {
        if (speechIntent === intent) speechIntent = undefined
        const detail = String((error as Error)?.message ?? error)
        ctx.log.write("error", "tui-voice speak failed", { error: detail })
        return { ok: false, error: detail }
      }
    },
    stopSpeech: (input, caller) => {
      const requestID = asID(input?.requestID)
      if (!requestID) return { ok: true }
      if (speechIntent?.window === caller.window && speechIntent.requestID === requestID) {
        speechIntent = undefined
        void stopSpeech()
      }
      return { ok: true }
    },
    // `live: true` is the read-only capability the window checks before Live
    // starts anything (a main loaded before Live existed omits it).
    // `captureTurn` names the turn whose recorder still holds the microphone. It
    // clears only when the recorder is really gone (releaseCapture), not when a
    // stop or abandon is merely acknowledged.
    status: () => ({ listening: Boolean(dictation), speaking: Boolean(speech), live: true,
      liveSpeechProtocol: LIVE_SPEECH_PROTOCOL,
      ...(capture ? { captureTurn: capture.turnID } : {}) }),
    clones: async () => {
      const result = spawnSync(
        python(),
        [await helperPath(ctx.client as any, ctx.id), "clone", "list"],
        { encoding: "utf8", timeout: 20000, windowsHide: true, env: hostEnv() },
      )
      const line = String(result.stdout || "")
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .at(-1)
      try {
        const value = JSON.parse(line || "")
        if (value?.ok === true && Array.isArray(value.clones)) {
          return {
            models: value.models === true,
            clones: value.clones.map((item: any) => ({
              id: String(item.id),
              name: String(item.name || item.id),
              base: String(item.base || "heart"),
              seconds: Number(item.seconds) || 0,
            })),
          }
        }
      } catch {}
      return { models: false, clones: [] }
    },
    recordClone: async (input, caller) => {
      stopClone()
      const name = input.name.trim()
      if (!name) return { ok: false, error: "Give the voice a name first." }
      try {
        const args = [
          await helperPath(ctx.client as any, ctx.id),
          "clone",
          "record",
          `--name=${name.slice(0, 40)}`,
          `--seconds=${Math.max(5, Math.min(60, Math.round(input.seconds)))}`,
        ]
        if (input.mic) args.push(`--mic=${input.mic}`)
        const child = spawn(python(), args, {
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
          env: hostEnv(),
        })
        const job: Job = {
          kind: "clone",
          child,
          window: caller.window,
          sessionID: "",
          stdout: "",
          stderr: "",
          stopped: false,
        }
        clone = job
        attach(job)
        provider.emit("clone", { phase: "starting" }, caller.window)
        return { ok: true }
      } catch (error) {
        const detail = String((error as Error)?.message ?? error)
        ctx.log.write("error", "tui-voice clone record failed", { error: detail })
        return { ok: false, error: detail }
      }
    },
    importClone: async (input, caller) => {
      stopClone()
      const name = input.name.trim()
      if (!name) return { ok: false, error: "Give the voice a name first." }
      try {
        const child = spawn(
          python(),
          [
            await helperPath(ctx.client as any, ctx.id),
            "clone",
            "import",
            `--name=${name.slice(0, 40)}`,
            `--wav=${input.path}`,
          ],
          { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: hostEnv() },
        )
        const job: Job = {
          kind: "clone",
          child,
          window: caller.window,
          sessionID: "",
          stdout: "",
          stderr: "",
          stopped: false,
        }
        clone = job
        attach(job)
        provider.emit("clone", { phase: "starting" }, caller.window)
        return { ok: true }
      } catch (error) {
        const detail = String((error as Error)?.message ?? error)
        ctx.log.write("error", "tui-voice clone import failed", { error: detail })
        return { ok: false, error: detail }
      }
    },
    removeClone: async input => {
      const result = spawnSync(
        python(),
        [await helperPath(ctx.client as any, ctx.id), "clone", "remove", `--id=${input.id}`],
        { encoding: "utf8", timeout: 20000, windowsHide: true, env: hostEnv() },
      )
      if (result.status === 0) return { ok: true }
      const line = String(result.stdout || "")
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .at(-1)
      let detail = "Could not remove that cloned voice."
      try {
        const value = JSON.parse(line || "")
        if (value?.error) detail = String(value.error)
      } catch {}
      return { ok: false, error: detail }
    },
    stopClone: () => {
      stopClone()
      return { ok: true }
    },
    setupClones: async (_input, caller) => {
      stopClone()
      try {
        const child = spawn(
          python(),
          [await helperPath(ctx.client as any, ctx.id), "clone", "setup"],
          { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: hostEnv() },
        )
        const job: Job = {
          kind: "clone",
          child,
          window: caller.window,
          sessionID: "",
          stdout: "",
          stderr: "",
          stopped: false,
        }
        clone = job
        attach(job)
        provider.emit("clone", { phase: "setting-up" }, caller.window)
        return { ok: true }
      } catch (error) {
        const detail = String((error as Error)?.message ?? error)
        ctx.log.write("error", "tui-voice clone setup failed", { error: detail })
        return { ok: false, error: detail }
      }
    },
  })

  const build = typeof __VOICE_BUILD__ === "string" ? __VOICE_BUILD__ : "dev"
  ctx.log.write("info", `tui-voice Desktop main ready: build=${build} liveSpeechProtocol=${LIVE_SPEECH_PROTOCOL}`)

  const canCapture = (job: DictationJob) => !disposed && dictation === job

  function clearDictationStart(job: DictationJob) {
    clearTimeout(job.startTimer)
    job.startTimer = undefined
  }

  function emitDictation(job: DictationJob, phase: string, extra: {text?: string; detail?: string} = {}) {
    provider.emit("dictation", {
      turnID: job.turnID, ...(job.sessionID ? {sessionID: job.sessionID} : {}), phase, ...extra,
    }, job.window)
  }

  function clearCaptureReaper(owned: Capture) {
    clearTimeout(owned.reaper)
    owned.reaper = undefined
  }

  function cancelCaptureKiller(owned: Capture) {
    const killer = owned.killer
    owned.killer = undefined
    try { killer?.kill("SIGKILL") } catch {}
  }

  const originalIsRunning = (owned: Capture) => capture === owned &&
    owned.child.exitCode == null && owned.child.signalCode == null

  function captureCleanupFailed(owned: Capture) {
    if (capture !== owned || owned.cleanup === "failed") return
    clearCaptureReaper(owned)
    cancelCaptureKiller(owned)
    owned.cleanup = "failed"
    // Release waiters, not the microphone reservation. Only the child's own
    // close event can permit another capture after an unconfirmed teardown.
    owned.settle(false)
    if (!disposed) ctx.log.write("error", "tui-voice capture cleanup failed", {detail: DICTATION_CLEANUP_ERROR})
  }

  /**
   * POSIX: signal the helper's whole process group (it was spawned detached as
   * the group leader), so its ffmpeg ends with it even under SIGKILL, which the
   * helper cannot catch. Falls back to the child alone. Never used for the
   * graceful SIGUSR1 stop, which only the helper may receive.
   */
  function signalCapture(owned: Capture, signal: "SIGTERM" | "SIGKILL") {
    if (hostPlatformName() !== "win32" && owned.child.pid && hostKillGroup(owned.child.pid, signal)) return true
    return owned.child.kill(signal)
  }

  function forceCaptureExit(owned: Capture) {
    if (capture !== owned || owned.cleanup !== "terminating") return
    clearCaptureReaper(owned)
    cancelCaptureKiller(owned)
    owned.cleanup = "forcing"
    if (originalIsRunning(owned)) {
      try { signalCapture(owned, "SIGKILL") } catch {}
    }
    owned.reaper = setTimeout(() => captureCleanupFailed(owned), DICTATION_KILL_BUDGET)
  }

  function reapCapture(owned: Capture) {
    if (capture !== owned || owned.cleanup !== "open") return
    clearCaptureReaper(owned)
    owned.cleanup = "terminating"
    owned.reaper = setTimeout(() => forceCaptureExit(owned), DICTATION_KILL_BUDGET)
    if (!originalIsRunning(owned)) return
    if (hostPlatformName() !== "win32" || !owned.child.pid) {
      try { if (!signalCapture(owned, "SIGTERM")) forceCaptureExit(owned) } catch { forceCaptureExit(owned) }
      return
    }
    try {
      // Only one tree command, issued while Node still owns the running
      // child. Cancel it on exit; never retry a stored numeric PID.
      const killer = owned.killer = spawn("taskkill", ["/PID", String(owned.child.pid), "/T", "/F"], {
        stdio: "ignore", windowsHide: true,
      })
      const done = (ok: boolean) => {
        if (owned.killer !== killer) return
        if (!ok) forceCaptureExit(owned)
        else owned.killer = undefined // success still needs the original close
      }
      killer.on("error", () => done(false))
      killer.once("close", code => done(code === 0))
    } catch { forceCaptureExit(owned) }
  }

  function disposeCapture(owned: Capture) {
    clearCaptureReaper(owned)
    cancelCaptureKiller(owned)
    // At plugin shutdown there is no future timer. A tree command already
    // issued must not be reissued by PID; use the original ChildProcess.
    if (originalIsRunning(owned)) {
      let treeStopped = false
      if (hostPlatformName() === "win32" && owned.cleanup === "open" && owned.child.pid) {
        try {
          treeStopped = spawnSync("taskkill", ["/PID", String(owned.child.pid), "/T", "/F"], {
            stdio: "ignore", windowsHide: true, timeout: DICTATION_KILL_BUDGET,
          }).status === 0
        } catch {}
      }
      if (!treeStopped && originalIsRunning(owned)) {
        try { signalCapture(owned, "SIGKILL") } catch {}
      }
    }
    owned.settle(false)
  }

  function endDictation(job: DictationJob, phase: "ready" | "error" | "idle",
    extra: {text?: string; detail?: string} = {}, disposition: "drain" | "kill" | "abandon" | "silent" = "drain") {
    if (dictation !== job) return
    job.stage = disposition === "abandon" || disposition === "silent" ? "abandoned" : "terminal"
    dictation = undefined
    clearDictationStart(job)
    clearTimeout(job.stopTimer)
    job.stopTimer = undefined
    job.stopSocket?.destroy()
    job.stopSocket = undefined
    const owned = job.capture
    if (owned) {
      if (disposed) disposeCapture(owned)
      else if (disposition === "drain") owned.reaper = setTimeout(() => reapCapture(owned), DICTATION_EXIT_BUDGET)
      else reapCapture(owned)
    }
    if (!disposed && disposition !== "silent") emitDictation(job, phase, extra)
  }

  function failDictation(job: DictationJob, detail: string) {
    if (!canCapture(job)) return
    ctx.log.write("error", "tui-voice dictation failed", {detail})
    endDictation(job, "error", {detail}, "kill")
  }

  function requestCaptureStop(job: DictationJob) {
    const child = job.capture?.child
    if (!canCapture(job) || job.stage !== "stopping" || !job.registered || !child || job.stopSent) return
    job.stopSent = true
    try {
      if (hostPlatformName() !== "win32") {
        if (!child.kill("SIGUSR1")) throw new Error("the helper exited")
        clearDictationStart(job)
        return
      }
      // Windows cannot use SIGUSR1. Only the published local control
      // descriptor can request a graceful final from the Python child.
      if (!job.control) throw new Error("no local stop channel")
      const payload = JSON.parse(readFileSync(job.control, "utf8"))
      if (!["127.0.0.1", "::1", "localhost"].includes(payload?.host) ||
        !Number.isInteger(payload.port) || payload.port <= 0 || payload.port > 65535 ||
        typeof payload.token !== "string" || payload.token.length < 16 || /\s/.test(payload.token)) {
        throw new Error("invalid local stop channel")
      }
      const socket = job.stopSocket = connect({host: payload.host, port: payload.port})
      socket.setTimeout(3000)
      const disconnected = () => {
        if (job.stopSocket !== socket || !canCapture(job)) return
        failDictation(job, "Could not stop the voice helper gracefully.")
      }
      socket.on("connect", () => {
        if (job.stopSocket !== socket || !canCapture(job)) return
        socket.end(`token ${payload.token}\nstop\n`)
      })
      let acknowledgement = ""
      socket.on("data", chunk => {
        if (job.stopSocket !== socket || !canCapture(job)) return
        acknowledgement += String(chunk)
        if (acknowledgement === "stopped\n") {
          clearDictationStart(job)
          job.stopSocket = undefined
          socket.destroy()
        } else if (!"stopped\n".startsWith(acknowledgement)) disconnected()
      })
      socket.on("timeout", disconnected)
      socket.on("error", disconnected)
      socket.on("close", () => { if (job.stopSocket === socket) job.stopSocket = undefined })
    } catch {
      failDictation(job, "Could not stop the voice helper gracefully.")
    }
  }

  async function launchDictation(job: DictationJob, input: {
    threshold?: number; gain?: number; mic?: string; conversation?: boolean; silence?: number
  }) {
    try {
      if (capture && !await capture.released) {
        if (canCapture(job)) failDictation(job, DICTATION_CLEANUP_ERROR)
        return
      }
      if (!canCapture(job)) return
      const helper = await helperPath(ctx.client as any, ctx.id)
      if (!canCapture(job)) return
      const args = captureArgs(helper, {...input, conversation: job.conversation})
      // POSIX: the helper leads its own process group so a forced stop can end
      // the whole capture tree (helper and its ffmpeg) with one group signal.
      // Windows uses `taskkill /T` on the original child instead.
      const child = spawn(python(), args, {
        stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env: hostEnv(),
        ...(hostPlatformName() === "win32" ? {} : {detached: true}),
      })
      let settle!: Capture["settle"]
      const released = new Promise<boolean>(resolve => { settle = resolve })
      const owned: Capture = capture = job.capture = {child, window: job.window, released, settle, cleanup: "open", turnID: job.turnID}
      attachDictation(job, owned)
      ctx.log.write("info", job.conversation ? "tui-voice live started" : "tui-voice dictation started", {window: job.window})
    } catch (error) {
      failDictation(job, String((error as Error)?.message ?? error))
    }
  }

  function attachDictation(job: DictationJob, owned: Capture) {
    const {child} = owned
    let stdout = ""
    let stderr = ""
    const handle = (line: string) => {
      if (!canCapture(job)) return
      if (line.length > MAX_DICTATION_LINE) {
        failDictation(job, "Voice helper event exceeded its finite budget.")
        return
      }
      let value: any
      try { value = JSON.parse(line.trim()) } catch { return }
      if (value?.event === "capture") {
        if (Number.isSafeInteger(value.pid) && value.pid > 0) owned.recorderPid = value.pid
        return
      }
      if (job.conversation && LIVE_CAPTURE_EVENTS.has(value?.event)) {
        // Turns keep flowing while stopping: OFF drains the final turn, and the
        // renderer's controller returns it to the draft instead of sending it.
        const live = liveCaptureEvent(job.turnID, value)
        if (live) provider.emit("live", live, job.window)
        return
      }
      if (value?.ok === true) {
        endDictation(job, "ready", {text: String(value.text || "")})
      } else if (value?.ok === false) {
        endDictation(job, "error", {detail: String(value.error || "Local speech failed")})
      } else if (value?.event === "starting" && !job.registered) {
        job.registered = true
        if (typeof value.control === "string") job.control = value.control
        requestCaptureStop(job)
      } else if (value?.event === "listening") {
        if (job.stage === "starting") {
          clearDictationStart(job)
          job.stage = "listening"
          emitDictation(job, "listening", {detail: String(value.device || "")})
        }
      } else if (value?.event === "transcribing" && job.stage === "stopping") {
        clearDictationStart(job)
        emitDictation(job, "transcribing")
      } else if (job.stage !== "stopping") {
        if (value?.event === "model") {
          emitDictation(job, value.state === "ready" ? "ready-model" : "model", {detail: String(value.state || "")})
        } else if (value?.event === "partial" && typeof value.text === "string" && !job.conversation) {
          // Live never paints partial hypotheses into the draft; its words
          // arrive only as whole turns on the `live` event.
          emitDictation(job, "partial", {text: value.text})
        }
      }
    }
    child.stdout?.setEncoding("utf8")
    child.stdout?.on("data", chunk => {
      if (!canCapture(job)) return
      const lines = (stdout + String(chunk)).split(/\r?\n/)
      stdout = lines.pop() ?? ""
      for (const line of lines) handle(line)
      if (stdout.length > MAX_DICTATION_LINE) failDictation(job, "Voice helper event exceeded its finite budget.")
    })
    child.stderr?.setEncoding("utf8")
    child.stderr?.on("data", chunk => {
      if (canCapture(job)) stderr = (stderr + String(chunk)).slice(-MAX_LOG)
    })
    child.on("error", error => {
      failDictation(job, String(error?.message ?? error))
    })
    child.once("exit", () => cancelCaptureKiller(owned))
    child.once("close", (code, signal) => {
      if (canCapture(job)) {
        if (stdout.trim()) handle(stdout)
        if (canCapture(job)) {
          if (job.stage === "stopping") {
            endDictation(job, "error", {detail: "The voice helper stopped before returning a final transcript."})
          } else if (code === 0 && !signal && job.stage === "listening") {
            endDictation(job, "idle")
          } else {
            const detail = stderr.trim().split(/\r?\n/).at(-1) || `The voice helper exited before finishing (${signal ?? code}).`
            endDictation(job, "error", {detail})
          }
        }
      }
      clearCaptureReaper(owned)
      cancelCaptureKiller(owned)
      // The helper exiting is not the recorder exiting: release the microphone
      // only once the recorder (or, on POSIX, the helper's group) is gone.
      releaseWhenRecorderGone(owned)
    })
  }

  /** What may outlive the helper: its recorder (Windows) or its process group (POSIX). */
  function captureRemains(owned: Capture) {
    if (hostPlatformName() === "win32") return owned.recorderPid !== undefined && hostAlive(owned.recorderPid)
    return owned.child.pid !== undefined && hostAlive(owned.child.pid, true)
  }

  function releaseCapture(owned: Capture) {
    clearCaptureReaper(owned)
    if (capture === owned) capture = undefined
    owned.settle(true)
  }

  function releaseWhenRecorderGone(owned: Capture) {
    if (disposed || !captureRemains(owned)) {
      releaseCapture(owned)
      return
    }
    // POSIX: a recorder that ignored SIGTERM, or one a crashed helper left
    // behind, is still in the helper's group: end the group.
    if (hostPlatformName() !== "win32" && owned.child.pid) hostKillGroup(owned.child.pid, "SIGKILL")
    // Windows: the helper's job object ends its recorder when the helper exits
    // (even on a crash); main only waits for that, and never kills a pid it
    // cannot prove is still the recorder.
    const started = Date.now()
    const poll = () => {
      owned.reaper = undefined
      if (disposed || !captureRemains(owned)) {
        releaseCapture(owned)
        return
      }
      if (owned.cleanup !== "failed" && Date.now() - started >= RECORDER_EXIT_BUDGET) {
        // Keep the reservation: a new capture is refused with the cleanup error
        // until the recorder is really gone (still checked once a second).
        owned.cleanup = "failed"
        owned.settle(false)
        ctx.log.write("error", "tui-voice recorder outlived its helper", {pid: owned.recorderPid ?? owned.child.pid})
      }
      owned.reaper = setTimeout(poll, owned.cleanup === "failed" ? 1000 : 100)
    }
    owned.reaper = setTimeout(poll, 100)
  }

  function attach(job: Job) {
    const emit = (phase: string, extra: { text?: string; detail?: string; chunk?: number; seconds?: number } = {}) => {
      if (job.kind === "clone") {
        provider.emit("clone", { phase, ...extra }, job.window)
      } else if (speech === job && !job.stopped) {
        // Child events (playing/ready/error) go through the same schema. Drop a
        // payload whose ids are not strings instead of throwing in the emitter.
        const requestID = asID(speech.requestID)
        if (!requestID) {
          ctx.log.write("error", "tui-voice speech event dropped: missing request id", { phase })
          return
        }
        provider.emit("speech", {
          requestID,
          sessionID: asID(job.sessionID) ?? "",
          phase,
          ...extra,
        }, job.window)
      }
    }

    const handle = (line: string) => {
      const text = line.trim()
      if (!text) return
      let value: any
      try {
        value = JSON.parse(text)
      } catch {
        return
      }
      if (typeof value?.control === "string") job.control = value.control
      if (value?.event === "clone") {
        provider.emit(
          "clone",
          {
            phase: String(value.phase || ""),
            detail: value.detail ? String(value.detail) : undefined,
            seconds: typeof value.seconds === "number" ? value.seconds : undefined,
            id: value.id ? String(value.id) : undefined,
            name: value.name ? String(value.name) : undefined,
            error: value.error ? String(value.error) : undefined,
          },
          job.window,
        )
        return
      }
      if (value?.event === "starting") return
      if (value?.event === "listening") {
        emit("listening", { detail: String(value.device || "") })
        return
      }
      if (value?.event === "model") {
        emit(value.state === "ready" ? "ready-model" : "model", {
          detail: String(value.state || ""),
        })
        return
      }
      if (value?.event === "transcribing") {
        emit("transcribing")
        return
      }
      if (value?.event === "partial" && typeof value.text === "string") {
        emit("partial", { text: value.text })
        return
      }
      if (value?.event === "speaking") return
      if (value?.event === "playing" || value?.event === "played") {
        if (job.kind !== "say" || !Number.isSafeInteger(value.chunk) || value.chunk < 0) return
        const seconds = value.event === "playing" ? playbackSeconds(value.seconds) : undefined
        const progress = { chunk: value.chunk, ...(seconds === undefined ? {} : { seconds }) }
        emit(value.event, progress)
        ctx.log.write("info", `tui-voice ${value.event}`, { kind: job.kind, ...progress })
        return
      }
      if (value?.ok === true && job.kind === "say") {
        emit("ready", { detail: value.stopped ? "stopped" : "done" })
        return
      }
      if (value?.ok === true && job.kind === "clone" && value.clone) {
        provider.emit(
          "clone",
          {
            phase: "ready",
            id: String(value.clone.id || ""),
            name: String(value.clone.name || ""),
            seconds: Number(value.clone.seconds) || 0,
          },
          job.window,
        )
        return
      }
      if (value?.ok === true && job.kind === "clone") {
        provider.emit("clone", { phase: "setup-ready" }, job.window)
        return
      }
      if (value?.ok === false) {
        emit("error", { detail: String(value.error || "Local speech failed") })
      }
    }

    job.child.stdout?.setEncoding("utf8")
    job.child.stdout?.on("data", chunk => {
      job.stdout = (job.stdout + String(chunk)).slice(-MAX_LOG * 4)
      const lines = job.stdout.split(/\r?\n/)
      job.stdout = lines.pop() ?? ""
      for (const line of lines) handle(line)
    })
    job.child.stderr?.setEncoding("utf8")
    job.child.stderr?.on("data", chunk => {
      job.stderr = (job.stderr + String(chunk)).slice(-MAX_LOG)
    })
    job.child.on("error", error => {
      emit("error", { detail: String(error?.message ?? error) })
      finish(job)
    })
    job.child.on("close", code => {
      if (job.stdout.trim()) handle(job.stdout)
      if (code !== 0 && !job.stopped) {
        const detail = job.stderr.trim().split(/\r?\n/).at(-1) || `Local speech exited ${code}`
        emit("error", { detail })
      }
      finish(job)
    })
  }

  function finish(job: Job) {
    if (speech === job) {
      if (speechIntent?.requestID === speech.requestID) speechIntent = undefined
      speech = undefined
    }
    if (clone === job) clone = undefined
  }

  function stopClone() {
    const job = clone
    if (!job) return
    job.stopped = true
    killTree(job.child)
  }

  function stopSpeech() {
    const job = speech
    if (!job) return
    if (job.stopped) return job.closed
    job.stopped = true
    const sent = sendStop(job.control)
    ctx.log.write("info", "tui-voice stop", { kind: job.kind, sent, hasControl: Boolean(job.control) })
    if (sent) {
      const timer = setTimeout(() => {
        if (job.child.exitCode === null && job.child.signalCode === null) killTree(job.child)
      }, 1000)
      job.child.once("close", () => clearTimeout(timer))
      return job.closed
    }
    killTree(job.child)
    return job.closed
  }

  // Window close and plugin teardown cannot wait for the graceful stop timer:
  // the app process may exit first, leaving the player's grandchildren talking.
  // Send the authenticated stop and then kill the whole tree synchronously.
  function stopSpeechNow() {
    const job = speech
    if (!job) return
    job.stopped = true
    const pid = controlPid(job.control)
    const sent = sendStop(job.control)
    ctx.log.write("info", "tui-voice stop", {
      kind: job.kind,
      sent,
      hasControl: Boolean(job.control),
      forced: true,
    })
    killTreeSync(job.child)
    purgeSpeechWavs(pid)
  }

  ctx.windows.on("close", window => {
    if (speechIntent?.window === window.id) {
      speechIntent = undefined
      stopSpeechNow()
    }
    const job = dictation?.window === window.id ? dictation : undefined
    if (job) endDictation(job, "idle", {}, "silent")
    if (capture?.window === window.id && capture !== job?.capture) reapCapture(capture)
    if (clone?.window === window.id) stopClone()
  })

  ctx.onCleanup(() => {
    disposed = true
    const job = dictation
    if (job) endDictation(job, "idle", {}, "silent")
    if (capture && capture !== job?.capture) disposeCapture(capture)
    usedTurns.clear()
    speechIntent = undefined
    stopSpeechNow()
    stopClone()
    provider.dispose()
  })
}
