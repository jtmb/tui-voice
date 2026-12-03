/**
 * Live destination copy: speech stays local, the conversation model may not.
 *
 * The endpoint classification itself lives in `opencode_live.ts`; these pure
 * helpers turn it into the Live settings row and the warning shown when Live
 * starts. Keeping the copy here lets the TUI and its tests agree without a
 * renderer.
 */

export type LiveDestination = {
  cloud: boolean
  baseURL?: string
  providerID?: string
  modelID?: string
}

/** Shown once Live has started; null means no warning is warranted. */
export const LIVE_CLOUD_WARNING =
  "Cloud conversation model: finalized speech turns and replies are sent to this provider. Microphone audio, Whisper recognition and Kokoro speech stay on this machine."

function modelName(destination: LiveDestination): string {
  if (!destination.providerID) return "the selected model"
  return destination.modelID ? `${destination.providerID}/${destination.modelID}` : destination.providerID
}

/** The Live settings row value. `null` means Live has not checked a model yet. */
export function liveDestinationLabel(destination: LiveDestination | null): string {
  if (!destination) return "Not checked"
  if (!destination.cloud) return "This machine"
  return destination.providerID ? `Cloud · ${modelName(destination)}` : "Cloud"
}

/** The Live settings row explanation; never claims a remote model is local. */
export function liveDestinationDetail(destination: LiveDestination | null): string {
  if (!destination) return "Start Live once to check whether the selected model runs here or remotely."
  if (!destination.cloud) {
    return "Local endpoint: microphone audio, recognition and replies stay on this machine."
  }
  return `${modelName(destination)} is remote. Finalized speech turns and replies leave this machine; audio and speech processing stay local.`
}

/** The one-time warning shown when Live starts; null for a local endpoint. */
export function liveCloudWarning(destination: LiveDestination | null): string | null {
  if (!destination?.cloud) return null
  return `Live uses ${modelName(destination)} remotely. ${LIVE_CLOUD_WARNING}`
}
