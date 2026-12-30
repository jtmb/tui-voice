// The two buttons Voice draws in the message box, as the tests see and press them.
export function boxButton(host, name) {
  const key = `voice-${name}`
  const find = node => node?.props?.key === key ? node : (node?.children || []).map(find).find(Boolean)
  const found = find(host.find("AddSlot", "message-box").spec.render())
  // Desktop draws nothing at all for a colour it does not know.
  const color = found?.props.color
  if (color && !/^(#[0-9A-F]{6}|status-danger)$/i.test(color)) throw Error(`${key}: unknown colour ${color}`)
  return found
}
export const boxLabel = (host, key) => boxButton(host, key)?.props.label
export function pressBox(host, key) {
  const button = boxButton(host, key)
  if (button && !button.props.disabled) button.props.onPress?.()
}
/** The phase the two buttons show together. */
export function boxPhase(host) {
  const mic = boxLabel(host, "mic"), live = boxLabel(host, "live")
  if (mic === "Starting the microphone") return "opening"
  if (mic === "Finish dictation") return "recording"
  if (mic === "Writing your words") return "writing"
  if (live === "Cancel Live") return "starting"
  if (live === "Ending Live") return "stopping"
  if (live === "End Live") return mic === "Unmute microphone" ? "live muted" : "live"
  return ""
}
