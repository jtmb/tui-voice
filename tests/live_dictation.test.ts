import { test } from "node:test"
import assert from "node:assert/strict"
import {
  applyDictation,
  cleanTranscript,
  composerForSession,
  joinDictation,
  LiveDictation,
} from "../src/live_dictation.ts"
import { classifyLiveTurn } from "../live_controller.ts"
import { mergePending, PendingBuffer } from "../src/pending_buffer.ts"

test("partials paint after the existing draft and replace the previous hypothesis", () => {
  const live = new LiveDictation()
  live.start("existing text")
  const first = live.partial("existing text", "hello")
  assert.equal(first, "existing text hello")
  const second = live.partial("existing text hello", "hello there")
  assert.equal(second, "existing text hello there")
})

test("a partial without a base draft is just the hypothesis", () => {
  const live = new LiveDictation()
  live.start("")
  assert.equal(live.partial("", "first words"), "first words")
})

test("a base draft that already ends in whitespace gets no extra space", () => {
  const live = new LiveDictation()
  live.start("prefix ")
  assert.equal(live.partial("prefix ", "next"), "prefix next")
})

test("typing after the live text keeps it and new speech continues live", () => {
  const live = new LiveDictation()
  live.start("")
  assert.equal(live.partial("", "dictated"), "dictated")
  // The owner types after the hypothesis. That text is theirs; new words follow it.
  assert.equal(live.partial("dictated typed", "dictated more"), "dictated typed more")
  assert.equal(live.partial("dictated typed more", "dictated more now"), "dictated typed more now")
})

test("typing before the live text keeps the prefix and still revises the hypothesis", () => {
  const live = new LiveDictation()
  live.start("")
  assert.equal(live.partial("", "hello"), "hello")
  assert.equal(live.partial("note hello", "hello world"), "note hello world")
})

test("editing inside the live text keeps the correction and continues after it", () => {
  const live = new LiveDictation()
  live.start("")
  assert.equal(live.partial("", "hello world"), "hello world")
  assert.equal(live.partial("hello there world", "hello world again"), "hello there world again")
})

test("the final transcript replaces only the owned hypothesis", () => {
  const live = new LiveDictation()
  live.start("keep this")
  live.partial("keep this", "helo")
  assert.deepEqual(live.finish("keep this helo", "hello"), {
    action: "replace",
    text: "keep this hello",
  })
})

test("the final transcript appends only new words to a user-edited draft", () => {
  const live = new LiveDictation()
  live.start("")
  live.partial("", "draft")
  assert.deepEqual(live.finish("mine", "draft final"), { action: "append", text: "final" })
})

test("a new word that also appears earlier is not dropped as a duplicate", () => {
  const live = new LiveDictation()
  const draft = new Draft()
  live.start("")
  assert.equal(live.partial("", "silver trombone seven"), "silver trombone seven")
  draft.setText("silver trombone seven")
  // The owner appends a note; that hands all three words over to them.
  assert.equal(live.partial("silver trombone seven note", "silver trombone seven"), undefined)
  draft.setText("silver trombone seven note")
  // The final decode has a genuine second "seven" that partials never emitted.
  assert.equal(applyDictation(live, draft, "silver trombone seven seven"), true)
  assert.equal(draft.value, "silver trombone seven note seven")
})

test("a new word the owner already typed at the end is not appended twice", () => {
  const live = new LiveDictation()
  const draft = new Draft("one two three")
  live.start("")
  assert.equal(live.partial("", "one two"), "one two")
  assert.equal(live.partial("one two three", "one two"), undefined)
  assert.equal(applyDictation(live, draft, "one two three"), true)
  assert.equal(draft.value, "one two three")
})

test("a shrunk revision does not paint past the hand-over point", () => {
  const live = new LiveDictation()
  live.start("")
  assert.equal(live.partial("", "one two three"), "one two three")
  assert.equal(live.partial("one two three note", "one two three"), undefined)
  // The open phrase shrinks; nothing unseen may be painted.
  assert.equal(live.partial("one two three note", "one two"), undefined)
  // It grows again with a genuinely new word.
  assert.equal(live.partial("one two three note", "one two three four"), "one two three note four")
})

test("a sent dictated draft never repeats its words but new speech still arrives", () => {
  const live = new LiveDictation()
  live.start("")
  assert.equal(live.partial("", "testing one two three"), "testing one two three")
  // Sending clears the composer. Only words not already sent are painted again.
  assert.equal(live.partial("", "testing one two three four"), "four")
  assert.equal(live.partial("four", "testing one two three four five"), "four five")
  assert.deepEqual(live.finish("four five", "testing one two three four five"), {
    action: "drop",
  })
})

test("after Send, typing first and then new speech lands after the typed text", () => {
  const live = new LiveDictation()
  live.start("")
  live.partial("", "testing one two three")
  live.partial("", "testing one two three four")
  // The owner starts the next message before stopping the microphone.
  assert.equal(live.partial("next message", "testing one two three four five"), "next message five")
  assert.deepEqual(live.finish("next message five", "testing one two three four five"), {
    action: "drop",
  })
})

test("deleting dictated text keeps it deleted and only new words paint", () => {
  const live = new LiveDictation()
  live.start("")
  assert.equal(live.partial("", "delete me"), "delete me")
  // The owner deletes the hypothesis while the microphone is still open.
  assert.equal(live.partial("", "delete me please"), "please")
  assert.equal(live.partial("please", "delete me please now"), "please now")
  assert.deepEqual(live.finish("please now", "delete me please now"), { action: "drop" })
})

