// Server half of Voice for OpenCode Desktop 2.6. The window is the Psychoscript
// GUI in gui/; this half registers the desktop RPC and owns the local speech
// helper children, mirroring the earlier native source installation.
import { Plugin } from "@opencode/plugin"
import { acquireDesktopAuth, releaseDesktopAuth } from "./desktop_auth.ts"
import { DESKTOP_RPC, desktopRpcHandlers } from "./desktop_rpc.ts"
import { holdDesktopRuntime } from "./desktop_runtime.ts"

type RpcContext = {
  readonly rpc?: { register?: (definition: unknown, handlers: Record<string, unknown>) => Promise<{ dispose(): Promise<void> }> }
}

export default Plugin.define({
  id: "tui-voice",
  async setup(ctx: any) {
    const auth = acquireDesktopAuth()
    // Closing this location must not stop a dictation another location's window started.
    const dropRuntime = holdDesktopRuntime()
    const handlers = desktopRpcHandlers({ ctx, auth })
    let registration: { dispose(): Promise<void> } | undefined
    try {
      const rpc = (ctx as RpcContext).rpc
      if (!rpc || typeof rpc.register !== "function") throw Error("Plugin RPC is unavailable")
      registration = await rpc.register(DESKTOP_RPC, {
        request: handlers.request,
        status: handlers.status,
      })
    } catch (error) {
      console.warn("[tui-voice] Desktop server channel unavailable", error instanceof Error ? error.message : error)
    }
    return async () => {
      try { await registration?.dispose() } catch {}
      await dropRuntime()
      await releaseDesktopAuth()
    }
  },
})
