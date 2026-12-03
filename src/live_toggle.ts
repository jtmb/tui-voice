/**
 * One decision for Ctrl+Alt+L and the Live settings row.
 *
 * Every sign of a Live run which is starting, busy (listening, transcribing,
 * thinking or speaking), or still marked On means the press is an OFF. Only a
 * fully idle, Off state starts a new run. Keeping this pure makes the keybind
 * path testable without the host keymap or the microphone.
 */
export type LiveToggleState = {
  preparing: boolean
  busy: boolean
  enabled: boolean
}

export function liveToggleAction(state: LiveToggleState): "start" | "stop" {
  return state.preparing || state.busy || state.enabled ? "stop" : "start"
}
