// One process-wide Voice desktop channel shared by every location's plugin
// instance, so microphone ownership and reader claims never split per project.
import { openBrowserPipe } from "./browser_pipe.ts"
import { desktopChannel } from "./desktop_channel.ts"
import { openHelperPipe } from "./helper_pipe.ts"
import { nativeDraft } from "./native_draft.ts"
import { playbackBoundary } from "./playback_boundary.ts"
import type { VoiceRuntimeConfig } from "./plugin_runtime.ts"
import { voicePreview } from "./voice_preview.ts"
import { voiceWorkers } from "./voice_workers.ts"

export type DesktopRuntime = {
  readonly channel: ReturnType<typeof desktopChannel>
  readonly drafts: ReturnType<typeof nativeDraft>
  readonly preview: ReturnType<typeof voicePreview>
  close(): Promise<void>
}

export function createDesktopRuntime(config: VoiceRuntimeConfig): DesktopRuntime {
  const { origin, python, helper, release } = config
  const paths = { bridge: release.bridge, python, helper }
  const drafts = nativeDraft(origin, (run, turn, emit, fail, mode, source) => source === "helper"
    ? openHelperPipe({ python, helper }, mode, emit, fail)
    : openBrowserPipe({ ...paths, run, turn }, mode, emit, fail))
  const preview = voicePreview({ python, helper }, true)
  const workers = voiceWorkers({ python, helper })
  const channel = desktopChannel(origin, drafts, preview, undefined,
    playbackBoundary(release.playback), workers)
  let closed = false
  return {
    channel, drafts, preview,
    async close() {
      if (closed) return
      closed = true
      try { await channel.close() } catch {}
      try { await preview.revoke() } catch {}
      try { await drafts.dispose() } catch {}
    },
  }
}

type Slot = {
  runtime?: DesktopRuntime
  creating?: Promise<DesktopRuntime | undefined>
  failedAt?: number
  generation: number
  /** Plugin instances (one per loaded location) that hold the shared runtime. */
  holders?: number
}

const SLOT_KEY = Symbol.for("veyra.tui-voice.desktop-runtime")
const RETRY_MS = 5000

function slot(): Slot {
  const holder = globalThis as Record<symbol, unknown>
  const existing = holder[SLOT_KEY] as Slot | undefined
  if (existing) return existing
  const created: Slot = { generation: 0 }
  holder[SLOT_KEY] = created
  return created
}

/** Resolve the shared channel once; a failed setup is retried after a pause. */
export async function acquireDesktopRuntime(create: () => DesktopRuntime): Promise<DesktopRuntime | undefined> {
  const state = slot()
  if (state.runtime) return state.runtime
  if (state.creating) return state.creating
  if (state.failedAt && Date.now() - state.failedAt < RETRY_MS) return undefined
  const generation = state.generation
  const creating = Promise.resolve().then(create).then(runtime => {
    if (generation !== state.generation) {
      void runtime.close()
      return undefined
    }
    state.runtime = runtime
    state.failedAt = undefined
    return runtime
  }, () => {
    if (generation === state.generation) state.failedAt = Date.now()
    return undefined
  }).finally(() => {
    if (state.creating === creating) state.creating = undefined
  })
  state.creating = creating
  return creating
}

/**
 * One hold per plugin instance. OpenCode loads the plugin once per location and closes a location on its own (an idle
 * project, a watched file change rebuilding them one by one), so the shared runtime, and the dictation it is
 * recording, is closed only when the last instance lets go (card my51zxdy-1s-cfc9ru). The auth broker beside it
 * already counts its holders the same way.
 */
export function holdDesktopRuntime(): () => Promise<void> {
  const state = slot()
  state.holders = (state.holders ?? 0) + 1
  let dropped = false
  return async () => {
    if (dropped) return
    dropped = true
    state.holders = Math.max(0, (state.holders ?? 1) - 1)
    if (state.holders === 0) await releaseDesktopRuntime()
  }
}

/** Stop capture, playback and helper children owned by this channel, whoever still holds it. */
export async function releaseDesktopRuntime(): Promise<void> {
  const state = slot()
  state.generation++
  const pending = state.creating
  const runtime = state.runtime
  state.runtime = undefined
  state.creating = undefined
  state.failedAt = undefined
  if (pending) await pending.catch(() => undefined)
  if (runtime) await runtime.close()
  const late = state.runtime
  state.runtime = undefined
  if (late && late !== runtime) await late.close()
}