test("a draft cleared by hand never gets the deleted words back", () => {
  const live = new LiveDictation()
  live.start("")
  live.partial("", "something")
  assert.deepEqual(live.finish("  ", "something"), { action: "drop" })
})

test("type, Send, then stop never reinserts the deleted recording", () => {
  const live = new LiveDictation()
  const draft = new Draft()
  live.start("")
  const painted = live.partial("", "silver trombone")
  assert.equal(painted, "silver trombone")
  draft.setText(painted!)
  // The owner replaces the hypothesis with their own words.
  assert.equal(live.partial("my typed words", "silver trombone"), undefined)
  draft.setText("my typed words")
  // Send clears the draft. No partial may reinsert the old recording.
  assert.equal(live.partial("", "silver trombone seven"), "seven")
  draft.setText("after send")
  assert.equal(live.partial("after send", "silver trombone seven"), undefined)
  // Stopping adds only speech the owner has not already seen or typed.
  assert.equal(applyDictation(live, draft, "silver trombone seven"), true)
  assert.equal(draft.value, "after send")
})

test("typing over dictation and stopping leaves the typed draft alone", () => {
  const live = new LiveDictation()
  const draft = new Draft()
  live.start("")
  const painted = live.partial("", "testing one two")
  assert.equal(painted, "testing one two")
  draft.setText("my note")
  assert.equal(applyDictation(live, draft, "testing one two"), true)
  assert.equal(draft.value, "my note")
})

test("deleting dictation and stopping does not resurrect it", () => {
  const live = new LiveDictation()
  const draft = new Draft()
  live.start("")
  const painted = live.partial("", "testing one two")
  assert.equal(painted, "testing one two")
  draft.setText("")
  assert.equal(applyDictation(live, draft, "testing one two"), true)
  assert.equal(draft.value, "")
})

test("a final transcript with no prior paint still lands in an empty draft", () => {
  const live = new LiveDictation()
  live.start("")
  assert.deepEqual(live.finish("", "short turn"), { action: "append", text: "short turn" })
})

test("an empty final transcript never replaces the draft", () => {
  const live = new LiveDictation()
  live.start("base")
  assert.deepEqual(live.finish("base", "   "), { action: "drop" })
})

test("ambient sound descriptions outside the fixed list are stripped (owner report 2026-11-24)", () => {
  assert.equal(cleanTranscript("please fix this. (birds chirping)\\ (crowd murmuring)"), "please fix this.")
  assert.equal(cleanTranscript("hello [typing sounds] world"), "hello world")
  assert.equal(cleanTranscript("(dog barking) open the file (people talking)"), "open the file")
  assert.equal(cleanTranscript("[Typing Sounds]"), "")
  // A partial still decoding the description is hidden, a final keeps real words.
  assert.equal(cleanTranscript("open it (birds chir", { partial: true }), "open it")
  assert.equal(cleanTranscript("open it (birds chir"), "open it (birds chir")
  // Ordinary parenthetical speech survives.
  assert.equal(cleanTranscript("he said (see the note) ok"), "he said (see the note) ok")
  assert.equal(cleanTranscript("ok (we were talking) fine"), "ok (we were talking) fine")
  assert.equal(cleanTranscript("ok (he's joking) fine"), "ok (he's joking) fine")
  // Owner refinement 2026-11-26: annotation-shaped text goes regardless of its
  // words, so a bare "(music)" is dropped too.
  assert.equal(cleanTranscript("play (music) now"), "play now")
  assert.equal(cleanTranscript("version (2 sounds)"), "version")
  assert.equal(cleanTranscript("this and / or that"), "this and / or that")
  // Separators are only dropped next to a removal.
  assert.equal(cleanTranscript("true || false"), "true || false")
  assert.equal(cleanTranscript("run cmd \\ then stop"), "run cmd \\ then stop")
})

test("clause-shaped parentheticals stay: only sound descriptions are stripped", () => {
  for (const speech of [
    "the dog is barking",
    "my phone keeps ringing",
    "listen to that noise",
    "turn off the music",
    "play some music",
    "what's that sound",
    "no talking",
    "in the rain",
    "we were talking",
    "see the note",
    "the music",
    "he's joking",
    "he’s joking",
    "don't",
    "THERE",
    // These may describe sounds, but the literal W2 rule protects their clause words.
    "sirens in the distance",
    "birds chirping and we heard typing",
    "birds chirping and see typing",
    "the birds are chirping and dogs barking",
  ]) {
    assert.equal(cleanTranscript(`ok (${speech}) fine`), `ok (${speech}) fine`, speech)
    assert.equal(cleanTranscript(`ok [${speech}] fine`), `ok [${speech}] fine`, speech)
  }
})

