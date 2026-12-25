import { openBrowserPipe, type CaptureLaunch } from "./browser_pipe.ts"
import { nativeDraft } from "./native_draft.ts"
import { voiceMount, voicePath } from "./voice_mount.ts"
import { voicePairing } from "./voice_pairing.ts"
import { voicePreview } from "./voice_preview.ts"
import { desktopChannel } from "./desktop_channel.ts"
import { voiceWorkers } from "./voice_workers.ts"
import { playbackBoundary } from "./playback_boundary.ts"

// Install once per native server lifetime. The host retains its existing
// pairing and request-site checks and owns the external HTTPS origin.
export function registerVoice(
  origin: string,
  assets: Parameters<typeof voiceMount>[1],
  executables: Pick<CaptureLaunch, "bridge" | "helper" | "python"> & { playback?: Uint8Array },
  next: (request: Request) => Promise<Response>,
  // Bound by the native handler to RemoteAccess.make on every request.
  // Loopback is not proof of locality: the tunnel also uses loopback.
  remoteAccess: () => Promise<string | undefined>,
  live?: Parameters<typeof desktopChannel>[3],
) {
  const { playback, ...paths } = executables
  const drafts = nativeDraft(origin, (run, turn, emit, fail, mode) =>
    openBrowserPipe({ ...paths, run, turn }, mode, emit, fail))
  const host = bindVoiceHost(origin, voiceMount(origin, assets, drafts, voicePreview(paths)), next, remoteAccess)
  const desktop = desktopChannel(origin, drafts, voicePreview(paths, true), live,
    playback && playbackBoundary(playback), voiceWorkers(paths))
  return { ...host, desktop: desktop.handle, suspend: desktop.suspend, async dispose() {
    await desktop.close()
    await host.dispose()
  } }
}

export function bindVoiceHost(
  origin: string,
  mount: ReturnType<typeof voiceMount>,
  next: (request: Request) => Promise<Response>,
  remoteAccess: () => Promise<string | undefined>,
) {
  const pairing = voicePairing(origin, mount)
  const route = pairing.wrap(next)
  const prefix = new URL(voicePath, origin).href
  async function invalidate() {
    await Promise.allSettled(pairing.active().map(id => pairing.revoke(id)))
  }
  return {
    async handle(request: Request) {
      if (!request.url.startsWith(prefix)) return next(request)
      try {
        if (await remoteAccess() === undefined) return route(request)
      } catch {
        // Unreadable policy is not permission to keep recording.
      }
      await invalidate()
      return new Response(null, { status: 403, headers: { "Cache-Control": "no-store" } })
    },
    invalidate,
    // Called inside server.connect after consume, before sending JSON.
    // Voice unavailability must not break ordinary OpenCode pairing.
    onPaired(request: Request, headers: Headers) {
      try {
        pairing.paired(request, headers)
        return true
      } catch { return false }
    },
    active: pairing.active,
    revoke: pairing.revoke,
    dispose: pairing.dispose,
  }
}
