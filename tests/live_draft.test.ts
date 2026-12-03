import { test } from "node:test"
import assert from "node:assert/strict"
import { LiveDraft, cleanTranscript, locateComposer, jsonLines } from "../live_draft.ts"
import { cleanTranscript as cleanTranscriptDesktop } from "../src/live_dictation.ts"
import { classifyLiveTurn } from "../live_controller.ts"

function editor(initial = "") {
  let value = initial
  let selection: [number, number] = [value.length, value.length]
  return {
    get plainText() { return value },
    isDestroyed: false,
    hasSelection: (): boolean => false,
    getClipboardText() { return value },
    editBuffer: {measureText: (text: string) => text.length},
    setSelection(start: number, end: number) { selection = [start, end] },
    gotoBufferEnd() { selection = [value.length, value.length] },
    insertText(text: string) {
      value = value.slice(0, selection[0]) + text + value.slice(selection[1])
      selection = [selection[0] + text.length, selection[0] + text.length]
    },
    type(text: string) { value += text },
    edit(text: string) { value = text },
  }
}

test("live revisions replace only dictated text and preserve an existing draft", () => {
  const input = editor("Already typed.")
  const draft = new LiveDraft()
  assert.equal(draft.apply(input, "Turn on"), "written")
  draft.apply(input, "Turn off the lights.")
  draft.apply(input, "Turn off the lights.")
  assert.equal(input.plainText, "Already typed. Turn off the lights.")
})

test("typing after the dictated text keeps it, and speech continues after what was typed", () => {
  const input = editor("Already typed.")
  const draft = new LiveDraft()
  draft.apply(input, "Turn on")
  input.type(" please")
  draft.apply(input, "Turn on the lights")
  assert.equal(input.plainText, "Already typed. Turn on please the lights")
  draft.apply(input, "Turn on the lights and the fan")
  assert.equal(input.plainText, "Already typed. Turn on please the lights and the fan")
})

test("typing before the dictated text keeps revising it in place", () => {
  const input = editor()
  const draft = new LiveDraft()
  draft.apply(input, "I want to describe")
  input.edit("FIX I want to describe")
  draft.apply(input, "I want to describe the page")
  draft.apply(input, "I want to describe the page today")
  assert.equal(input.plainText, "FIX I want to describe the page today")
})

test("fixing a word inside dictated text never stops dictation", () => {
  const input = editor()
  const draft = new LiveDraft()
  draft.apply(input, "I want to describe")
  input.edit("I wanted to describe")
  assert.equal(draft.apply(input, "I want to describe the new page"), "written")
  assert.equal(input.plainText, "I wanted to describe the new page")
  draft.apply(input, "I want to describe the new page today")
  assert.equal(input.plainText, "I wanted to describe the new page today")
})

test("repeated edits keep handing over without repeating words", () => {
  const input = editor()
  const draft = new LiveDraft()
  draft.apply(input, "one two")
  input.edit("1 two")
  draft.apply(input, "one two three four")
  input.edit("1 two three 4")
  draft.apply(input, "one two three four five six")
  assert.equal(input.plainText, "1 two three 4 five six")
})

test("a sent or cleared draft is not resurrected, but later speech still arrives", () => {
  const input = editor()
  const draft = new LiveDraft()
  draft.apply(input, "live")
  input.edit("")
  draft.apply(input, "live")
  assert.equal(input.plainText, "")
  draft.apply(input, "live more words")
  assert.equal(input.plainText, "more words")
})

test("a hidden composer or an open selection is not written", () => {
  const input = editor()
  const draft = new LiveDraft()
  assert.equal(draft.apply(null, "queued"), "blocked")
  draft.apply(input, "live")
  input.hasSelection = () => true
  assert.equal(draft.apply(input, "live text"), "blocked")
  assert.equal(input.plainText, "live")
  input.hasSelection = () => false
  draft.apply(input, "live text")
  assert.equal(input.plainText, "live text")
  assert.equal(draft.apply(editor(), "other composer"), "blocked")
})

test("a remounted composer resumes with the preserved draft or continues after a replaced one", () => {
  const old = editor("prefix")
  const draft = new LiveDraft()
  draft.apply(old, "live")
  old.isDestroyed = true
  const restored = editor(old.plainText)
  assert.equal(draft.apply(restored, "live final"), "written")
  assert.equal(restored.plainText, "prefix live final")
  restored.isDestroyed = true
  const replaced = editor("unrelated")
  draft.apply(replaced, "live final words")
  assert.equal(replaced.plainText, "unrelated words")
})