test("positive pre-refinement sound matches still strip article-led and joined labels", () => {
  for (const sound of ["a whooshing sound", "birds chirping and dogs barking", "coughing and sniffing"]) {
    assert.equal(cleanTranscript(`ok (${sound}) fine`), "ok fine", sound)
    assert.equal(cleanTranscript(`ok [${sound}] fine`), "ok fine", sound)
  }
  assert.equal(cleanTranscript("open (a whooshing sound", {partial: true}), "open")
  assert.equal(cleanTranscript("open (a whooshing sound"), "open (a whooshing sound")
  assert.equal(cleanTranscript("ok (a whooshing sound.) fine"), "ok (a whooshing sound.) fine")
  assert.equal(
    cleanTranscript("ok (distant birds chirping and loud dogs barking) fine"),
    "ok (distant birds chirping and loud dogs barking) fine",
  )
})

test("comma or semicolon before and does not break a positive manual sound match", () => {
  for (const separator of [", and ", "; and "]) {
    assert.equal(cleanTranscript(`ok (birds chirping${separator}dogs barking) fine`), "ok fine")
    const speech = `ok (birds chirping${separator}see typing) fine`
    assert.equal(cleanTranscript(speech), speech)
  }
  const tooLong = "ok (distant birds chirping, and loud dogs barking) fine"
  assert.equal(cleanTranscript(tooLong), tooLong)
  const punctuated = "ok (birds chirping, and dogs barking!) fine"
  assert.equal(cleanTranscript(punctuated), punctuated)
})

test("malformed openers do not hide complete annotations; balanced prose remains", () => {
  assert.equal(cleanTranscript("keep [unfinished (gunshots) then speak"), "keep [unfinished then speak")
  assert.equal(cleanTranscript("keep [unfinished) (gunshots) then speak"), "keep [unfinished) then speak")
  assert.equal(
    cleanTranscript("run wrap(useCache(obj.key)) (we heard [typing sounds]) now"),
    "run wrap(useCache(obj.key)) (we heard) now",
  )
})

test("nested annotations are checked independently in hypotheses and finals", () => {
  const cases = [
    ["(we heard [typing sounds]) then speak", "(we heard) then speak"],
    ["[the mic picked up (dramatic music) near us]", "[the mic picked up near us]"],
    ["(we heard ((novel rattling)) [coiled springs whining].)", "(we heard.)"],
    ["(we heard [unlisted label], then checked.) [eerie clicking]", "(we heard, then checked.)"],
    ["([unlisted clatter] we were talking)", "(we were talking)"],
    ["(we heard [a whooshing sound] and (birds chirping, and dogs barking).)", "(we heard and.)"],
    ["(we heard (coughing and sniffing)] and [novel rumbling]", "(we heard] and"],
    ["(we heard [new\u0000metal echoes])\u0001now\u007f", "(we heard) now"],
    ["(we heard! [novel scrape] and spoke.)", "(we heard! and spoke.)"],
    ["read(we heard [gunshots])", "read(we heard)"],
  ]
  for (const [input, expected] of cases) {
    assert.equal(cleanTranscript(input), expected, input)
    assert.equal(cleanTranscript(input, {partial: true}), expected, input)
  }
  assert.equal(cleanTranscript("(we heard [typing sounds] [novel rum", {partial: true}), "(we heard")
  assert.equal(cleanTranscript("(we heard [typing sounds] [novel rum"), "(we heard [novel rum")
})

for (const partial of [false, true]) {
  const mode = partial ? "hypothesis" : "final"
  test(`Whisper's glued blank-audio sentinel is removed from a ${mode} without moving punctuation`, () => {
    for (const [input, expected] of [
      ["Please wait[BLANK_AUDIO].", "Please wait."],
      ["Please wait.[BLANK_AUDIO] Then speak!", "Please wait. Then speak!"],
      ["Please wait[BLANK_AUDIO], then speak.", "Please wait, then speak."],
      ["Please wait[BLANK_AUDIO]—then speak.", "Please wait—then speak."],
      ["Please wait [BLANK_AUDIO] — then speak.", "Please wait — then speak."],
      ["(see the note[BLANK_AUDIO])", "(see the note)"],
      ["(we heard[BLANK_AUDIO].)", "(we heard.)"],
      ["Please wait .", "Please wait ."],
    ]) assert.equal(cleanTranscript(input, {partial}), expected, input)
  })

  test(`attachment alone does not make a single-word annotation code in a ${mode}`, () => {
    for (const [input, expected] of [
      ["Please wait(gunshots).", "Please wait."],
      ["Please wait(clankings), then speak.", "Please wait, then speak."],
      ["Please wait[clankings]!", "Please wait!"],
      ["(we heard(clankings).)", "(we heard.)"],
    ]) assert.equal(cleanTranscript(input, {partial}), expected, input)
  })
}

test("an unfinished glued annotation is hidden immediately in a partial, not stripped in a final", () => {
  for (const suffix of ["[BLANK_AUDIO", "(clankings"]) {
    const input = `Please wait${suffix}`
    assert.equal(cleanTranscript(input, {partial: true}), "Please wait")
    assert.equal(cleanTranscript(input), input)
  }
  const nested = "(we heard[BLANK_AUDIO"
  assert.equal(cleanTranscript(nested, {partial: true}), "(we heard")
  assert.equal(cleanTranscript(nested), nested)
})

test("the owned draft updates without filtering the owner's typed marker or whitespace", () => {
  const prefix = "Typed[BLANK_AUDIO].  "
  const live = new LiveDictation()
  live.start(prefix)
  const painted = live.partial(prefix, "Please wait[BLANK_AUDIO].")
  assert.equal(painted, `${prefix}Please wait.`)
  const draft = new Draft(painted)
  assert.equal(applyDictation(live, draft, "Please wait(clankings), then speak."), true)
  assert.equal(draft.value, `${prefix}Please wait, then speak.`)
})

