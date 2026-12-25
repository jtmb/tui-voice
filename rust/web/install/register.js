import { bindDraft } from "./draft.mjs"
import { draftChannel } from "./channel.mjs"
import { bindPreview } from "./playback.mjs"

window.addEventListener("TrunkApplicationStarted", () => {
  const native = window.openCodeVoice
  if (!window.wasmBindings?.VoiceEncoder) return
  const connect = typeof native?.connectDraft === "function" ? signal => native.connectDraft(signal)
    : base.protocol === "https:" && base.pathname !== "/" &&
      document.querySelector('meta[name="voice-channel"][content="native-v1"]') ?
      draftChannel(base) : null
  if (connect) window.voiceDraftAction = bindDraft(window.wasmBindings, connect)
  if (base.protocol === "https:" && base.pathname === "/api/voice/" &&
      document.querySelector('meta[name="voice-channel"][content="native-v1"]')) {
    window.voicePreviewAction = bindPreview(base, phase => window.wasmBindings.draftState(phase, ""))
    window.wasmBindings.previewAvailable()
  }
}, { once: true })

const base = new URL("../", import.meta.url)
if (isSecureContext && base.pathname !== "/" && "serviceWorker" in navigator) {
  navigator.serviceWorker.register(new URL("voice-worker.js", base), {
    scope: base.href, updateViaCache: "none",
  }).catch(() => {
    const notice = document.createElement("p")
    notice.setAttribute("role", "status")
    notice.textContent = "Voice can’t open offline in this browser."
    document.body.append(notice)
  })
}