test("footer-anchored lookup excludes unrelated dialog editors and fails closed on ambiguity", () => {
  const input = editor()
  const dialog = editor()
  const root: any = {getChildren: () => [composer, dialog]}
  const marker: any = {getChildren: () => []}
  const composer: any = {parent: root, getChildren: () => [marker, input]}
  marker.parent = composer
  assert.equal(locateComposer(marker), input)
  composer.getChildren = () => [marker, input, editor()]
  assert.equal(locateComposer(marker), null)
  marker.isDestroyed = true
  assert.equal(locateComposer(marker), null)
})

test("silence markers never reach the native composer", () => {
  const input = editor("typed")
  const draft = new LiveDraft()
  assert.equal(draft.apply(input, "[BLANK_AUDIO]"), "written")
  assert.equal(input.plainText, "typed")
  draft.apply(input, "[silence] hello [inaudible] world")
  assert.equal(input.plainText, "typed hello world")
})

test("the wider marker set is stripped but ordinary speech is kept", () => {
  const input = editor("keep")
  const draft = new LiveDraft()
  draft.apply(
    input,
    "[MUSIC] [MUSIC PLAYING] [BACKGROUND NOISE] [APPLAUSE] [LAUGHTER] [SILENCE] [NOISE] [INAUDIBLE] [SOUND]",
  )
  assert.equal(input.plainText, "keep")
  draft.apply(input, "the music played (applause) then hello")
  assert.equal(input.plainText, "keep the music played then hello")
})

test("parenthetical non-speech annotations never reach the TUI footer", () => {
  const input = editor("typed")
  const draft = new LiveDraft()
  assert.equal(draft.apply(input, "(keyboard clicking)"), "written")
  assert.equal(input.plainText, "typed")
  draft.apply(
    input,
    "please open (keyboard clicking) the file (mouse clicking, keys clicking) now",
  )
  assert.equal(input.plainText, "typed please open the file now")
  draft.apply(input, "(applause) keep this (see the note) and this")
  assert.equal(input.plainText, "typed keep this (see the note) and this")
})

test("a half-decoded annotation never reaches the TUI footer", () => {
  const input = editor("typed")
  const draft = new LiveDraft()
  draft.apply(input, "hello (keyboard click", { partial: true })
  assert.equal(input.plainText, "typed hello")
  draft.apply(input, "hello (see the note", { partial: true })
  assert.equal(input.plainText, "typed hello (see the note")
})

test("structural annotations do not modify typed text in the TUI footer", () => {
  const prefix = "Typed (version two) [note]:"
  const input = editor(prefix)
  const draft = new LiveDraft()
  draft.apply(input, "(gunshots) (drama", { partial: true })
  draft.apply(input, "(gunshots) (dramatic music) (tense music) (whooshing sounds) [typing sounds]")
  assert.equal(input.plainText, prefix)
  draft.apply(input, "(gunshots) open (the music) [small gears softly rattling", { partial: true })
  assert.equal(input.plainText, `${prefix} open (the music)`)
  draft.apply(input, "(gunshots) open (the music) [small gears softly rattling] now")
  assert.equal(input.plainText, `${prefix} open (the music) now`)
})

test("the TUI writer already retracts its own preview when a manual final matches only a marker", () => {
  const input = editor("Typed:  ")
  const draft = new LiveDraft()
  draft.apply(input, "gunshots", {partial: true})
  assert.equal(input.plainText, "Typed:  gunshots")
  draft.apply(input, "(gunshots)")
  assert.equal(input.plainText, "Typed:  ")
})

test("TUI marker-only final restores the exact original spacing and caret", () => {
  for (const prefix of ["Typed:", "Typed:  ", ""]) {
    const input = Object.assign(editor(prefix), {cursorOffset: prefix.length})
    const draft = new LiveDraft()
    draft.apply(input, "gunshots", {partial: true})
    input.cursorOffset = input.plainText.length
    draft.apply(input, "(gunshots)")
    assert.equal(input.plainText, prefix, `original ${JSON.stringify(prefix)}`)
    assert.equal(input.cursorOffset, prefix.length)
  }
  const input = Object.assign(editor("Typed:"), {cursorOffset: 0})
  const draft = new LiveDraft()
  draft.apply(input, "gunshots", {partial: true})
  input.cursorOffset = 2
  draft.apply(input, "(gunshots)")
  assert.equal(input.plainText, "Typed:")
  assert.equal(input.cursorOffset, 2)
})