test("deep protected prose still loses its independently matching innermost label", () => {
  const left = "(we heard ".repeat(12_000)
  const right = ")".repeat(12_000)
  assert.equal(cleanTranscript(`${left}[novel rattling]${right}`), left.trimEnd() + right)
  assert.ok(cleanTranscript(`${left.trimEnd()}[BLANK_AUDIO]${right}`) === left.trimEnd() + right,
    "remove the glued sentinel without altering the surrounding 12,000 closed frames")
  assert.ok(cleanTranscript(`${left.trimEnd()}[BLANK_AUDIO`, {partial: true}) === left.trimEnd(),
    "hide the unfinished glued sentinel inside 12,000 open frames")
})

test("nested code notation and the exact W2 prose survivors remain intact", () => {
  for (const input of [
    "(see the note)", "(the music)", "(we were talking)", "(he's joking)",
    "call wrap(useCache(obj.key)) then read items[0]",
    "keep f(x) and (x + y) intact",
    "use `[BLANK_AUDIO]` to show the literal",
    "use `wrap(fn([typing sounds]))` to show the literal",
  ]) {
    assert.equal(cleanTranscript(input), input)
    assert.equal(cleanTranscript(input, {partial: true}), input)
  }
  assert.deepEqual(classifyLiveTurn("\u0000(we heard [novel scrape])\u007f"),
    {kind: "unsent", text: "(we heard [novel scrape])"})
})

test("long separator runs are cleaned only at removed groups, not in literal speech/code", () => {
  const run = "|".repeat(80_000)
  assert.equal(cleanTranscript(`left ${run} right`), `left ${run} right`)
  assert.equal(cleanTranscript(`left ${run} (gunshots) right`), "left right")
  assert.equal(cleanTranscript("true || (gunshots) false"), "true || false")
  assert.equal(cleanTranscript(String.raw`(gunshots) \u001b[0m now`), String.raw`\u001b[0m now`)
})

test("the whole-group structural gate recognizes novel annotation shapes, not just sound labels", () => {
  // Owner-reported 2026-11-26 samples.
  assert.equal(cleanTranscript("(gunshots) (dramatic music) (tense music) (whooshing sounds) [typing sounds]"), "")
  assert.equal(cleanTranscript("ok (my music) fine"), "ok (my music) fine")
  assert.equal(cleanTranscript("ok (whooshing) fine"), "ok fine")
  assert.equal(cleanTranscript("ok (rustling) fine"), "ok fine")
  // Annotation-shaped with no clause word: dropped even though it is not a sound.
  assert.equal(cleanTranscript("ok (random intervals) fine"), "ok fine")
  assert.equal(cleanTranscript("ok (public speaking) fine"), "ok fine")
  assert.equal(cleanTranscript("ok (two dogs barking) fine"), "ok fine")
  assert.equal(cleanTranscript("ok (version two) fine"), "ok fine")
  // Real descriptions, including the reported pair, still go.
  assert.equal(cleanTranscript("ok (crowd murmuring) fine"), "ok fine")
  assert.equal(cleanTranscript("ok [phone ringing] fine"), "ok fine")
  assert.equal(cleanTranscript("ok (people talking) fine"), "ok fine")
  assert.equal(cleanTranscript("ok (soft music) fine"), "ok fine")
  assert.equal(cleanTranscript("ok (heavy rain) fine"), "ok fine")
  assert.equal(cleanTranscript("ok (birds chirping) fine"), "ok fine")
  assert.equal(cleanTranscript("ok [MÉTAL_TINTEMENT] (distant tiny gears softly rattling twice) fine"), "ok fine")
  // Commas do not reset the six-word budget for the pair.
  const seven = "(distant tiny gears softly rattling twice,echoing)"
  assert.equal(cleanTranscript(`ok ${seven} fine`), `ok ${seven} fine`)
  assert.equal(cleanTranscript("ok (drumming,and tapping) fine"), "ok (drumming,and tapping) fine")
  assert.equal(cleanTranscript("open [door (slams)] now"), "open now")
})

test("sentence punctuation is checked before trimming and code punctuation survives", () => {
  for (const text of [
    "ok (Really?) fine",
    "ok [Stop!] fine",
    "ok (Quiet.) fine",
    "ok (keyboard clicking.) fine",
    "ok (Interesting…) fine",
    "run useCache(obj.key) || false",
    "run wrap(useCache(obj.key)) then inspect cache()",
  ]) assert.equal(cleanTranscript(text), text)
  assert.equal(cleanTranscript("music played (gunshots) then typing, right?"), "music played then typing, right?")
  const live = new LiveDictation()
  const draft = new Draft("typed")
  live.start("typed")
  assert.equal(applyDictation(live, draft, "(gunshots) run wrap(useCache(obj.key)) now."), true)
  assert.equal(draft.value, "typed run wrap(useCache(obj.key)) now.")
})

