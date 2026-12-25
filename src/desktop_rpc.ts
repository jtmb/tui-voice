// The Desktop 2.6 window half calls this RPC instead of the native source
// build's /api/voice-desktop route. One method carries the same JSON body and
// returns {status, body}; the response envelope keeps the channel's statuses.
// The stock server exposes plugin RPC to any API-authenticated caller (for
// example a paired session), so the window also fetches a per-process token
// from the loopback broker in desktop_auth.ts and sends it with every request.
import { createDesktopAuth, type DesktopAuth } from "./desktop_auth.ts"
import { acquireDesktopRuntime, createDesktopRuntime } from "./desktop_runtime.ts"
import { nativeLiveContext } from "./native_live_ctx.ts"
import { resolveVoiceRuntime, runtimeFeatures, type VoiceRuntimeConfig } from "./plugin_runtime.ts"
import { loadVoiceRelease } from "./voice_release.ts"

export const DESKTOP_RPC_ID = "tui-voice.desktop"

export const DESKTOP_RPC = {
  id: DESKTOP_RPC_ID,
  methods: {
    request: {
      input: {
        type: "object",
        properties: {
          body: { type: "string", minLength: 2, maxLength: 16384 },
          token: { type: "string", maxLength: 128 },
        },
        required: ["body"],
        additionalProperties: false,
      },
      output: { type: "string" },
      errors: { unavailable: { type: "object", properties: {}, additionalProperties: false } },
    },
    status: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: { type: "string" },
      errors: { unavailable: { type: "object", properties: {}, additionalProperties: false } },
    },
  },
  events: {},
} as const

type Runtime = {
  channel: {
    handle(body: AsyncIterable<Uint8Array>, bindLive?: unknown): Promise<Response>
  }
}

type HandlerDeps = {
  readonly ctx?: any
  readonly resolve?: () => VoiceRuntimeConfig
  readonly create?: (config: VoiceRuntimeConfig) => Runtime
  readonly auth?: DesktopAuth
}

const envelope = (status: number, body: unknown) => JSON.stringify({ status, body })

export function desktopRpcHandlers(deps: HandlerDeps = {}) {
  const resolve = deps.resolve ?? (() => resolveVoiceRuntime())
  const create = deps.create ?? ((config: VoiceRuntimeConfig) => createDesktopRuntime(config))
  const auth = deps.auth ?? createDesktopAuth()
  // Do not offer Live when the context cannot bind it. nativeLiveContext
  // checks the full set (including event.subscribe) and returns undefined.
  const bindLive = deps.ctx ? nativeLiveContext(deps.ctx) : undefined
  return {
    async request(input: { body?: unknown; token?: unknown }) {
      if (!auth.verify(input?.token)) return envelope(403, { error: "desktop-auth" })
      if (typeof input?.body !== "string") return envelope(400, { error: "bad-request" })
      const bytes = Buffer.from(input.body, "utf8")
      if (!bytes.length || bytes.length > 16384) return envelope(bytes.length > 16384 ? 413 : 400, {})
      let response: Response
      try {
        const runtime = await acquireDesktopRuntime(() => create(resolve()) as any)
        if (!runtime) return envelope(503, { ok: false, error: "unavailable" })
        response = await (runtime as Runtime).channel.handle((async function* () { yield bytes })(), bindLive)
      } catch {
        return envelope(503, { ok: false, error: "unavailable" })
      }
      const text = await response.text()
      let body: unknown = {}
      if (text) {
        try { body = JSON.parse(text) } catch { return envelope(503, { ok: false, error: "unavailable" }) }
      }
      return envelope(response.status, body)
    },
    async status() {
      const features = runtimeFeatures(deps.ctx)
      let releaseReady = false, pythonReady = false, helperReady = false, error: string | undefined
      try {
        const config = resolve()
        releaseReady = true
        pythonReady = !!config.python
        helperReady = !!config.helper
      } catch (cause) {
        try { loadVoiceRelease() ; releaseReady = true } catch {}
        error = cause instanceof Error ? cause.message : "Voice unavailable"
      }
      if (error && releaseReady && pythonReady && helperReady) error = undefined
      let desktopPort: number | undefined
      try {
        desktopPort = await auth.ensure()
      } catch {
        error ??= "Desktop auth broker unavailable"
      }
      const ready = releaseReady && pythonReady && helperReady && desktopPort !== undefined
      const live = !!bindLive
      return JSON.stringify({
        ready, releaseReady, pythonReady, helperReady, live, features,
        // The local helper records. A 2.6 window page has no microphone.
        capture: "helper",
        ...(desktopPort !== undefined ? { desktopPort } : {}),
        ...(error ? { error } : {}),
      })
    },
  }
}
