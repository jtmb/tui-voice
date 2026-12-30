// The host owns submission, including attachments, queue and stop states.
// This selector has no submission callback or access to the draft editor.
function composerControls(text, live, recording, nativeAction = false) {
  return {
    mic: live ? "mute" : recording ? "finish" : "dictate",
    right: recording || nativeAction || text.trim() ? "native" : live ? "end-live" : "live",
  }
}
// A window-local clock, never a usage allowance. Count only intervals
// acknowledged by the microphone document, not permission or mute time.
function microphoneClock(now = Date.now) {
  let elapsed = 0, started
  return {
    running(value) {
      if (value && started === undefined) started = now()
      if (!value && started !== undefined) {
        elapsed += Math.max(0, now() - started)
        started = undefined
      }
    },
    text() {
      const ms = elapsed + (started === undefined ? 0 : Math.max(0, now() - started))
      const seconds = Math.floor(ms / 1000)
      return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0")
    },
  }
}
const wordsOf = text => text.split(/\s+/).filter(Boolean)
const bare = word => word.replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "").toLowerCase()
function count(counts, text) {
  const next = new Map(counts)
  wordsOf(text).map(bare).forEach(word => { if (word) next.set(word, (next.get(word) || 0) + 1) })
  return next
}
// The words of one dictation inside a message box the person can edit at any
// time. It owns only the text it wrote: a correction replaces that text, and
// after an edit or a send every word already shown belongs to the person and
// is not written again. The terminal app keeps the same rules in
// src/live_dictation.ts.
function dictationDraft() {
  let base, written = "", given = new Map(), last
  function takeOver(current) {
    given = count(given, written)
    base = current
    written = ""
  }
  function reconcile(current) {
    // The host applies an edit later, and drops it when the box went away.
    // Until the new text was seen, a box without the new words means it was
    // dropped, also when the person typed something since.
    if (last && (current === last.before || !current.includes(written))) ({ base, written } = last)
    last = undefined
    if (base === undefined) base = current
    const owned = base + written
    if (current === owned) return
    // Text typed in front moves the dictated words, it does not change them.
    const at = current.length - owned.length
    if (owned && at > 0 && current.endsWith(owned) && /\s/.test(current[at - 1]) && current.indexOf(owned) === at)
      base = current.slice(0, at + base.length)
    else takeOver(current)
  }
  return {
    /** The box shows this text now. */
    seen(current) { if (last && current === last.after) last = undefined },
    /** The box with every word so far, or undefined to leave it alone. */
    edit(current, text, final, retract) {
      reconcile(current)
      if (final && retract && !text) return written ? base : undefined
      const left = new Map(given)
      const fresh = wordsOf(text).filter(word => {
        const name = bare(word), n = left.get(name) || 0
        if (n) left.set(name, n - 1)
        return name && !n
      }).join(" ")
      if (!fresh) return undefined
      // The last reading often only respells the end ("colors" to "colours,").
      // When the box already ends with those words, they are not added again.
      if (final && !written && given.size &&
          (" " + wordsOf(current).map(bare).join(" ")).endsWith(" " + wordsOf(fresh).map(bare).join(" "))) return undefined
      const next = base + (base && !/\s$/.test(base) ? " " : "") + fresh
      if (next === current) return undefined
      last = { before: current, after: next, base, written }
      written = next.slice(base.length)
      return next
    },
  }
}
function finalEdit(text, draft, retract) {
  if (!text && !(draft && retract)) return
  if (draft) return current => draft.edit(current, text, true, retract) ?? current
  return current => current + (current && !/\s$/.test(current) ? " " : "") + text
}
module.exports = { composerControls, microphoneClock, dictationDraft, finalEdit }