test("W2 structural removal does not change Live admission or unsent recovery decisions", () => {
  for (const text of ["(gunshots)", "(dramatic music)", "(version two)", "(public speaking)", "[newly coined label]"]) {
    assert.equal(cleanTranscript(text), "")
    assert.deepEqual(classifyLiveTurn(text), {kind: "unsent", text})
    assert.deepEqual(classifyLiveTurn(`review ${text} now`), {kind: "submit", text: `review ${text} now`})
  }
  assert.deepEqual(classifyLiveTurn("open f(x) now"), {kind: "submit", text: "open f(x) now"})
  assert.deepEqual(classifyLiveTurn("open it (version two"), {kind: "submit", text: "open it (version two"})
  assert.deepEqual(classifyLiveTurn("open it (keyboard clicking"), {kind: "submit", text: "open it"})
  assert.deepEqual(classifyLiveTurn("[BLANK_AUDIO] (keyboard clicking) [typing sounds]"), {kind: "drop"})
  assert.deepEqual(classifyLiveTurn("Please wait(clankings)."),
    {kind: "submit", text: "Please wait(clankings)."})
})

test("transcription silence markers never reach a partial or the draft", () => {
  assert.equal(cleanTranscript("[BLANK_AUDIO]"), "")
  assert.equal(cleanTranscript(" [silence] hello [inaudible] world [noise] "), "hello world")
  const live = new LiveDictation()
  live.start("")
  assert.equal(live.partial("", "[BLANK_AUDIO]"), undefined)
  assert.equal(live.partial("", "[silence] hello [inaudible] world"), "hello world")
  const draft = new Draft("keep")
  live.reset()
  live.start("keep")
  assert.equal(applyDictation(live, draft, "[BLANK_AUDIO]"), false)
  assert.equal(draft.value, "keep")
  assert.equal(applyDictation(live, draft, "[silence] more"), true)
  assert.equal(draft.value, "keep more")
})

test("a final transcript already in the draft is never inserted twice", () => {
  const live = new LiveDictation()
  const draft = new Draft("harbor ledger nine")
  live.start("harbor ledger nine")
  assert.equal(applyDictation(live, draft, "[BLANK_AUDIO] harbor ledger nine"), true)
  assert.equal(draft.value, "harbor ledger nine")
})

test("joinDictation spaces only when needed", () => {
  assert.equal(joinDictation("", "x"), "x")
  assert.equal(joinDictation("a", "b"), "a b")
  assert.equal(joinDictation("a ", "b"), "a b")
  assert.equal(joinDictation("a", ""), "a")
})

class Draft {
  value: string
  constructor(value = "") {
    this.value = value
  }
  text() {
    return this.value
  }
  setText(text: string) {
    this.value = text
  }
  insert(text: string) {
    this.value += text
  }
  focus() {}
}

test("composerForSession only routes to the chat that is still current", () => {
  const draft = new Draft("x")
  assert.equal(composerForSession("A", "A", draft), draft)
  assert.equal(composerForSession("A", "B", draft), undefined)
  assert.equal(composerForSession("A", undefined, draft), undefined)
})

test("a final transcript lands once in the current draft and nothing is submitted", () => {
  const live = new LiveDictation()
  const draft = new Draft()
  live.start("")
  const painted = live.partial("", "harbor ledger nine")
  assert.equal(painted, "harbor ledger nine")
  draft.setText(painted!)
  assert.equal(applyDictation(live, draft, "harbor ledger nine."), true)
  assert.equal(draft.value, "harbor ledger nine.")
})

test("switching chats mid-turn never inserts the transcript into the other chat", () => {
  const live = new LiveDictation()
  const chatA = new Draft("keep A")
  const chatB = new Draft("keep B")
  live.start(chatA.value)
  const painted = live.partial(chatA.value, "harbor ledger nine")
  assert.equal(painted, "keep A harbor ledger nine")
  chatA.setText(painted!)
  // The owner switches to chat B while the microphone is still open.
  assert.equal(composerForSession("A", "B", chatA), undefined)
  assert.equal(applyDictation(live, composerForSession("A", "B", chatA), "harbor ledger nine"), false)
  assert.equal(chatB.value, "keep B")
  assert.equal(chatA.value, "keep A harbor ledger nine")
})

// --- P2: an open-phrase revision may not resurrect a deleted word -----------

test("deleting a word then reordering it to the end never reinserts it", () => {
  const live = new LiveDictation()
  live.start("")
  assert.equal(live.partial("", "one two three"), "one two three")
  // The owner deletes "two"; the hand-over bans every word shown so far.
  assert.equal(live.partial("one three", "one two three"), undefined)
  // Whisper revises the open phrase and moves the deleted word to the end.
  assert.equal(live.partial("one three", "one three two"), undefined)
  assert.deepEqual(live.finish("one three", "one three two"), { action: "drop" })
  // A genuinely new word after the reorder is still delivered after the
  // user's kept draft ("one three"), and the deleted "two" stays gone.
  assert.equal(live.partial("one three", "one three two four"), "one three four")
})

test("a word inserted before a banned word is not repainted as the deleted word", () => {
  const live = new LiveDictation()
  live.start("")
  assert.equal(live.partial("", "one two three"), "one two three")
  // Delete "two": the hand-over bans one/two/three.
  assert.equal(live.partial("one three", "one two three"), undefined)
  // ASR inserts "extra" before the deleted word. A word-count skip would
  // repaint "three"; the multiset paints only the genuinely new word.
  assert.equal(live.partial("one three", "one extra two three"), "one three extra")
  assert.deepEqual(live.finish("one three extra", "one extra two three"), { action: "drop" })
})

