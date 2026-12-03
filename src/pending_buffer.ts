// Holds one final transcript for the chat that produced it until that chat's
// composer is available again (rules.md:54-55). This is pure logic so routing,
// clearing and duplicate checks can be tested without a running Desktop host.

import { cleanTranscript, joinDictation, normalizeTranscript } from "./live_dictation.ts"

export type PendingDraft<Preview = never> = {sessionID: string; text: string} &
  ({preview?: undefined} | {preview: Preview})

export class PendingBuffer<Preview = never> {
  private pending: PendingDraft<Preview> | undefined

  /** Remember a cleaned final for its originating chat. Later finals replace it. */
  set(sessionID: string, text: string) {
    const clean = cleanTranscript(text)
    if (!clean || !sessionID) return
    this.pending = { sessionID, text: clean }
  }

  /** A correction carries its original ownership and unfiltered final, including a marker-only final. */
  setPreview(sessionID: string, text: string, preview: Preview) {
    if (!sessionID || !normalizeTranscript(text)) return
    this.pending = {sessionID, text, preview}
  }

  get(): PendingDraft<Preview> | undefined {
    return this.pending
  }

  clear() {
    this.pending = undefined
  }

  /**
   * Take the draft only if this chat still owns it. A late event from an older
   * chat clears the buffer instead of landing in the newly routed chat.
   */
  take(sessionID: string): string | undefined {
    return this.takeEntry(sessionID)?.text
  }

  takeEntry(sessionID: string): PendingDraft<Preview> | undefined {
    const pending = this.pending
    this.pending = undefined
    return pending?.sessionID === sessionID ? pending : undefined
  }
}

function wordList(text: string) {
  return text.split(/\s+/).filter(Boolean)
}

function sameWord(a: string, b: string) {
  const bare = (word: string) =>
    word.replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "").toLowerCase()
  return bare(a) === bare(b)
}

/** Longest suffix of `current` that is also a prefix of `incoming`, in words. */
function overlapWords(current: string, incoming: string) {
  const a = wordList(current)
  const b = wordList(incoming)
  for (let n = Math.min(a.length, b.length); n > 0; n--) {
    let match = true
    for (let i = 0; i < n; i++) {
      if (!sameWord(a[a.length - n + i], b[i])) {
        match = false
        break
      }
    }
    if (match) return n
  }
  return 0
}

/** Append a buffered final to the current draft without duplicating or sending.
 * Callers must route by session first: this function has no session context and
 * cannot tell whether the text belongs to the draft it is given. */
export function mergePending(current: string, text: string): string {
  const clean = cleanTranscript(text)
  if (!clean) return current
  const incoming = wordList(clean)
  // The draft may already end with a prefix of the final (for example text the
  // owner typed before the message box hid). Add only the unseen suffix.
  const overlap = overlapWords(current, clean)
  if (overlap >= incoming.length) return current
  const rest = incoming.slice(overlap).join(" ")
  if (!rest) return current
  return joinDictation(current, rest)
}
