import { createSignal, type JSX } from "solid-js"
import type { UI } from "@opencode/plugin/tui/context"
import type { LiveViewStatus } from "./live_controller.ts"

type CaptionInput = {readonly sessionID: string}
type CaptionSlot = {append: "session.composer.top"; render(input: CaptionInput): JSX.Element}
type CaptionHost = {
  router: Pick<UI["router"], "current">
  slot?(claim: CaptionSlot): () => void
}
export type LiveCaption = {sessionID: string; text: string; status: LiveViewStatus}

const MAX_CAPTION_TEXT = 512
const graphemes = new Intl.Segmenter(undefined, {granularity: "grapheme"})

export function registerLiveCaption(
  ui: CaptionHost,
  render: (read: () => LiveCaption | null, unmount: () => void) => JSX.Element,
) {
  const [caption, setCaption] = createSignal<LiveCaption | null>(null)
  const mounted = new Set<() => string | undefined>()
  const clear = () => setCaption(null)
  const inSession = (sessionID: string) => {
    const route = ui.router.current()
    return route?.type === "session" && route.sessionID === sessionID
  }
  let unregister: (() => void) | undefined
  try {
    unregister = ui.slot?.({
      append: "session.composer.top",
      render: input => {
        const session = () => input?.sessionID
        mounted.add(session)
        return render(() => {
          const view = caption()
          return view && view.sessionID === session() && inSession(view.sessionID) ? view : null
        }, () => { mounted.delete(session) })
      },
    })
  } catch {
    // An older host may reject this slot. Live still works without captions.
  }

  return {
    available: (sessionID: string) =>
      Boolean(unregister && inSession(sessionID) && [...mounted].some(read => read() === sessionID)),
    view(sessionID: string, text: string, status: LiveViewStatus) {
      if (!unregister || !inSession(sessionID)) return
      if (!text) return clear()
      // The controller is the source of truth: keep sending words visible
      // until the server accepts them, then show only still-held words.
      const bounded = text.trim().slice(-MAX_CAPTION_TEXT).replace(/^[\uDC00-\uDFFF]/, "")
      const clean = bounded.replace(/\s+/g, " ").replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "").trim()
      setCaption(clean ? {sessionID, text: clean, status} : null)
    },
    clear,
    dispose() {
      clear()
      unregister?.()
      unregister = undefined
      mounted.clear()
    },
  }
}

function cellWidth(text: string) {
  const bun = (globalThis as {Bun?: {stringWidth?: (value: string) => number}}).Bun
  // Bun is the TUI runtime. A conservative estimate also works without it.
  return bun?.stringWidth?.(text) ?? Array.from(text).reduce((width, char) => width + (/^[\x20-\x7e]$/.test(char) ? 1 : 2), 0)
}

export function fitLiveCaption(caption: LiveCaption, width: number): string {
  if (width < 1) return ""
  const label = caption.status === "queued" ? "Live · queued: " :
    caption.status === "sending" ? "Live · sending: " : "Live · hearing you: "
  const prefix = cellWidth(label) + 8 <= width ? label : ""
  const space = width - cellWidth(prefix)
  if (cellWidth(caption.text) <= space) return prefix + caption.text

  const marker = space >= 4 ? "…" : ""
  const clusters = Array.from(graphemes.segment(caption.text))
  let remaining = space - cellWidth(marker)
  let start = caption.text.length
  for (let i = clusters.length - 1; i >= 0; i--) {
    remaining -= cellWidth(clusters[i].segment)
    if (remaining < 0) break
    start = clusters[i].index
  }
  let tail = caption.text.slice(start)
  if (start > 0 && caption.text[start - 1] !== " " && !tail.startsWith(" ")) {
    const wordBoundary = tail.indexOf(" ")
    if (wordBoundary !== -1) tail = tail.slice(wordBoundary + 1)
  }
  return prefix + marker + tail.trimStart()
}