test("shrink then grow never brings back the removed word but paints new ones", () => {
  const live = new LiveDictation()
  live.start("")
  assert.equal(live.partial("", "alpha bravo charlie"), "alpha bravo charlie")
  assert.equal(live.partial("alpha charlie", "alpha bravo charlie"), undefined) // hand-over
  assert.equal(live.partial("alpha charlie", "alpha charlie"), undefined) // shrink
  assert.equal(live.partial("alpha charlie", "alpha charlie delta"), "alpha charlie delta") // grow with new word
  assert.equal(live.partial("alpha charlie delta", "alpha charlie delta echo"), "alpha charlie delta echo")
})

test("a hand-over between multiple committed phrases does not resurrect earlier phrases", () => {
  const live = new LiveDictation()
  live.start("")
  assert.equal(live.partial("", "first phrase"), "first phrase")
  assert.equal(live.partial("first phrase", "first phrase second phrase"), "first phrase second phrase")
  // The owner types after the two sealed phrases: hand-over bans those words.
  assert.equal(live.partial("first phrase second phrase NOTE", "first phrase second phrase"), undefined)
  // A third phrase arrives; only its unseen words are painted.
  assert.equal(
    live.partial("first phrase second phrase NOTE", "first phrase second phrase third phrase"),
    "first phrase second phrase NOTE third phrase",
  )
  assert.deepEqual(
    live.finish("first phrase second phrase NOTE third phrase", "first phrase second phrase third phrase"),
    { action: "drop" },
  )
})

test("punctuation-only revisions never resurrect a deleted word", () => {
  const live = new LiveDictation()
  live.start("")
  assert.equal(live.partial("", "hello, world!"), "hello, world!")
  assert.equal(live.partial("hello, world!", "hello, world."), "hello, world.") // revision replaces
  assert.equal(live.partial("hello", "hello, world."), undefined) // delete + hand-over
  assert.equal(live.partial("hello", "hello."), undefined) // punctuation-only, nothing new
  assert.equal(live.partial("hello", "hello there."), "hello there.") // new word still arrives
})

// --- P4: wider silence markers and control bytes ----------------------------

test("all common bracketed Whisper non-speech markers are stripped", () => {
  assert.equal(cleanTranscript("[MUSIC]"), "")
  assert.equal(cleanTranscript("[MUSIC PLAYING]"), "")
  assert.equal(cleanTranscript("[BACKGROUND NOISE]"), "")
  assert.equal(cleanTranscript("[SOUND]"), "")
  assert.equal(cleanTranscript("[APPLAUSE]"), "")
  assert.equal(cleanTranscript("[LAUGHTER]"), "")
  assert.equal(cleanTranscript("[SILENCE]"), "")
  assert.equal(cleanTranscript("[NOISE]"), "")
  assert.equal(cleanTranscript("[INAUDIBLE]"), "")
  assert.equal(cleanTranscript("[BLANK_AUDIO]"), "")
  assert.equal(cleanTranscript("[ blank_audio ] hello [ Applause ] world"), "hello world")
  assert.equal(
    cleanTranscript("[MUSIC PLAYING] hello [BACKGROUND NOISE] world [SOUND]"),
    "hello world",
  )
  // The bare word survives; a bare parenthetical is annotation-shaped now.
  assert.equal(cleanTranscript("he said (music) to us"), "he said to us")
  assert.equal(cleanTranscript("the music was loud"), "the music was loud")
})

// --- P5: parenthetical non-speech annotations -------------------------------

test("parenthetical non-speech annotations are stripped like bracketed ones", () => {
  assert.equal(cleanTranscript("(keyboard clicking)"), "")
  assert.equal(cleanTranscript("(mouse clicking)"), "")
  assert.equal(cleanTranscript("(keys clicking)"), "")
  assert.equal(cleanTranscript("(keyboard typing)"), "")
  assert.equal(cleanTranscript("(button clicks)"), "")
  assert.equal(cleanTranscript("(background noise)"), "")
  assert.equal(cleanTranscript("(muffled speech)"), "")
  assert.equal(cleanTranscript("(inaudible)"), "")
  assert.equal(cleanTranscript("(static)"), "")
  assert.equal(cleanTranscript("(laughter)"), "")
  assert.equal(cleanTranscript("(applause)"), "")
  assert.equal(cleanTranscript("(music playing)"), "")
  assert.equal(cleanTranscript("(ringing)"), "")
  assert.equal(cleanTranscript("(beeping)"), "")
  assert.equal(cleanTranscript("[MUSIC PLAYING]"), "")
  assert.equal(cleanTranscript("[KEYBOARD CLICKING]"), "")
  assert.equal(cleanTranscript("( keyboard clicking )"), "")
  assert.equal(cleanTranscript("(Keyboarding is hard)"), "(Keyboarding is hard)")
  assert.equal(cleanTranscript("(keyboard clicking, mouse clicking)"), "")
})