test("TUI does not claim a matching substring inside a manual edit or repeated phrase", () => {
  for (const current of ["notgunshots", "gunshots gunshots", "gunshots USER", ""]) {
    const input = editor()
    const draft = new LiveDraft()
    draft.apply(input, "gunshots", {partial: true})
    input.edit(current)
    draft.apply(input, "(gunshots)")
    assert.equal(input.plainText, current)
  }
})

test("classified Live recovery survives the TUI draft boundary, including a blocked retry and manual reinsert", () => {
  const prefix = "Typed [keep] (version two):"
  const pending = classifyLiveTurn("\u0000 (version two) \n (see the note) \u009f")
  assert.deepEqual(pending, {kind: "unsent", text: "(version two) (see the note)"})
  if (pending.kind !== "unsent") return assert.fail("expected a recoverable Live turn")
  const receipt = {
    origin: "live-recovery" as const,
    text: `\u001b ${pending.text.replace(") (", ")\n\t(")} \u007f`,
  }
  const input = editor(prefix)
  const writer = new LiveDraft()
  input.hasSelection = () => true
  assert.equal(writer.apply(input, receipt.text, receipt), "blocked")
  assert.equal(input.plainText, prefix)
  input.hasSelection = () => false
  assert.equal(writer.apply(input, receipt.text, receipt), "written")
  assert.equal(input.plainText, `${prefix} (version two) (see the note)`)
  assert.equal(writer.apply(input, receipt.text, receipt), "written")
  assert.equal(input.plainText, `${prefix} (version two) (see the note)`)

  // The recovery command reuses the receipt's origin even with a fresh writer.
  const reinsert = editor("Later typed:")
  assert.equal(new LiveDraft().apply(reinsert, receipt.text, receipt), "written")
  assert.equal(reinsert.plainText, "Later typed: (version two) (see the note)")
  const mixed = classifyLiveTurn("please open (version two) (the music) now")
  if (mixed.kind !== "submit") return assert.fail("expected finalized speech eligible for admission")
  const restored = editor(prefix)
  // Here admission did not complete, so the finalized text is restored, not sent.
  assert.equal(new LiveDraft().apply(restored, mixed.text, receipt), "written")
  assert.equal(restored.plainText, `${prefix} please open (version two) (the music) now`)
  const manual = editor(prefix)
  assert.equal(new LiveDraft().apply(manual, mixed.text, {origin: "manual"}), "written")
  assert.equal(manual.plainText, `${prefix} please open (the music) now`)
})

test("a final TUI draft keeps an ordinary trailing parenthesis", () => {
  const input = editor("typed")
  const draft = new LiveDraft()
  // "back"/"click" only look like half markers; a final must keep them.
  draft.apply(input, "I said (back")
  assert.equal(input.plainText, "typed I said (back")
  draft.apply(input, "I said (click")
  assert.equal(input.plainText, "typed I said (click")
  // Complete annotations still strip on the same final default.
  draft.apply(input, "I said (keyboard clicking)")
  assert.equal(input.plainText, "typed I said")
  draft.apply(input, "I said [MUSIC PLAYING]")
  assert.equal(input.plainText, "typed I said")
})

test("the TUI footer and the Desktop path share one marker filter", () => {
  const cases = [
    "",
    "plain speech",
    "[BLANK_AUDIO]",
    "(applause)",
    "(keyboard clicking)",
    "(music playing)",
    "(music)",
    "he said (see the note) to us",
    "the music played (applause) then hello",
    "please open the file (keyboard clicking) and save it",
    "hello (keyboard click",
    "hello [MUSIC PLAYING",
    "I said (back",
    "I said (click",
    "[MUSIC] [BACKGROUND NOISE] then (typed)",
    "( KeyBoard_Clicking. )",
    "\r\nhello\u001b[0m\nworld",
  ]
  for (const text of cases) {
    assert.equal(cleanTranscript(text), cleanTranscriptDesktop(text), text)
    assert.equal(
      cleanTranscript(text, { partial: true }),
      cleanTranscriptDesktop(text, { partial: true }),
      text,
    )
  }
})

test("partial JSON lines survive transport boundaries and sanitize control text before native insertion", () => {
  const events: any[] = []
  const consume = jsonLines(event => events.push(event))
  consume('{"event":"partial","text":"hel')
  consume('lo"}\n{"ok":true,"text":"final"}\n')
  assert.deepEqual(events, [{event: "partial", text: "hello"}, {ok: true, text: "final"}])
  const input = editor()
  new LiveDraft().apply(input, "\r\nhello\u001b[0m\nworld")
  assert.equal(input.plainText, "hello [0m world")
})