test("ordinary parenthetical speech and the bare marker words survive", () => {
  assert.equal(cleanTranscript("he said (see the note) to us"), "he said (see the note) to us")
  // Clause-word asides survive; a bare noun in parentheses is annotation-shaped.
  assert.equal(cleanTranscript("he said (music) to us"), "he said to us")
  assert.equal(cleanTranscript("the music was loud"), "the music was loud")
  assert.equal(cleanTranscript("typing a message takes time"), "typing a message takes time")
  assert.equal(cleanTranscript("the typing was slow"), "the typing was slow")
  assert.equal(cleanTranscript("(the typing was slow)"), "(the typing was slow)")
  assert.equal(cleanTranscript("we can hear the ringing"), "we can hear the ringing")
  assert.equal(cleanTranscript("send it (see"), "send it (see")
  // Whisper only uses square brackets for annotations, so any bracket is one.
  assert.equal(cleanTranscript("hello [world]"), "hello")
})

test("normal words around a marker are kept and the marker joins them cleanly", () => {
  assert.equal(
    cleanTranscript(
      "please open the file (keyboard clicking) and then [MUSIC PLAYING] save it (mouse clicking) now",
    ),
    "please open the file and then save it now",
  )
  assert.equal(cleanTranscript("[MUSIC PLAYING] (keyboard clicking) hello"), "hello")
  assert.equal(cleanTranscript("hello (keyboard clicking) world"), "hello world")
  assert.equal(
    cleanTranscript("(keyboard clicking) keep this (unintelligible) and this"),
    "keep this and this",
  )
})

test("a live partial never paints the first half of an annotation", () => {
  const live = new LiveDictation()
  live.start("typed prefix")
  assert.equal(live.partial("typed prefix", "(keyboard clicking"), undefined)
  assert.equal(live.partial("typed prefix", "(keyboard clicking)"), undefined)
  assert.equal(live.partial("typed prefix", "(keyboard clicking) hello"), "typed prefix hello")
  assert.equal(
    live.partial("typed prefix hello", "hello (mouse clicking) there"),
    "typed prefix hello there",
  )
  const draft = new Draft("keep")
  live.reset()
  live.start("keep")
  assert.equal(applyDictation(live, draft, "(keyboard clicking)"), false)
  assert.equal(draft.value, "keep")
  assert.equal(applyDictation(live, draft, "(keyboard clicking) more [MUSIC PLAYING]"), true)
  assert.equal(draft.value, "keep more")
})

test("a final whose trailing parenthesis is a marker prefix keeps its words", () => {
  // "back" is a prefix of "background noise" and "click" a prefix of
  // "clicking": a finished utterance ending in them is ordinary speech, never a
  // half annotation, so the final default must keep the open parenthesis.
  assert.equal(cleanTranscript("I said (back"), "I said (back")
  assert.equal(cleanTranscript("I said (click"), "I said (click")
  assert.equal(cleanTranscript("I said (back", { partial: false }), "I said (back")
  // The same text in the default final path must not lose words.
  const live = new LiveDictation()
  const draft = new Draft("")
  live.start("")
  assert.deepEqual(live.finish("", "I said (back"), { action: "append", text: "I said (back" })
  live.reset()
  live.start("")
  assert.equal(applyDictation(live, draft, "I said (click"), true)
  assert.equal(draft.value, "I said (click")
})

test("finals strip complete annotations while a partial still hides a half one", () => {
  // Complete annotations keep stripping on the final default.
  assert.equal(cleanTranscript("I said (keyboard clicking)"), "I said")
  assert.equal(cleanTranscript("I said [MUSIC PLAYING]"), "I said")
  assert.equal(cleanTranscript("I said (back) and (background noise)"), "I said and")
  // A streaming hypothesis that stopped mid-marker still hides it.
  assert.equal(cleanTranscript("I said (keyboard click", { partial: true }), "I said")
  const live = new LiveDictation()
  live.start("")
  assert.equal(live.partial("", "I said (keyboard click"), "I said")
  assert.equal(cleanTranscript("open it (g", { partial: true }), "open it")
  assert.equal(cleanTranscript("open it (gunshots) [typ", { partial: true }), "open it")
  assert.equal(cleanTranscript("open it (the mus", { partial: true }), "open it (the mus")
  assert.equal(cleanTranscript("open it (Really?", { partial: true }), "open it (Really?")
})

test("a marker-only Desktop turn never edits or focuses a typed draft", () => {
  const prefix = "Typed (version two) [note]:"
  const draft = new Draft(prefix)
  let focuses = 0
  draft.focus = () => { focuses++ }
  const live = new LiveDictation()
  live.start(prefix)
  assert.equal(live.partial(prefix, "(gunshots) (dram"), undefined)
  assert.equal(applyDictation(live, draft, "(gunshots) (dramatic music) [typing sounds]"), false)
  assert.equal(draft.value, prefix)
  assert.equal(focuses, 0)
  assert.equal(applyDictation(live, draft, "(tense music) open (the music) now [typing sounds]"), true)
  assert.equal(draft.value, `${prefix} open (the music) now`)
})

test("a marker-only final retracts only the still-owned Desktop provisional suffix", () => {
  for (const prefix of ["Typed:", "Typed:  ", ""]) {
    const live = new LiveDictation()
    live.start(prefix)
    const view = live.partial(prefix, "gunshots")!
    assert.deepEqual(live.fork().finish(view, "(gunshots)"), {action: "replace", text: prefix})
    const draft = new Draft(view)
    assert.equal(applyDictation(live, draft, "(gunshots)"), true)
    assert.equal(draft.value, prefix)
  }
  for (const current of ["Typed: gunshots USER", "Typed: edited", "Typed:"]) {
    const live = new LiveDictation()
    live.start("Typed:")
    live.partial("Typed:", "gunshots")
    const draft = new Draft(current)
    draft.focus = () => assert.fail("focus changed on a no-op")
    assert.equal(applyDictation(live, draft, "(gunshots)"), false)
    assert.equal(draft.value, current)
  }
})

test("Desktop ownership requires a unique whole-draft suffix at a text boundary", () => {
  for (const current of ["notgunshots", "gunshots gunshots", "Typed: gunshots USER", ""]) {
    const live = new LiveDictation()
    live.start("")
    assert.equal(live.partial("", "gunshots"), "gunshots")
    assert.deepEqual(live.finish(current, "(gunshots)"), {action: "drop"}, current)
  }
  const live = new LiveDictation()
  live.start("")
  assert.equal(live.partial("", "gunshots"), "gunshots")
  assert.equal(live.partial("Typed: gunshots", "gunshots nearby"), "Typed: gunshots nearby")
  assert.deepEqual(live.finish("Typed: gunshots nearby", "(gunshots)"), {action: "replace", text: "Typed: "})
})

test("known-marker normalization completes for a hostile-length interior pipe run", {timeout: 10_000}, async () => {
  // Run the synchronous cleaner off-thread so a stuck normalization is
  // actually bounded by this test's timeout, not its blocked event loop.
  const {Worker} = await import("node:worker_threads")
  const {once} = await import("node:events")
  const input = `keep (the ${"|".repeat(150_000)} music) now`
  const worker = new Worker(`
    const {parentPort, workerData} = require("node:worker_threads");
    (async () => {
      const {cleanTranscript} = await import(workerData.url);
      const manual = cleanTranscript(workerData.input) === workerData.input;
      const live = cleanTranscript(workerData.input, {preserveLoneAnnotations: true}) === workerData.input;
      parentPort.postMessage({manual, live});
    })().catch(error => { throw error });
  `, {eval: true, workerData: {url: new URL("../src/live_dictation.ts", import.meta.url).href, input}})
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const [result] = await Promise.race([
      once(worker, "message"),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("marker normalization exceeded 5 seconds")), 5_000)
      }),
    ])
    assert.deepEqual(result, {manual: true, live: true})
  } finally {
    clearTimeout(timer)
    await worker.terminate()
  }
})

test("control bytes never reach a partial or the draft on Desktop", () => {
  assert.equal(cleanTranscript("hello\u0000world\u001b[0m\nnext\u007f"), "hello world [0m next")
  const live = new LiveDictation()
  live.start("")
  assert.equal(live.partial("", "hello\u0001world"), "hello world")
  const draft = new Draft("keep")
  live.reset()
  live.start("keep")
  assert.equal(applyDictation(live, draft, "\u0000[MUSIC]\u0001more"), true)
  assert.equal(draft.value, "keep more")
})

// --- P1: hidden composer buffers the final for its originating chat --------

test("a pending final waits for its chat and is delivered exactly once", () => {
  const buffer = new PendingBuffer()
  buffer.set("chat-a", "[BLANK_AUDIO] hold this final ")
  assert.deepEqual(buffer.get(), { sessionID: "chat-a", text: "hold this final" })
  assert.equal(buffer.take("chat-a"), "hold this final")
  assert.equal(buffer.take("chat-a"), undefined)
})

test("take() rejects a final for a differently routed chat", () => {
  const buffer = new PendingBuffer()
  buffer.set("chat-a", "old transcript")
  // The owner switched to chat B before the final could be inserted.
  assert.equal(buffer.take("chat-b"), undefined)
  assert.equal(buffer.get(), undefined)
  // mergePending has no session context; routing safety lives in take().
  assert.equal(mergePending("typed in B", "old transcript"), "typed in B old transcript")
})

test("a new dictation turn clears a buffered final", () => {
  const buffer = new PendingBuffer()
  buffer.set("chat-a", "finished words")
  buffer.clear()
  assert.equal(buffer.get(), undefined)
  assert.equal(buffer.take("chat-a"), undefined)
})

test("merging a buffered final preserves typed text and never duplicates", () => {
  assert.equal(mergePending("", "final words"), "final words")
  assert.equal(mergePending("my note", "final words"), "my note final words")
  assert.equal(mergePending("my note final words", "final words"), "my note final words")
  assert.equal(mergePending("my note final words.", "final words"), "my note final words.")
  assert.equal(mergePending("typed", "[MUSIC]\u0000"), "typed")
})

test("merging a buffered final does not repeat a prefix the owner already typed", () => {
  assert.equal(mergePending("hello", "hello world"), "hello world")
  assert.equal(mergePending("my note hello", "hello world"), "my note hello world")
  assert.equal(mergePending("hello there", "hello world"), "hello there hello world")
  assert.equal(mergePending("hello,", "hello world"), "hello, world")
})

test("partialEdit reports an append for growth and a replacement for a revision", () => {
  const live = new LiveDictation()
  live.start("prefix")
  assert.deepEqual(live.partialEdit("prefix", "hello"), { full: "prefix hello", append: " hello" })
  assert.deepEqual(live.partialEdit("prefix hello", "hello world"), { full: "prefix hello world", append: " world" })
  assert.deepEqual(live.partialEdit("prefix hello world", "hello there world"), { full: "prefix hello there world" })
})
