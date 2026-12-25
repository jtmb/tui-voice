import { mock, test } from "node:test"
import assert from "node:assert/strict"
import { classifyLiveTurn, LIVE_SPEECH_CUES, LiveConversationController, liveTurnText, speechText, type LiveDependencies, type LivePhase } from "../live_controller.ts"
import { cleanTranscript } from "../src/live_dictation.ts"

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const settled = () => new Promise<void>(resolve => setImmediate(resolve))

async function within<T>(promise: Promise<T>, ms = 2000): Promise<T> {
  // Production timers deliberately don't keep the app open. The test runner
  // still needs one referenced deadline while a fake request never answers.
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("timed out")), ms)
    })])
  } finally { if (timer) clearTimeout(timer) }
}

function fixture(overrides: Partial<LiveDependencies> = {}, options: { admissionTimeoutMs?: number; holdPollMs?: number } = {}) {
  const prompts: string[] = []
  const spoken: string[] = []
  const restored: string[] = []
  const errors: Error[] = []
  const states: LivePhase[] = []
  let stops = 0
  const controller = new LiveConversationController({
    prompt: async text => { prompts.push(text) },
    speak: async text => { spoken.push(text) },
    stopSpeech: () => { stops++ },
    onUnsent: text => restored.push(text),
    onError: error => errors.push(error),
    onState: state => states.push(state),
    ...overrides,
  }, options)
  let sequence = 0
  return { controller, prompts, spoken, restored, errors, states,
    stops: () => stops,
    identity: () => ({sequence: ++sequence}),
    start: (id: number) => controller.capture({event: "speech_start", turn_id: id}),
    end: (id: number) => controller.capture({event: "speech_end", turn_id: id}),
    turn: (id: number, text: string) => controller.capture({event: "turn", turn_id: id, text}),
    step: (id: string) => controller.stepStarted({assistantMessageID: id, sequence: ++sequence}),
    delta: (id: string, delta: string, ordinal = 0) =>
      controller.textDelta({assistantMessageID: id, ordinal, delta, sequence: ++sequence}),
    final: (id: string, text: string, ordinal = 0) =>
      controller.textEnded({assistantMessageID: id, ordinal, text, sequence: ++sequence}),
  }
}

test("live turns submit once and speech begins before the completed response", async () => {
  const f = fixture()
  f.start(1)
  f.end(1)
  f.turn(1, "What changed?")
  await settled()
  assert.deepEqual(f.prompts, ["What changed?"])
  f.step("answer-1")
  f.delta("answer-1", "The first change is ready. ")
  await settled()
  assert.deepEqual(f.spoken, ["The first change is ready."])
  f.delta("answer-1", "And this is the last word")
  f.final("answer-1", "The first change is ready. And this is the last word")
  f.final("answer-1", "The first change is ready. And this is the last word")
  f.turn(1, "What changed?")
  f.controller.executionEnded(f.identity())
  await settled()
  assert.deepEqual(f.spoken, ["The first change is ready.", "And this is the last word."])
  assert.deepEqual(f.prompts, ["What changed?"])
  assert.equal(f.states.at(-1), "listening")
  await f.controller.stop()
})

test("delayed ASR cannot submit an earlier phrase while a newer utterance is still being spoken", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.start(2)
  f.turn(1, "Use the blue")
  await settled()
  assert.deepEqual(f.prompts, [])
  f.end(2); f.turn(2, "button, please.")
  await settled()
  assert.deepEqual(f.prompts, ["Use the blue button, please."])
  await f.controller.stop()
})

test("out of order final transcripts preserve input order and empty turns do not send", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.start(2); f.end(2)
  f.turn(2, "second")
  await settled()
  assert.deepEqual(f.prompts, [])
  f.turn(1, "first")
  await settled()
  assert.deepEqual(f.prompts, ["first second"])
  f.start(3); f.end(3); f.turn(3, "")
  await settled()
  assert.deepEqual(f.prompts, ["first second"])
  await f.controller.stop()
})

test("known-marker-only final turns never become model requests or restored draft words", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "[BLANK_AUDIO]")
  await settled()
  f.start(2); f.end(2); f.turn(2, "[MUSIC PLAYING]")
  await settled()
  f.start(3); f.end(3); f.turn(3, "[BLANK_AUDIO")
  await settled()
  assert.deepEqual(f.prompts, [])
  await f.controller.stop()
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(f.restored, [])
})

test("a known-marker-only final which arrives before OFF never returns to the draft", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "[BLANK_AUDIO]")
  await f.controller.stop()
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(f.restored, [])
})

test("an unknown annotation mixed with a known marker is unsent, not dropped", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "(see the note) [BLANK_AUDIO]")
  await settled()
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(f.restored, ["(see the note)"])
  await f.controller.stop()
  assert.deepEqual(f.restored, ["(see the note)"])
})

test("a real live phrase prompts once and submits its cleanTranscript text", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "please open (whooshing) the file")
  await settled()
  assert.deepEqual(f.prompts, ["please open (whooshing) the file"])
  // A duplicate final for the handled turn cannot submit the same speech twice.
  f.turn(1, "please open (whooshing) the file")
  await settled()
  assert.deepEqual(f.prompts, ["please open (whooshing) the file"])
  await f.controller.stop()
  assert.deepEqual(f.restored, [])
})

test("ordinary parenthetical speech inside a real phrase is submitted verbatim", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "he said (see the note) to us")
  await settled()
  assert.deepEqual(f.prompts, ["he said (see the note) to us"])
  await f.controller.stop()
})

test("a recognized unclosed marker is stripped from a mixed Live final before admission", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "hello [BLANK_AUDIO")
  await settled()
  f.step("m1"); f.controller.executionEnded(f.identity())
  f.start(2); f.end(2); f.turn(2, "open the file (keyboard clicking")
  await settled()
  assert.deepEqual(f.prompts, ["hello", "open the file"])
  assert.deepEqual(f.restored, [])
  // The shared final filter and ambiguous spoken parentheses keep their policy.
  assert.equal(cleanTranscript("hello [BLANK_AUDIO"), "hello [BLANK_AUDIO")
  assert.equal(liveTurnText("hello (see the note"), "hello (see the note")
  assert.equal(liveTurnText("hello (quietly [BLANK_AUDIO"), "hello (quietly [BLANK_AUDIO")
  await f.controller.stop()
})

test("a lone annotation is preserved as unsent words and never submitted", async () => {
  const f = fixture()
  const lone = [
    "(buzzing)",
    "(whooshing)",
    "(see the note)",
    "[door (slams)]",
    "(he said [quietly])",
    "(buzzing",
  ]
  for (let i = 0; i < lone.length; i++) {
    f.start(i + 1); f.end(i + 1); f.turn(i + 1, lone[i])
    await settled()
  }
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(f.restored, lone)
  await f.controller.stop()
  assert.deepEqual(f.restored, lone)
})

test("a lone annotation followed by a real turn prompts only the real turn", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "(buzzing)")
  await settled()
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(f.restored, ["(buzzing)"])
  f.start(2); f.end(2); f.turn(2, "please open the file")
  await settled()
  assert.deepEqual(f.prompts, ["please open the file"])
  assert.deepEqual(f.restored, ["(buzzing)"])
  await f.controller.stop()
  assert.deepEqual(f.restored, ["(buzzing)"])
})

test("function-call parentheses are not annotations", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "open f(x) now")
  await settled()
  assert.deepEqual(f.prompts, ["open f(x) now"])
  await f.controller.stop()
})

test("OFF restores a pending real turn with its parenthetical verbatim", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "he said (see the note) to us")
  await f.controller.stop()
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(f.restored, ["he said (see the note) to us"])
})

test("a marker-only turn does not suppress a neighboring real turn", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.start(2); f.end(2)
  f.turn(2, "[BLANK_AUDIO]")
  await settled()
  assert.deepEqual(f.prompts, [])
  f.turn(1, "please open the file")
  await settled()
  assert.deepEqual(f.prompts, ["please open the file"])
  await f.controller.stop()
  assert.deepEqual(f.restored, [])
})

test("a repeated final for the same lone annotation restores it once", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "(buzzing)")
  await settled()
  f.turn(1, "(buzzing)")
  await settled()
  assert.deepEqual(f.restored, ["(buzzing)"])
  await f.controller.stop()
  assert.deepEqual(f.restored, ["(buzzing)"])
})

test("a repeated overflow final restores its words once", async () => {
  const f = fixture()
  for (let i = 1; i <= 32; i++) f.start(i)
  f.turn(33, "(buzzing)")
  await settled()
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(f.restored, ["(buzzing)"])
  f.turn(33, "(buzzing)")
  await settled()
  assert.deepEqual(f.restored, ["(buzzing)"])
})

test("overflow leaves earlier pending finals recoverable exactly once after the queue shrinks", async () => {
  const f = fixture()
  for (let i = 1; i <= 32; i++) { f.start(i); f.end(i) }
  f.start(33)
  f.turn(33, "overflow words")
  f.turn(2, "second pending words")
  f.turn(1, "first pending words")
  f.turn(1, "first pending words")
  f.turn(33, "overflow words")
  await f.controller.stop()
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(f.restored, ["overflow words", "first pending words second pending words"])
  assert.equal(f.errors.length, 1)
  assert.match(f.errors[0].message, /recognition fell behind/)
})

test("the shared W2 marker vocabulary is unchanged by the Live turn cleaner", async () => {
  const f = fixture()
  assert.equal(cleanTranscript("(keyboard clicking)"), "")
  assert.equal(cleanTranscript("he said (see the note) to us"), "he said (see the note) to us")
  assert.equal(liveTurnText("please open [whooshing] the file"), "please open [whooshing] the file")
  assert.equal(liveTurnText("(whooshing) [BLANK_AUDIO]"), "")
  assert.equal(liveTurnText("(see the note)"), "")
  assert.equal(liveTurnText("(music)"), "")
  assert.equal(liveTurnText("[door (slams)]"), "")
  assert.equal(liveTurnText("[BLANK_AUDIO"), "")
  assert.equal(liveTurnText("hello [BLANK_AUDIO]"), "hello")
  assert.equal(liveTurnText("hello (see the note)"), "hello (see the note)")
  assert.deepEqual(classifyLiveTurn("(buzzing)"), {kind: "unsent", text: "(buzzing)"})
  assert.deepEqual(classifyLiveTurn("(whooshing) [BLANK_AUDIO]"), {kind: "unsent", text: "(whooshing)"})
  assert.deepEqual(classifyLiveTurn("[door (slams)]"), {kind: "unsent", text: "[door (slams)]"})
  assert.deepEqual(classifyLiveTurn("[BLANK_AUDIO"), {kind: "drop"})
  assert.deepEqual(classifyLiveTurn("(see the note) [BLANK_AUDIO]"), {kind: "unsent", text: "(see the note)"})
  assert.deepEqual(classifyLiveTurn("(see the note)"), {kind: "unsent", text: "(see the note)"})
  f.start(1); f.end(1); f.turn(1, "please open the file")
  await settled()
  assert.deepEqual(f.prompts, ["please open the file"])
  await f.controller.stop()
})

test("barge in silences current and queued audio and the rest of the reply, never cancels the work, and queues the words", async () => {
  const played: string[] = []
  // Leave the first phrase playing so the second must be queued.
  const hold = deferred()
  let release!: () => void
  const g = fixture({
    speak: async text => { played.push(text); if (text === "First.") { release = () => hold.resolve(); await hold.promise } },
    stopSpeech: () => release?.(),
  })
  g.start(1); g.end(1); g.turn(1, "Start")
  await settled()
  g.step("old")
  g.delta("old", "First. Second queued.")
  assert.deepEqual(played, ["First."])
  g.start(2)
  g.delta("old", " Stale after interrupt.")
  g.final("old", "First. Second queued. Stale after interrupt.")
  g.end(2); g.turn(2, "Actually, stop and explain that")
  await settled()
  // Owner decision 2026-12-05 ("Stop voice, queue words"): the work is not
  // cancelled, the words wait for the reply, and nothing more is spoken from it.
  assert.deepEqual(g.prompts, ["Start"])
  assert.deepEqual(played, ["First."])
  g.delta("old", " More from the same reply. ")
  await settled()
  assert.deepEqual(played, ["First."], "the rest of a silenced reply stays silent")
  g.controller.executionEnded(g.identity())
  await settled()
  assert.deepEqual(g.prompts, ["Start", "Actually, stop and explain that"])
  g.step("new")
  // The space that follows a full stop arrives with the next token; only then
  // is "response." known not to be the start of "response.json" (2026-12-04).
  g.delta("new", "New response. ")
  await settled()
  assert.deepEqual(played, ["First.", "New response."])
  await g.controller.stop()
})

test("OFF while admission is in flight waits for the acknowledgement and never sends late ASR", async () => {
  const admission = deferred()
  const actions: string[] = []
  const f = fixture({
    prompt: async text => { actions.push(`prompt:${text}`); await admission.promise; actions.push("admitted") },
  })
  f.start(1); f.end(1); f.turn(1, "Already submitting")
  await settled()
  f.start(2)
  const stopped = f.controller.stop()
  f.end(2); f.turn(2, "Keep these words in my draft")
  assert.deepEqual(actions, ["prompt:Already submitting"])
  assert.deepEqual(f.restored, ["Keep these words in my draft"])
  admission.resolve()
  await stopped
  f.step("late")
  f.delta("late", "Should not play.")
  assert.deepEqual(actions, ["prompt:Already submitting", "admitted"])
  assert.deepEqual(f.spoken, [])
})

test("switching OFF before the scheduled submission recovers finalized words without sending", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "Do not send this")
  await f.controller.stop()
  assert.deepEqual(f.prompts, [])
  assert.deepEqual(f.restored, ["Do not send this"])
  f.turn(1, "Do not send this")
  assert.equal(f.restored.length, 1)
})

test("mute discards audio and unmute does not replay a stale speech backlog", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "Explain")
  await settled()
  f.step("reply")
  f.controller.setMuted(true)
  f.delta("reply", "Do not speak this. A muted partial")
  f.controller.setMuted(false)
  f.delta("reply", " sentence ends. This is fresh.")
  f.final("reply", "Do not speak this. A muted partial sentence ends. This is fresh.")
  await settled()
  assert.deepEqual(f.spoken, ["This is fresh."])
  assert.equal(f.prompts.length, 1)
  await f.controller.stop()
})

test("Markdown fences and URL targets are not spoken, including fences split over deltas", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "Show code")
  await settled()
  f.step("reply")
  f.delta("reply", "Before.\n``")
  f.delta("reply", "`python\nprint('secret code.')\n``")
  f.delta("reply", "`\nSee [the docs](https://example.test/path). After")
  f.final("reply", "Before.\n```python\nprint('secret code.')\n```\nSee [the docs](https://example.test/path). After")
  await settled()
  // Owner decision 2026-12-04: a skipped code block is announced with one cue.
  // The first sentence goes alone (nothing else was ready); what was waiting then goes together.
  assert.equal(f.spoken[0], "Before.")
  assert.equal(f.spoken.join(" "), "Before. Code skipped. See the docs. After.")
  assert.ok(!f.spoken.join(" ").includes("secret"))
  await f.controller.stop()
})

test("spoken summary: tables and bare file lists become one cue each; prose and prose lists are read", () => {
  const reply = [
    "Here is the summary.",
    "| File | Change |",
    "| --- | --- |",
    "| a.ts | fixed |",
    "",
    "Files touched:",
    "- `src/main.ts`",
    "- src/gui_renderer.tsx:120",
    "- plugins/tui-voice-gui/live_mode.ts",
    "",
    "Next steps:",
    "- Run the tests again.",
    "- Then ship it.",
  ].join("\n")
  assert.equal(speechText(reply, true),
    "Here is the summary. Table skipped. Files touched: File list skipped. Next steps: Run the tests again. Then ship it.")
  assert.ok(!speechText(reply, true).includes("fixed"))
})

test("spoken summary: nothing but code leaves only the cue, and an empty reply stays silent", () => {
  assert.equal(speechText("```ts\nconst x = 1\n```", true), LIVE_SPEECH_CUES.code)
  assert.equal(speechText("", true), "")
})

test("spoken summary is prefix-stable while every kind of block streams in", () => {
  const reply = "Intro line.\n| a | b |\n| - | - |\n| 1 | 2 |\nThen:\n- src/x.ts\n- src/y.ts\n- Read this one.\n```sh\nrm -rf x\n```\nDone."
  let previous = ""
  for (let end = 1; end <= reply.length; end++) {
    const partial = speechText(reply.slice(0, end), false)
    assert.ok(partial.startsWith(previous), `revised at ${end}: ${JSON.stringify(previous)} -> ${JSON.stringify(partial)}`)
    previous = partial
  }
  assert.ok(speechText(reply, true).startsWith(previous))
  assert.equal(speechText(reply, true),
    "Intro line. Table skipped. Then: File list skipped. Read this one. Code skipped. Done.")
})

// Review 2026-12-04 counterexamples: each must produce a cue and never the code.
const REVIEW_CASES: [string, string, string][] = [
  ["four-backtick fence with an inner triple-backtick example",
    "Look:\n````md\n```js\nsecretCall()\n```\nstillSecret()\n````\nAfter.",
    "Look: Code skipped. After."],
  ["indented code after a blank line",
    "Run this:\n\n    npm run secretBuild\n    node secretTool.js\n\nDone.",
    "Run this: Code skipped. Done."],
  ["unfenced unified diff",
    "Patch:\ndiff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-oldSecret()\n+newSecret()\n\nApplied.",
    "Patch: Code skipped. Applied."],
  ["table without leading pipes (header and rows skipped)",
    "Results:\nSecretFile | SecretStatus\n--- | ---\nsecret.ts | hidden\nother.ts | hidden\nThat is all.",
    "Results: Table skipped. That is all."],
  ["fenced code inside a block quote",
    "Quoted:\n> ```py\n> secretQuoted()\n> ```\n> Back to prose.\nEnd.",
    "Quoted: Code skipped. Back to prose. End."],
  ["a URL that streams in after a sentence",
    "Intro. See http://secret.example/path for more. Done.\nNext line.",
    "Intro. See for more. Done. Next line."],
  ["a fenced block that is a list item's content",
    "Steps:\n- ~~~js\n  secretCall()\n  ~~~\n- Then run it.\nDone.",
    "Steps: Code skipped. Then run it. Done."],
  ["a word that becomes a domain after its full stop (never 'Try example.' then retracted)",
    "Try example.com now. Then rest.\nOk.",
    "Try example.com now. Then rest. Ok."],
  ["a fence marker indented four spaces inside top-level code is code, not a closer",
    "Code:\n```\nsecretOne()\n    ```\nsecretTwo()\n```\nAfter.",
    "Code: Code skipped. After."],
  ["an indented top-level opener: a four-space marker inside is still code",
    "Text:\n  ~~~text\n    ~~~\nsecretCall()\n  ~~~\nAfter.",
    "Text: Code skipped. After."],
  ["a fence opened by nested list markers closes under the inner item's content",
    "- - ~~~js\n    secretCall()\n    ~~~\n\nAfter.",
    "Code skipped. After."],
  ["a fence in a quote inside a list item",
    "- > ~~~js\n  > secretCall()\n  > ~~~\n\nAfter.",
    "Code skipped. After."],
  ["a fence in a nested quote inside a list item",
    "- > > ~~~\n  > > secretCall()\n  > > ~~~\nAfter.",
    "Code skipped. After."],
  ["a fence in a quoted list item ends when the next item starts",
    "> - ~~~\n>   secretCall()\n> - Next item.",
    "Code skipped. Next item."],
  ["an ATX heading closes the paragraph: the indented line after it is code",
    "# Heading\n    secretCall()\n\nAfter.",
    "Heading. Code skipped. After."],
  ["a quote opened under a paragraph starts empty: indented code inside it is code",
    "Intro.\n>     secretCall()\n\nAfter.",
    "Intro. Code skipped. After."],
  ["a tab after a quote marker counts to the next tab stop: the fence inside is code",
    ">\t````\n> secretCall()\n> ````\nAfter.",
    "Code skipped. After."],
  ["a thematic break inside a list item closes the paragraph",
    "+ ***\n      secretCall()\n\nAfter.",
    "Code skipped. After."],
  ["an HTML block has no lazy continuation: the indented line after its quote is code",
    "> <div>\n>   text\n    secretCall()\n\nAfter.",
    "Code skipped. After."],
  ["a fence marker inside an HTML comment opens nothing; the real fence after it is code",
    "<!--\n~~~\n-->\n\n~~~\nsecretCall()\n~~~\nAfter.",
    "Code skipped. After."],
  ["a raw HTML block ends at its closing tag; the fence after it is code",
    "<pre>\n~~~\n</pre>\n~~~\nsecretCall()\n~~~\nAfter.",
    "Code skipped. After."],
  ["a lone tag cannot interrupt a paragraph, so the fence after it is code",
    "Para\n<span>\n~~~\nsecretCall()\n~~~\nAfter.",
    "Para <span. Code skipped. After."],
  ["a backtick in a backtick fence's info string makes it text; the real fence after it is code",
    "```js`x\n````\nsecretCall()\n````\nAfter.",
    "Code skipped. After."],
  ["a paragraph of only link definitions has no heading text: `===` under it is paragraph text",
    "[ref]: /url\n===\n2. ~~~\n   ~~~\n   secretCall()\n   ~~~\nAfter.",
    "===. Code skipped. After."],
  ["an unbalanced parenthesis makes a bare destination invalid: the line is heading text",
    "[ref]: /url(\n===\n    secretCall()\n\nAfter.",
    "[ref]: /url(. Code skipped. After."],
  ["balanced and escaped parentheses keep a definition valid",
    "[a]: /u(r)l\n[b]: /u\\(rl\n===\n2. ~~~\n   ~~~\n   secretCall()\n   ~~~\nAfter.",
    "===. Code skipped. After."],
  ["a space then a tab is four columns: the unfinished line is indented code while it streams",
    " \tsecretCall(); // Do not read. \n\nAfter.",
    "Code skipped. After."],
  ["an indented continuation line is still a definition (paragraph lines lose their indentation)",
    "[a]: /one\n    [b]: /two\n===\n2. ~~~\n   ~~~\n   secretCall()\n   ~~~\nAfter.",
    "===. Code skipped. After."],
  ["a destination on the next line is never spoken while it streams",
    "[ref]:\n/url \"Use it. Then exit\"\nAfter.",
    "[ref]: After."],
  ["a definition's title is never spoken while it streams",
    "[ref]: /url \"Use it. Then exit\"\nAfter.",
    "After."],
  ["a link definition whose title spans lines is still only a definition",
    "[ref]: /url\n'title\nmore'\n===\n2. ~~~\n   ~~~\n   secretCall()\n   ~~~\nAfter.",
    "'title. ===. Code skipped. After."],
  ["a diff-looking line is still paragraph text to Markdown: `2.` cannot interrupt it",
    "@@ hunk @@\n2. ~~~\n   ~~~\n   secretCall()\n   ~~~\nAfter.",
    "Code skipped. After."],
  ["a table header and its delimiter row keep Markdown's paragraph state",
    "| a | b |\n| --- | --- |\n2. ~~~\n   ~~~\n   secretCall()\n   ~~~\nAfter.",
    "Table skipped. Code skipped. After."],
  ["a line of only a non-breaking space is not blank: it ends the list item and its fence",
    "- ~~~\n \n  ~~~\n  secretCall()\n  ~~~\nAfter.",
    "Code skipped. After."],
  ["only spaces or tabs may follow a closer: a non-breaking space does not close",
    "~~~text\n~~~ \nsecretCall()\n~~~\nAfter.",
    "Code skipped. After."],
  ["an ATX heading interrupts the paragraph of a list item: it is not a lazy line",
    "- Item text\n## Heading\n    secretCall()\n\nAfter.",
    "Item text. Heading. Code skipped. After."],
  ["a list item opened under a paragraph starts empty: indented code inside it is code",
    "Intro.\n- item\n\n      secretCall()\n\nAfter.",
    "Intro. item. Code skipped. After."],
  ["a `- ` under a paragraph is a heading underline; the indented line after it is code",
    "Title\n- \n      secretCall()\n\nAfter.",
    "Title. Code skipped. After."],
  ["an empty sibling item: its indented content is code",
    "- Item\n- \n      secretCall()\n\nAfter.",
    "Item. Code skipped. After."],
  ["a pipe row indented four spaces is indented code, not a table",
    "    | a | b |\n    secretCall()\n\nAfter.",
    "Code skipped. After."],
  ["a fence marker that `marked` accepts as a fence is skipped (lenient reading)",
    "Para\n\t~~~\nsecretCall()\n~~~\nAfter.",
    "Para. Code skipped."],
  ["a numbered pipe line is spoken without its marker while streaming too",
    "Intro.\n1. | a | b |\nAfter.",
    "Intro. | a | b | After."],
  ["a quote marker inside a fence is code, not a closer",
    "~~~sh\n> ~~~\nsecretCall()\n~~~\nAfter.",
    "Code skipped. After."],
  ["a list marker inside a fence is code, not a closer",
    "~~~\n- ~~~\nsecretCall()\n~~~\nAfter.",
    "Code skipped. After."],
  ["a quote line that leaves the list item ends the fence; its marker opens new code",
    "- Item\n  > ~~~\n  > a()\n> ~~~\n> secretCall()",
    "Item. Code skipped."],
  ["a fence ends with its quote; a bare marker after it opens new code",
    "> ~~~\n> a()\n~~~\nsecretCall()",
    "Code skipped."],
  ["a fence ends with its list item; a bare marker after it opens new code",
    "- ~~~\n  a()\n~~~\nsecretCall()",
    "Code skipped."],
  ["a fence under a nested item of a numbered list",
    "1. Step one:\n   - sub item\n     ~~~\n     secretCall()\n     ~~~\nAfter.",
    "Step one: sub item. Code skipped. After."],
  ["a marker four spaces past its nested block is not a fence",
    "- item\n\n      ~~~\n  Words.",
    "item. Code skipped. Words."],
  ["a bracketed label that becomes a link after `?]`",
    "See [Read?](https://secret.example/x) now.\nOk.",
    "See Read? now. Ok."],
  ["a sentence before a pipe-less table header stays spoken",
    "Note. SecretCol | SecretOther\n:-- | --:\nsecret | row\nAfter.",
    "Note. Table skipped. After."],
  ["bare file names in a list",
    "Touched:\n- README.md\n- `package.json`\n- docs/SETTINGS.md:12\nEnd.",
    "Touched: File list skipped. End."],
  ["tilde fence unterminated at the end",
    "Here:\n~~~\nsecretTilde()",
    "Here: Code skipped."],
  ["indented continuation of a list item stays prose",
    "- First point\n    continues here.\n- Second point.",
    "First point continues here. Second point."],
]

for (const [name, reply, expected] of REVIEW_CASES) {
  test(`spoken summary: ${name}`, () => {
    assert.equal(speechText(reply, true), expected)
    assert.ok(!/secret/i.test(speechText(reply, true)), "skipped content is never spoken")
    // Streaming: every prefix only ever extends the previous output.
    let previous = ""
    for (let end = 1; end <= reply.length; end++) {
      const partial = speechText(reply.slice(0, end), false)
      assert.ok(partial.startsWith(previous), `${name}: revised at ${end}: ${JSON.stringify(previous)} -> ${JSON.stringify(partial)}`)
      assert.ok(!/secret/i.test(partial), `${name}: leaked at ${end}`)
      previous = partial
    }
    assert.ok(expected.startsWith(previous))
  })
}

test("spoken summary: a link label over 999 source characters (escapes included) is not a definition", () => {
  // CommonMark rejects the definition, so `===` makes a heading and the
  // indented line after it is code.
  const reply = "[" + "a".repeat(998) + "\\[]: /url\n===\n    secretCall()\n\nAfter."
  const spoken = speechText(reply, true)
  assert.ok(!/secret/.test(spoken), spoken.slice(-80))
  assert.ok(spoken.endsWith("Code skipped. After."), spoken.slice(-80))
  let previous = ""
  for (let end = 1; end <= reply.length; end++) {
    const partial = speechText(reply.slice(0, end), false)
    assert.ok(partial.startsWith(previous), `revised at ${end}`)
    assert.ok(!/secret/.test(partial), `leaked at ${end}`)
    previous = partial
  }
  // 999 characters exactly is still a definition: nothing of it is spoken.
  const valid = "[" + "a".repeat(997) + "\\[]: /url\n===\n2. ~~~\n   ~~~\n   secretCall()\n   ~~~\nAfter."
  assert.equal(speechText(valid, true), "===. Code skipped. After.")
})

test("spoken summary: random nested quotes, lists and fences stream prefix-stably and never speak a fenced line", () => {
  // Deterministic random documents from the constructs the review rounds
  // covered. Every streaming prefix must only extend the previous one, and a
  // line inside a fence that every reading agrees on is never spoken.
  let seed = 20261204
  const random = () => {
    seed = (seed + 0x6d2b79f5) >>> 0
    let t = seed
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const pick = <T,>(list: T[]) => list[Math.floor(random() * list.length)]
  const prefixes = ["", "", "> ", "> > ", "- ", "  ", "    ", "1. ", "- > ", "  > ", "> - ", "- - ", "\t"]
  const bodies = ["~~~", "```", "~~~js", "Prose words.", "", "- item", ">", "| a | b |", "plain()"]
  for (let doc = 0; doc < 300; doc++) {
    const lines = Array.from({ length: 2 + Math.floor(random() * 6) }, () => pick(prefixes) + pick(bodies))
    const reply = lines.join("\n")
    let previous = ""
    for (let end = 1; end <= reply.length; end++) {
      const partial = speechText(reply.slice(0, end), false)
      assert.ok(partial.startsWith(previous), `revised at ${end} of ${JSON.stringify(reply)}`)
      previous = partial
    }
    assert.ok(speechText(reply, true).startsWith(previous), `final revised ${JSON.stringify(reply)}`)
    // A plain top-level fence around a secret is always skipped, whatever precedes it.
    const fenced = `${reply}\n\n~~~\nsecretCall()\n~~~\n\nAfter.`
    if (!/(^|\n)[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+[ \t>]*)*(`{3,}|~{3,})/.test(reply)) {
      assert.ok(!/secret/.test(speechText(fenced, true)), `leaked in ${JSON.stringify(fenced)}`)
    }
  }
})

test("spoken summary: a partial word or URL is never spoken and then retracted", () => {
  assert.equal(speechText("Intro. http", false), "Intro.")
  assert.equal(speechText("Intro. http://x", false), "Intro.")
  assert.equal(speechText("Intro. http://x more. ", false), "Intro. more.")
  assert.equal(speechText("A line with a | pipe", false), "")
  assert.equal(speechText("A line with a | pipe\nand prose after.\n", false), "A line with a | pipe and prose after.")
})

test("spoken summary: a digit that may start a numbered item is held, never spoken then retracted", () => {
  assert.equal(speechText("Intro.\n1", false), "Intro.")
  assert.equal(speechText("Intro.\n1.", false), "Intro.")
  assert.equal(speechText("Intro.\n1. Item one\n", false), "Intro. Item one")
  assert.equal(speechText("Intro.\n1", true), "Intro. 1.")
})

test("spoken summary: headings and list items end like spoken sentences; a wrapped paragraph does not", () => {
  const reply = "## Summary\nThe fix is in\nand it works\n\n- Faster start\n- Clearer pauses\n\nAll good"
  assert.equal(speechText(reply, true),
    "Summary. The fix is in and it works. Faster start. Clearer pauses. All good.")
  // Owner report 2026-12-07: without these endings the voice ran a heading
  // and a list into one flat sentence.
  assert.equal(speechText("Here is what changed:\n- One", true), "Here is what changed: One.")
  // While streaming, every earlier output is a prefix of every later one:
  // a mark is only ever appended where a block has ended.
  let previous = ""
  for (let end = 1; end <= reply.length; end++) {
    const now = speechText(reply.slice(0, end), end === reply.length)
    assert.ok(now.startsWith(previous), `${JSON.stringify(previous)} -> ${JSON.stringify(now)}`)
    previous = now
  }
})

test("a long `===` line is held until decided; the Setext heading and the next sentence are both spoken", async () => {
  // Review 2026-12-07: a 370-character unfinished `===` line was spoken as
  // prose, then became a Setext underline, and the next sentence was skipped.
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "Explain")
  await settled()
  f.step("reply")
  const first = "Heading\n" + "=".repeat(370) + " "
  f.delta("reply", first)
  await settled()
  assert.ok(f.spoken.every(call => !call.includes("=")), "an undecided underline is never spoken")
  f.delta("reply", "\nDetails are ready.\n")
  f.final("reply", `${first}\nDetails are ready.\n`)
  f.controller.executionEnded(f.identity())
  await settled()
  const said = f.spoken.join(" ")
  assert.ok(!said.includes("="), said)
  assert.match(said, /Heading\. Details are ready\./)
  await f.controller.stop()
})

test("controller speech for the review counterexamples never contains skipped content", async () => {
  for (const [name, reply, expected] of REVIEW_CASES) {
    const f = fixture()
    f.start(1); f.end(1); f.turn(1, "Go")
    await settled()
    f.step("r")
    for (let i = 0; i < reply.length; i += 3) f.delta("r", reply.slice(i, i + 3))
    f.final("r", reply)
    f.controller.executionEnded(f.identity())
    await settled()
    const spoken = f.spoken.join(" ")
    assert.ok(!/secret/i.test(spoken), `${name}: ${spoken}`)
    // What the speaker actually received, phrase by phrase, is exactly the summary.
    assert.equal(spoken, expected, name)
    await f.controller.stop()
  }
})

test("streamed reply speaks each cue once and never the skipped content", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "What changed?")
  await settled()
  f.step("reply")
  const reply = "I changed two files.\n- src/a.ts\n- src/b.ts\n| x | y |\n| 1 | 2 |\nAll tests pass."
  for (const char of reply) f.delta("reply", char)
  f.final("reply", reply)
  f.controller.executionEnded(f.identity())
  await settled()
  assert.equal(f.spoken[0], "I changed two files.")
  assert.equal(f.spoken.join(" "), "I changed two files. File list skipped. Table skipped. All tests pass.")
  await f.controller.stop()
})

test("long punctuation-free responses stream bounded phrases and preserve the final word", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "Explain")
  await settled()
  f.step("reply")
  const text = Array.from({length: 85}, (_, i) => `word${i}`).join(" ")
  f.delta("reply", text)
  await settled()
  assert.ok(f.spoken.length >= 2)
  f.final("reply", text)
  await settled()
  // The finished reply's last line gets a spoken ending; no word is lost.
  assert.equal(f.spoken.join(" "), `${text}.`)
  assert.ok(f.spoken.every(call => call.length <= 700), "one call stays inside the batch cap")
  await f.controller.stop()
})

test("admission failure recovers user words and prevents automatic retries", async () => {
  let attempts = 0
  const f = fixture({prompt: async () => { attempts++; throw new Error("Local model unavailable") }})
  f.start(1); f.end(1); f.turn(1, "Keep my question")
  await settled()
  assert.equal(attempts, 1)
  assert.deepEqual(f.restored, ["Keep my question"])
  assert.match(f.errors[0].message, /Local model unavailable/)
  assert.equal(f.states.at(-1), "error")
  f.start(2); f.end(2); f.turn(2, "Also keep this")
  await settled()
  assert.equal(attempts, 1)
  assert.deepEqual(f.restored, ["Keep my question", "Also keep this"])
})

test("words spoken while the model works wait for it: no interrupt, no loss, sent when it finishes", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "First question")
  await settled()
  f.start(2); f.end(2); f.turn(2, "Second question")
  await settled()
  assert.deepEqual(f.prompts, ["First question"], "the second turn is held")
  assert.deepEqual(f.restored, [])
  assert.deepEqual(f.errors, [])
  f.step("m1")
  f.controller.executionEnded(f.identity())
  await settled()
  assert.deepEqual(f.prompts, ["First question", "Second question"])
  await f.controller.stop()
})

// ---- Reviewer round 1 on "Stop voice, queue words" (2026-12-05) -----------
/** Run a test with the poll interval on Node's mock clock: every tick is explicit. */
async function withPollClock(body: (tick: (times?: number) => Promise<void>) => Promise<void>) {
  mock.timers.enable({ apis: ["setInterval"] })
  try { await body(async (times = 1) => { for (let i = 0; i < times; i++) { mock.timers.tick(5); await settled() } }) }
  finally { mock.timers.reset() }
}

test("a full queue of held turns stops Live and keeps every word, but never cancels the running reply", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "Run the long job")
  await settled()
  f.step("m1")
  assert.deepEqual(f.prompts, ["Run the long job"])
  // 32 held turns fill the queue; the 33rd must not cancel the work.
  for (let id = 2; id <= 34; id++) { f.start(id); f.end(id); f.turn(id, `word ${id}`) }
  await settled()
  assert.match(f.errors[0]?.message ?? "", /Too many spoken turns are waiting/)
  assert.match(f.errors[0].message, /not cancelled/)
  const kept = f.restored.join(" ")
  for (const id of [2, 17, 33, 34]) assert.match(kept, new RegExp(`word ${id}\\b`), `word ${id} was kept`)
  assert.deepEqual(f.prompts, ["Run the long job"])
})

test("a reply too long to speak, or speech that falls behind, stops Live without cancelling the work", async () => {
  const long = fixture()
  long.start(1); long.end(1); long.turn(1, "Go")
  await settled()
  long.step("m1")
  long.delta("m1", "x ".repeat(33000))
  await settled()
  assert.match(long.errors[0]?.message ?? "", /too long/)
})

test("words spoken while the chat runs a reply Live did not send wait for it, then go", async () => {
  let busy = true
  const f = fixture({chatBusy: () => busy})
  f.start(1); f.end(1); f.turn(1, "Did the tests pass?")
  await settled()
  assert.deepEqual(f.prompts, [], "a typed reply is running: nothing may steer it")
  busy = false
  f.controller.executionEnded({...f.identity(), outcome: "succeeded"})
  await settled()
  assert.deepEqual(f.prompts, ["Did the tests pass?"])
  await f.controller.stop()
})

test("only the chat's own Stop sends held words; any other interruption returns them to the message box", async () => {
  for (const [reason, sent] of [["user", true], ["shutdown", false], ["superseded", false], ["inactivity", false]] as const) {
    const f = fixture()
    f.start(1); f.end(1); f.turn(1, "First")
    await settled()
    f.step("m1")
    f.start(2); f.end(2); f.turn(2, "Second")
    await settled()
    f.controller.executionEnded({...f.identity(), outcome: "interrupted", reason})
    await settled()
    assert.deepEqual(f.prompts, sent ? ["First", "Second"] : ["First"], `reason ${reason}`)
    assert.deepEqual(f.restored, sent ? [] : ["Second"], `reason ${reason}`)
    await f.controller.stop()
  }
})

test("a typed reply interrupted for a non-user reason never sends held words either", async () => {
  for (const [reason, sent] of [["user", true], ["shutdown", false]] as const) {
    let busy = true
    const f = fixture({chatBusy: () => busy})
    f.start(1); f.end(1); f.turn(1, "Spoken while it runs")
    await settled()
    busy = false
    f.controller.executionEnded({...f.identity(), outcome: "interrupted", reason})
    await settled()
    assert.deepEqual(f.prompts, sent ? ["Spoken while it runs"] : [], `reason ${reason}`)
    assert.deepEqual(f.restored, sent ? [] : ["Spoken while it runs"], `reason ${reason}`)
    await f.controller.stop()
  }
})

test("a reply whose end notice was missed is reconciled by a confirmed idle chat, never by a deadline", async () => {
  await withPollClock(async tick => {
    let busy: boolean | undefined = false
    const f = fixture({chatBusy: () => busy}, {holdPollMs: 5})
    f.start(1); f.end(1); f.turn(1, "First")
    await settled()
    assert.deepEqual(f.prompts, ["First"])
    busy = true // the chat is now running Live's reply; its start notice is missed
    f.start(2); f.end(2); f.turn(2, "Second")
    await settled()
    // A healthy long reply: the chat stays running, so the words stay held for ever.
    await tick(500)
    assert.deepEqual(f.prompts, ["First"], "a running chat is never given a deadline")
    // One idle reading is not enough...
    busy = false
    await tick(1)
    busy = true
    await tick(10)
    assert.deepEqual(f.prompts, ["First"])
    // ...two in a row mean the end notice never came.
    busy = false
    await tick(2)
    assert.deepEqual(f.prompts, ["First", "Second"])
    await f.controller.stop()
  })
})

test("a status that cannot be read is never treated as idle by the hold watch", async () => {
  await withPollClock(async tick => {
    const f = fixture({chatBusy: () => undefined}, {holdPollMs: 5})
    f.start(1); f.end(1); f.turn(1, "First")
    await settled()
    f.step("m1")
    f.start(2); f.end(2); f.turn(2, "Second")
    await settled()
    await tick(200)
    assert.deepEqual(f.prompts, ["First"])
    await f.controller.stop()
    assert.deepEqual(f.restored, ["Second"])
  })
})

test("turning Live off while a spoken turn is held restores the held words", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "First question")
  await settled()
  f.start(2); f.end(2); f.turn(2, "Second question")
  await settled()
  assert.deepEqual(f.prompts, ["First question"])
  await f.controller.stop()
  assert.deepEqual(f.restored, ["Second question"], "held words return to the draft, never lost")
})

test("an uncertain dispatched admission is cancelled by its own id before OFF completes", async () => {
  const admission = deferred()
  const cancelled: string[] = []
  const f = fixture({
    prompt: () => admission.promise,
    newInboxID: () => "msg-own",
    cancelPending: async id => { cancelled.push(id); return "cancelled" },
  })
  f.start(1); f.end(1); f.turn(1, "Possibly admitted")
  await settled()
  const stopped = f.controller.stop()
  admission.reject(Object.assign(new Error("Acknowledgement lost"), {code: "admission-uncertain"}))
  await stopped
  assert.deepEqual(cancelled, ["msg-own"])
  assert.deepEqual(f.restored, ["Possibly admitted"], "returned to the draft exactly once")
})

// ---- Live never interrupts the chat (Reviewer round 3, 2026-12-05) -----------
type Cancel = "cancelled" | "gone" | "unknown"
/** A fixture whose turns carry minted ids, and whose inbox cancel is recorded. */
function tracked(overrides: Partial<LiveDependencies> = {}, options: { admissionTimeoutMs?: number; holdPollMs?: number } = {}) {
  const sent: { text: string; id?: string }[] = []
  const minted: string[] = []
  const cancelled: string[] = []
  const answer: { outcome: Cancel } = { outcome: "cancelled" }
  const f = fixture({
    prompt: async (text, promptOptions) => { sent.push({ text, ...(promptOptions?.id ? { id: promptOptions.id } : {}) }); return { id: promptOptions?.id } },
    newInboxID: () => { const id = `msg_own_${minted.length + 1}`; minted.push(id); return id },
    cancelPending: async id => { cancelled.push(id); return answer.outcome },
    ...overrides,
  }, options)
  const deliver = (id = minted.at(-1)!) => f.controller.inboxDelivered({ inboxID: id, ...f.identity() })
  return { f, sent, minted, cancelled, answer, deliver }
}

test("every spoken turn is sent as its own freshly minted message id", async () => {
  const t = tracked()
  t.f.start(1); t.f.end(1); t.f.turn(1, "First")
  await settled()
  t.deliver(); t.f.step("m1"); t.f.controller.executionEnded(t.f.identity())
  t.f.start(2); t.f.end(2); t.f.turn(2, "Second")
  await settled()
  assert.deepEqual(t.sent.map(item => item.text), ["First", "Second"])
  assert.deepEqual(t.sent.map(item => item.id), t.minted)
  assert.equal(new Set(t.minted).size, 2)
  await t.f.controller.stop()
})

test("events before Live's own message is delivered belong to someone else's reply", async () => {
  let busy = true
  const t = tracked({ chatBusy: () => busy })
  busy = false
  t.f.start(1); t.f.end(1); t.f.turn(1, "Queued behind a typed reply")
  await settled()
  busy = true
  // A typed reply runs while Live's message waits: none of its events are Live's.
  assert.equal(t.f.controller.stepStarted({ assistantMessageID: "typed", sequence: 50 }), false)
  t.f.controller.executionEnded({ sequence: 51, outcome: "succeeded" })
  t.f.start(2); t.f.end(2); t.f.turn(2, "Spoken meanwhile")
  await settled()
  assert.deepEqual(t.sent.map(item => item.text), ["Queued behind a typed reply"], "the pending message is still pending, so the words stay held")
  // Its own delivery makes the events after it Live's.
  t.deliver()
  assert.equal(t.f.controller.stepStarted({ assistantMessageID: "mine", sequence: 60 }), true)
  await t.f.controller.stop()
})

test("OFF while the message is still pending cancels only that message by id and returns its words once", async () => {
  const t = tracked()
  t.f.start(1); t.f.end(1); t.f.turn(1, "Queued words")
  await settled()
  // A typed reply starts and ends while Live's message waits: that must not make
  // the pending message unreachable.
  t.f.controller.stepStarted({ assistantMessageID: "typed", sequence: 50 })
  t.f.controller.executionEnded({ sequence: 51, outcome: "succeeded" })
  await t.f.controller.stop()
  assert.deepEqual(t.cancelled, [t.minted[0]])
  assert.deepEqual(t.f.restored, ["Queued words"], "returned to the draft exactly once")
})

test("OFF after Live's message was delivered cancels nothing and leaves the reply running", async () => {
  const t = tracked()
  t.f.start(1); t.f.end(1); t.f.turn(1, "Delivered")
  await settled()
  t.deliver(); t.f.step("m1")
  await t.f.controller.stop()
  assert.deepEqual(t.cancelled, [], "no pending message, so nothing to cancel")
  assert.deepEqual(t.f.restored, [])
})

test("a message that is already gone is not cancelled again and its words are not returned", async () => {
  const t = tracked()
  t.answer.outcome = "gone"
  t.f.start(1); t.f.end(1); t.f.turn(1, "Already ran")
  await settled()
  await t.f.controller.stop()
  assert.deepEqual(t.cancelled, [t.minted[0]])
  assert.deepEqual(t.f.restored, [], "it ran or was cancelled elsewhere: the words are not returned twice")
  assert.deepEqual(t.f.errors, [], "a message that is gone is a clean close, not an unknown one")
})

test("a cancel that fails is reported and OFF still finishes", async () => {
  const t = tracked({ cancelPending: async () => { throw new Error("inbox unavailable") } })
  t.f.start(1); t.f.end(1); t.f.turn(1, "Words")
  await settled()
  await t.f.controller.stop()
  assert.match(t.f.errors[0]?.message ?? "", /inbox unavailable/)
})

test("a pending message cancelled by someone else releases the words held behind it", async () => {
  let busy = false
  const t = tracked({ chatBusy: () => busy })
  t.f.start(1); t.f.end(1); t.f.turn(1, "First")
  await settled()
  busy = true
  t.f.start(2); t.f.end(2); t.f.turn(2, "Second")
  await settled()
  assert.deepEqual(t.sent.map(item => item.text), ["First"])
  busy = false
  t.f.controller.inboxCancelled({ inboxID: t.minted[0], ...t.f.identity() })
  await settled()
  assert.deepEqual(t.sent.map(item => item.text), ["First", "Second"])
  await t.f.controller.stop()
})

test("a shutdown after a missed start notice returns the held words and two idle readings do not send them", async () => {
  await withPollClock(async tick => {
    let busy: boolean | undefined = false
    const t = tracked({ chatBusy: () => busy }, { holdPollMs: 5 })
    t.f.start(1); t.f.end(1); t.f.turn(1, "First")
    await settled()
    busy = true
    t.deliver()                                   // delivered, but no execution start is ever seen
    t.f.start(2); t.f.end(2); t.f.turn(2, "Second")
    await settled()
    assert.deepEqual(t.sent.map(item => item.text), ["First"])
    t.f.controller.executionEnded({ ...t.f.identity(), outcome: "interrupted", reason: "shutdown" })
    busy = false
    await tick(4)                                  // far more than two idle readings
    assert.deepEqual(t.sent.map(item => item.text), ["First"], "nothing starts after a shutdown")
    assert.deepEqual(t.f.restored, ["Second"])
    // Live's own reply was closed by the shutdown, so the next thing said goes at once.
    busy = false
    t.f.start(3); t.f.end(3); t.f.turn(3, "Third")
    await settled()
    assert.deepEqual(t.sent.map(item => item.text), ["First", "Third"], "the closed reply no longer blocks speech")
    await t.f.controller.stop()
  })
})

test("a shutdown while Live's message is still undelivered also returns the held words", async () => {
  await withPollClock(async tick => {
    let busy: boolean | undefined = false
    const t = tracked({ chatBusy: () => busy }, { holdPollMs: 5 })
    t.f.start(1); t.f.end(1); t.f.turn(1, "First")
    await settled()
    busy = true
    t.f.start(2); t.f.end(2); t.f.turn(2, "Second")
    await settled()
    t.f.controller.executionEnded({ ...t.f.identity(), outcome: "interrupted", reason: "shutdown" })
    busy = false
    await tick(4)
    assert.deepEqual(t.sent.map(item => item.text), ["First"])
    assert.deepEqual(t.f.restored, ["Second"])
    await t.f.controller.stop()
  })
})

// ---- Reviewer round 4 (2026-12-05) ----------------------------------------
test("Live's minted id is immutable: a different id in the acknowledgement is never cancelled", async () => {
  const t = tracked({
    prompt: async (text, promptOptions) => { t.sent.push({ text, ...(promptOptions?.id ? { id: promptOptions.id } : {}) }); return { id: "someone-elses-message" } },
  })
  t.f.start(1); t.f.end(1); t.f.turn(1, "Mine")
  await settled()
  await t.f.controller.stop()
  assert.deepEqual(t.cancelled, [t.minted[0]], "only the id Live minted is ever cancelled")
  assert.equal(t.cancelled.includes("someone-elses-message"), false)
})

test("a full queue while Live's own message is pending cancels that message too, and keeps every word", async () => {
  const t = tracked()
  t.f.start(1); t.f.end(1); t.f.turn(1, "Pending")
  await settled()
  for (let id = 2; id <= 34; id++) { t.f.start(id); t.f.end(id); t.f.turn(id, `word ${id}`) }
  await settled()
  assert.match(t.f.errors[0]?.message ?? "", /Too many spoken turns/)
  assert.deepEqual(t.cancelled, [t.minted[0]], "the same clean-up as OFF: Live's own pending message is cancelled")
  const kept = t.f.restored.join(" ")
  for (const word of ["Pending", "word 2", "word 33", "word 34"]) assert.ok(kept.includes(word), `${word} was kept`)
})

test("an unknown cancellation is reported, never treated as clean", async () => {
  for (const outcome of ["unknown"] as const) {
    const t = tracked()
    t.answer.outcome = outcome
    t.f.start(1); t.f.end(1); t.f.turn(1, "Words")
    await settled()
    await t.f.controller.stop()
    assert.ok(t.f.errors.some(error => /could not confirm that its waiting message was cancelled/.test(error.message)), outcome)
  }
  const none = fixture({ newInboxID: () => "msg_x", prompt: async () => ({ id: "msg_x" }) })   // no cancelPending at all
  none.start(1); none.end(1); none.turn(1, "Words")
  await settled()
  await none.controller.stop()
  assert.ok(none.errors.some(error => /could not confirm/.test(error.message)), "no inbox access is not clean either")
})

test("two idle readings never close a message that is still pending, and OFF can still cancel it once", async () => {
  await withPollClock(async tick => {
    const t = tracked({ chatBusy: () => false, isPending: async () => true }, { holdPollMs: 5 })
    t.f.start(1); t.f.end(1); t.f.turn(1, "First")
    await settled()                                  // pending: its delivery is never seen
    t.f.start(2); t.f.end(2); t.f.turn(2, "Second")
    await settled()
    await tick(50)                                   // a long run of idle readings
    assert.deepEqual(t.sent.map(item => item.text), ["First"], "the pending message blocks the next turn")
    await t.f.controller.stop()
    assert.deepEqual(t.cancelled, [t.minted[0]], "OFF can still cancel it")
    assert.deepEqual([...t.f.restored].sort(), ["First", "Second"], "each set of words returned exactly once")
  })
})

test("two idle readings close the reply only when the inbox says the message is gone", async () => {
  for (const [pending, sends] of [[false, true], [undefined, false], [true, false]] as const) {
    await withPollClock(async tick => {
      const t = tracked({ chatBusy: () => false, isPending: async () => pending }, { holdPollMs: 5 })
      t.f.start(1); t.f.end(1); t.f.turn(1, "First")
      await settled()
      t.f.start(2); t.f.end(2); t.f.turn(2, "Second")
      await settled()
      await tick(10)
      assert.deepEqual(t.sent.map(item => item.text), sends ? ["First", "Second"] : ["First"], `isPending ${pending}`)
      await t.f.controller.stop()
    })
  }
})

// ---- Reviewer round 5 (2026-12-05) ----------------------------------------
test("a cleanup problem after a failure is reported on its own, not hidden by the first error", async () => {
  for (const [label, cancel, expected] of [
    ["unknown", async () => "unknown" as const, /could not confirm that its waiting message was cancelled/],
    ["rejected", async () => { throw new Error("inbox unavailable") }, /inbox unavailable/],
  ] as const) {
    const cleanup: Error[] = []
    const t = tracked({ cancelPending: cancel, onCleanupError: error => cleanup.push(error) })
    t.f.start(1); t.f.end(1); t.f.turn(1, "Pending")
    await settled()
    for (let id = 2; id <= 34; id++) { t.f.start(id); t.f.end(id); t.f.turn(id, `word ${id}`) }
    await settled()
    await t.f.controller.stop()
    assert.match(t.f.errors[0]?.message ?? "", /Too many spoken turns/, `${label}: the original error is kept`)
    assert.equal(cleanup.length, 1, `${label}: reported once on the cleanup channel`)
    assert.match(cleanup[0].message, expected, label)
    assert.equal(t.f.errors.some(error => expected.test(error.message)), false, `${label}: not mixed into the primary channel`)
  }
})

test("without a cleanup channel a cleanup problem still reaches the user through onError", async () => {
  const t = tracked({ cancelPending: async () => "unknown" })
  t.f.start(1); t.f.end(1); t.f.turn(1, "Pending")
  await settled()
  for (let id = 2; id <= 34; id++) { t.f.start(id); t.f.end(id); t.f.turn(id, `word ${id}`) }
  await settled()
  await t.f.controller.stop()
  assert.ok(t.f.errors.some(error => /could not confirm/.test(error.message)))
})

test("an inbox read that ends after the message was delivered does not close the reply that started meanwhile", async () => {
  await withPollClock(async tick => {
    let busy: boolean | undefined = false
    const read = deferred<boolean | undefined>()
    const t = tracked({ chatBusy: () => busy, isPending: () => read.promise }, { holdPollMs: 5 })
    t.f.start(1); t.f.end(1); t.f.turn(1, "First")
    await settled()
    t.f.start(2); t.f.end(2); t.f.turn(2, "Held")
    await settled()
    await tick(3)                                    // two idle readings start the inbox read, which is slow
    // While it runs, the message is delivered and its reply starts.
    busy = true
    t.deliver()
    assert.equal(t.f.controller.stepStarted({ assistantMessageID: "mine", sequence: 1000 }), true)
    await settled()
    read.resolve(false)                              // the read, begun before delivery, reports "not pending"
    await settled()
    await tick(2)
    assert.deepEqual(t.sent.map(item => item.text), ["First"], "the held words wait for the real end of the reply")
    assert.equal(t.f.controller.stepStarted({ assistantMessageID: "mine-2", sequence: 1001 }), true, "the reply is still open: it was not closed by the stale read")
    t.f.controller.executionEnded({ sequence: 1002, outcome: "succeeded" })
    busy = false
    await settled()
    assert.deepEqual(t.sent.map(item => item.text), ["First", "Held"], "released at its true end")
    await t.f.controller.stop()
  })
})

test("an inbox read that ends while the chat has become busy again does not close the reply", async () => {
  await withPollClock(async tick => {
    let busy: boolean | undefined = false
    const read = deferred<boolean | undefined>()
    const t = tracked({ chatBusy: () => busy, isPending: () => read.promise }, { holdPollMs: 5 })
    t.f.start(1); t.f.end(1); t.f.turn(1, "First")
    await settled()
    t.f.start(2); t.f.end(2); t.f.turn(2, "Held")
    await settled()
    await tick(3)
    busy = true                                      // something started; delivery notice not seen
    read.resolve(false)
    await settled()
    assert.equal(t.f.states.at(-1), "thinking", "a busy chat is not an idle one: the reply is still awaited")
    await t.f.controller.stop()
    assert.deepEqual(t.cancelled, [t.minted[0]], "the waiting message can still be cancelled by OFF")
  })
})

test("an inbox read that ends after a momentary idle does not close a reply whose delivery arrived meanwhile", async () => {
  await withPollClock(async tick => {
    let busy: boolean | undefined = false
    const read = deferred<boolean | undefined>()
    const t = tracked({ chatBusy: () => busy, isPending: () => read.promise }, { holdPollMs: 5 })
    t.f.start(1); t.f.end(1); t.f.turn(1, "First")
    await settled()
    t.f.start(2); t.f.end(2); t.f.turn(2, "Held")
    await settled()
    await tick(3)
    t.deliver()                                      // delivered while the read runs...
    assert.equal(t.f.controller.stepStarted({ assistantMessageID: "mine", sequence: 1000 }), true)
    busy = false                                     // ...and the chat reads idle for a moment between steps
    read.resolve(false)
    await settled()
    assert.equal(t.f.controller.stepStarted({ assistantMessageID: "mine-2", sequence: 1001 }), true, "delivery seen: the read's old answer cannot close the reply")
    await tick(1)                                    // one more poll still reads idle: the pre-delivery readings are not reused
    assert.equal(t.f.controller.stepStarted({ assistantMessageID: "mine-3", sequence: 1002 }), true, "one new idle reading is not two")
    await t.f.controller.stop()
  })
})

test("delivery breaks the idle readings taken before it, so one more idle poll cannot close the reply", async () => {
  await withPollClock(async tick => {
    let busy: boolean | undefined = false
    const t = tracked({ chatBusy: () => busy, isPending: () => new Promise(() => {}) }, { holdPollMs: 5 })
    t.f.start(1); t.f.end(1); t.f.turn(1, "First")
    await settled()
    t.f.start(2); t.f.end(2); t.f.turn(2, "Held")
    await settled()
    await tick(3)                                    // two idle readings before delivery
    t.deliver()                                      // delivered; no step has been seen yet
    await tick(1)                                    // one idle reading after delivery
    assert.equal(t.f.controller.stepStarted({ assistantMessageID: "mine", sequence: 1000 }), true, "the readings from before delivery were not reused")
    await t.f.controller.stop()
  })
})

test("activity on Live's reply breaks a run of idle readings, so one more idle poll cannot close it", async () => {
  await withPollClock(async tick => {
    let busy: boolean | undefined = false
    const t = tracked({ chatBusy: () => busy }, { holdPollMs: 5 })
    t.f.start(1); t.f.end(1); t.f.turn(1, "First")
    await settled()
    t.f.start(2); t.f.end(2); t.f.turn(2, "Held")
    await settled()
    t.deliver()
    await tick(1)                                    // one idle reading after delivery
    assert.equal(t.f.controller.stepStarted({ assistantMessageID: "mine", sequence: 1000 }), true)   // the reply is active
    await tick(1)                                    // the status still reads idle: a second reading, but not in a row
    assert.equal(t.f.controller.stepStarted({ assistantMessageID: "mine-2", sequence: 1001 }), true, "activity broke the run of idle readings")
    assert.deepEqual(t.sent.map(item => item.text), ["First"], "the held words still wait for the reply")
    await t.f.controller.stop()
  })
})

test("an inbox read needs the idle readings to still hold when it ends", async () => {
  await withPollClock(async tick => {
    let busy: boolean | undefined = false
    const read = deferred<boolean | undefined>()
    const t = tracked({ chatBusy: () => busy, isPending: () => read.promise }, { holdPollMs: 5 })
    t.f.start(1); t.f.end(1); t.f.turn(1, "First")
    await settled()
    t.f.start(2); t.f.end(2); t.f.turn(2, "Held")
    await settled()
    await tick(3)                                    // two idle readings start the read
    busy = true
    await tick(1)                                    // a reading shows the chat busy: the idle run is broken
    busy = false                                     // idle again, but no new idle readings yet
    read.resolve(false)
    await settled()
    assert.equal(t.f.states.at(-1), "thinking", "one fresh moment of idle is not two idle readings")
    await t.f.controller.stop()
    assert.deepEqual(t.cancelled, [t.minted[0]], "the waiting message can still be cancelled by OFF")
  })
})

test("an older interruption notice replayed later is not a new interruption", async () => {
  let busy = false
  const t = tracked({ chatBusy: () => busy })
  t.f.start(1); t.f.end(1); t.f.turn(1, "First")
  await settled()
  t.deliver()
  const old = t.f.identity()
  t.f.controller.stepStarted({ assistantMessageID: "m1", sequence: 500 })
  busy = true
  t.f.start(2); t.f.end(2); t.f.turn(2, "Held")
  await settled()
  t.f.controller.executionEnded({ sequence: old.sequence, outcome: "interrupted", reason: "shutdown" })
  await settled()
  assert.deepEqual(t.f.restored, [], "a replay of an old notice does not return the held words")
  await t.f.controller.stop()
})

test("words still being recognised when a reply is interrupted for a non-Stop reason go to the draft, not the model", async () => {
  for (const reason of ["shutdown", "superseded", "inactivity"] as const) {
    const f = fixture()
    f.start(1); f.end(1); f.turn(1, "First")
    await settled()
    f.step("m1")
    f.start(2); f.end(2)                       // turn 2 is spoken; its transcript has not landed
    f.controller.executionEnded({...f.identity(), outcome: "interrupted", reason})
    f.turn(2, "Late transcript")               // it lands after the interruption
    await settled()
    assert.deepEqual(f.prompts, ["First"], `reason ${reason}: nothing new may start`)
    assert.deepEqual(f.restored, ["Late transcript"], `reason ${reason}`)
    f.turn(2, "Late transcript")               // a repeated final is ignored
    await settled()
    assert.deepEqual(f.restored, ["Late transcript"])
    await f.controller.stop()
  }
})

test("a turn being spoken when the interruption arrives is returned too, and later speech is normal", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "First")
  await settled()
  f.step("m1")
  f.start(2)                                   // still speaking when it happens
  f.controller.executionEnded({...f.identity(), outcome: "interrupted", reason: "shutdown"})
  f.end(2); f.turn(2, "Half a sentence")
  await settled()
  assert.deepEqual(f.restored, ["Half a sentence"])
  f.start(3); f.end(3); f.turn(3, "A fresh question")
  await settled()
  assert.deepEqual(f.prompts, ["First", "A fresh question"], "speech after the interruption is normal")
  await f.controller.stop()
})

test("a finished Live reply does not swallow a later typed reply's shutdown", async () => {
  let busy = false
  const f = fixture({chatBusy: () => busy}, {holdPollMs: 5})
  f.start(1); f.end(1); f.turn(1, "First")
  await settled()
  f.step("m1")
  f.controller.executionEnded({...f.identity(), outcome: "succeeded"})   // Live's own reply is finished (and retained)
  await settled()
  busy = true                                                             // now a reply is typed in the chat
  f.start(2); f.end(2); f.turn(2, "Spoken while it runs")
  await settled()
  assert.deepEqual(f.prompts, ["First"])
  f.controller.executionEnded({...f.identity(), outcome: "interrupted", reason: "shutdown"})
  busy = false
  await settled()
  assert.deepEqual(f.prompts, ["First"], "nothing starts after a shutdown")
  assert.deepEqual(f.restored, ["Spoken while it runs"])
  await f.controller.stop()
})

test("a finished Live reply does not swallow the normal end of a later typed reply", async () => {
  let busy = false
  const f = fixture({chatBusy: () => busy})
  f.start(1); f.end(1); f.turn(1, "First")
  await settled()
  f.step("m1")
  f.controller.executionEnded({...f.identity(), outcome: "succeeded"})     // Live's own reply is finished and retained
  await settled()
  busy = true                                                               // a reply is typed in the chat
  f.start(2); f.end(2); f.turn(2, "Held while it runs")
  await settled()
  assert.deepEqual(f.prompts, ["First"])
  busy = false
  f.controller.executionEnded({...f.identity(), outcome: "succeeded"})     // the typed reply ends normally
  await settled()
  assert.deepEqual(f.prompts, ["First", "Held while it runs"], "released at once, not after a wait")
  await f.controller.stop()
})

test("a repeated end of Live's own finished reply is ignored, a newer one is not", async () => {
  let busy = false
  const f = fixture({chatBusy: () => busy})
  f.start(1); f.end(1); f.turn(1, "First")
  await settled()
  f.step("m1")
  const end = f.identity()
  f.controller.executionEnded({...end, outcome: "succeeded"})
  await settled()
  busy = true                                   // a reply is typed in the chat
  f.start(2); f.end(2); f.turn(2, "Held words")
  await settled()
  // A repeat of the finished reply's own end (same sequence, new event id) is not
  // a new interruption: the held words stay held.
  f.controller.executionEnded({eventID: "repeat", sequence: end.sequence, outcome: "interrupted", reason: "shutdown"})
  await settled()
  assert.deepEqual(f.restored, [], "an old event is not a new interruption")
  assert.deepEqual(f.prompts, ["First"])
  // The typed reply's own, newer end is a real one.
  f.controller.executionEnded({...f.identity(), outcome: "interrupted", reason: "shutdown"})
  await settled()
  assert.deepEqual(f.restored, ["Held words"])
  assert.deepEqual(f.prompts, ["First"])
  await f.controller.stop()
})

test("synchronous dispatch rejection recovers text without leaving OFF waiting on admission", async () => {
  const f = fixture({prompt: () => { throw new Error("Local configuration invalid") }})
  f.start(1); f.end(1); f.turn(1, "Recover me")
  await settled()
  await f.controller.stop()
  assert.deepEqual(f.restored, ["Recover me"])
})

test("text from unknown steps and replayed events cannot leak into live speech", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "Hello")
  await settled()
  f.delta("unrelated", "Do not speak.")
  f.step("reply")
  // Trailing space: a full stop is spoken once the next character confirms it (2026-12-04).
  const event = {assistantMessageID: "reply", ordinal: 0, delta: "Speak once. ", eventID: "same-event", sequence: 100}
  f.controller.textDelta(event)
  f.controller.textDelta(event)
  f.controller.textDelta({...event, sequence: 99, eventID: "older-event"})
  await settled()
  assert.deepEqual(f.spoken, ["Speak once."])
  f.controller.executionEnded({sequence: 90})
  f.controller.textEnded({assistantMessageID: "reply", ordinal: 0, text: "Speak once. Final word", sequence: 101})
  f.controller.executionEnded({sequence: 102})
  f.controller.textDelta({assistantMessageID: "reply", ordinal: 1, delta: "Late text.", sequence: 103})
  await settled()
  assert.deepEqual(f.spoken, ["Speak once.", "Final word."])
  await f.controller.stop()
})

test("a prompt which never confirms admission cannot hold OFF open", async () => {
  const prompts: string[] = []
  const f = fixture({
    prompt: text => { prompts.push(text); return new Promise(() => {}) },
  }, {admissionTimeoutMs: 20})
  f.start(1); f.end(1); f.turn(1, "Possibly admitted")
  await settled()
  assert.deepEqual(prompts, ["Possibly admitted"])
  await within(f.controller.stop())
  // The words return to the draft, once, and the barrier settles instead of
  // waiting for an answer forever. Live never interrupts the chat.
  assert.deepEqual(f.restored, ["Possibly admitted"])
  assert.equal(f.errors.length, 1)
  assert.match(f.errors[0].message, /did not confirm/)
  assert.equal(f.states.at(-1), "stopped")
})

test("a late final after execution end keeps the last word instead of speaking a truncated one", async () => {
  const f = fixture()
  f.start(1); f.end(1); f.turn(1, "Explain")
  await settled()
  f.step("reply")
  f.delta("reply", "The result is done. The last word is hel")
  await settled()
  assert.deepEqual(f.spoken, ["The result is done."])
  f.controller.executionEnded(f.identity())
  await settled()
  // The unfinished tail is not finalized: a late final may still complete it.
  assert.deepEqual(f.spoken, ["The result is done."])
  f.final("reply", "The result is done. The last word is hello", 0)
  await settled()
  assert.deepEqual(f.spoken, ["The result is done.", "The last word is hello."])
  // After the finish, a late delta cannot restart speech.
  f.delta("reply", " Late extra.", 1)
  await settled()
  assert.deepEqual(f.spoken, ["The result is done.", "The last word is hello."])
  await f.controller.stop()
})

test("a stalled player cannot accumulate an unbounded spoken backlog", async () => {
  const hold = deferred()
  const f = fixture({speak: () => hold.promise, stopSpeech: () => {}})
  f.start(1); f.end(1); f.turn(1, "Long answer")
  await settled()
  f.step("reply")
  f.delta("reply", "A fairly long phrase to read while synthesis runs. ".repeat(150))
  assert.match(f.errors[0].message, /speech fell behind/)
  assert.equal(f.states.at(-1), "error")
  hold.resolve()
  await f.controller.stop()
})

test("a host interruption cancels queued speech without flushing unfinished assistant text", async () => {
  const hold = deferred()
  let started = false
  const spoken: string[] = []
  const f = fixture({
    speak: async text => { spoken.push(text); started = true; await hold.promise },
    stopSpeech: () => { if (started) hold.resolve() },
  })
  f.start(1); f.end(1); f.turn(1, "Explain")
  await settled()
  f.step("reply")
  f.delta("reply", "First sentence. Queued sentence. Unfinished")
  f.controller.executionEnded({...f.identity(), outcome: "interrupted"})
  await settled()
  assert.deepEqual(spoken, ["First sentence."])
  assert.equal(f.states.at(-1), "listening")
  await f.controller.stop()
})

// ---- Live words on screen (owner request 2026-12-06) -------------------------
/** A fixture that records, in order, what the screen is shown and what returns to the draft. */
function shown(overrides: Partial<LiveDependencies> = {}, options: { admissionTimeoutMs?: number; holdPollMs?: number } = {}) {
  const log: string[] = []
  const views: string[] = []
  const statuses: string[] = []
  const f = fixture({
    onView: (text, status) => { views.push(text); statuses.push(status); log.push(`view:${text}`) },
    onUnsent: text => { f.restored.push(text); log.push(`restore:${text}`) },
    ...overrides,
  }, options)
  const partial = (id: number, text: string) => f.controller.capture({event: "partial", turn_id: id, text})
  return { f, log, views, statuses, partial }
}

test("the words appear while they are being said, then go once the model has accepted them", async () => {
  const s = shown()
  s.f.start(1)
  s.partial(1, "hello wor")
  s.partial(1, "hello world, how")
  s.f.end(1)
  s.f.turn(1, "Hello world, how are you?")
  await settled()
  assert.deepEqual(s.views.filter((text, index, all) => text !== all[index - 1]),
    ["hello wor", "hello world, how", "Hello world, how are you?", ""])
  assert.deepEqual(s.f.prompts, ["Hello world, how are you?"])
  assert.deepEqual(s.f.restored, [])
  await s.f.controller.stop()
})

test("words said while the model works stay on screen until the reply ends, then are sent", async () => {
  let busy = true
  const s = shown({chatBusy: () => busy})
  s.f.start(1); s.partial(1, "did the tests"); s.f.end(1); s.f.turn(1, "Did the tests pass?")
  await settled()
  assert.deepEqual(s.f.prompts, [], "a reply is running: nothing is sent yet")
  assert.equal(s.views.at(-1), "Did the tests pass?", "the user still sees their words")
  s.f.start(2); s.partial(2, "and the lint")
  assert.equal(s.views.at(-1), "Did the tests pass? and the lint", "more words join the same view, in speaking order")
  busy = false
  s.f.end(2); s.f.turn(2, "And the lint?")
  s.f.controller.executionEnded({...s.f.identity(), outcome: "succeeded"})
  await settled()
  assert.deepEqual(s.f.prompts, ["Did the tests pass? And the lint?"])
  assert.equal(s.views.at(-1), "", "the words leave the screen once the model has them")
  await s.f.controller.stop()
})

test("a late or unknown preview is ignored and never changes what is sent", async () => {
  const s = shown()
  s.partial(9, "never started")
  assert.deepEqual(s.views, [])
  s.f.start(1); s.f.end(1); s.f.turn(1, "Final words")
  await settled()
  const before = s.views.length
  s.partial(1, "stale preview")
  assert.equal(s.views.length, before, "a preview after the final changes nothing")
  assert.deepEqual(s.f.prompts, ["Final words"])
  await s.f.controller.stop()
})

test("a preview is shown only, never sent, and does not change Live's phase", async () => {
  const s = shown()
  s.f.start(1)
  const phases = s.f.states.length
  s.partial(1, "so far")
  assert.equal(s.f.states.length, phases)
  assert.deepEqual(s.f.prompts, [])
  await s.f.controller.stop()
  assert.deepEqual(s.f.prompts, [])
})

test("recogniser noise markers are never shown", async () => {
  const s = shown()
  s.f.start(1)
  s.partial(1, "[BLANK_AUDIO]")
  s.partial(1, "")
  assert.deepEqual(s.views, [])
  await s.f.controller.stop()
})

test("a refused turn leaves the screen before its words return to the draft", async () => {
  const s = shown({prompt: async () => { throw new Error("The model refused") }})
  s.f.start(1); s.partial(1, "please run"); s.f.end(1); s.f.turn(1, "Please run the tests")
  await settled()
  const shownAt = s.log.indexOf("view:Please run the tests")
  const clearedAt = s.log.indexOf("view:", shownAt + 1)
  assert.ok(shownAt >= 0)
  assert.equal(s.log[clearedAt], "view:")
  assert.ok(clearedAt < s.log.indexOf("restore:Please run the tests"), "cleared first, so the draft never holds the words twice")
  assert.deepEqual(s.f.restored, ["Please run the tests"])
})

test("turning Live off clears the screen before held words return to the draft", async () => {
  let busy = true
  const s = shown({chatBusy: () => busy})
  s.f.start(1); s.f.end(1); s.f.turn(1, "Held while it works")
  await settled()
  s.f.start(2); s.partial(2, "half said")
  await s.f.controller.stop()
  const cleared = s.log.lastIndexOf("view:")
  assert.ok(cleared > s.log.indexOf("view:Held while it works"))
  assert.ok(cleared < s.log.indexOf("restore:Held while it works"))
  assert.equal(s.views.at(-1), "")
  s.partial(2, "half said later")
  assert.equal(s.views.at(-1), "", "nothing is shown once Live is off")
})

test("an interruption that is not the user's Stop clears the screen before words return to the draft", async () => {
  const s = shown()
  s.f.start(1); s.f.end(1); s.f.turn(1, "First")
  await settled()
  s.f.step("m1")
  s.f.start(2); s.f.end(2); s.f.turn(2, "Second")
  await settled()
  assert.equal(s.views.at(-1), "Second")
  s.f.controller.executionEnded({...s.f.identity(), outcome: "interrupted", reason: "shutdown"})
  await settled()
  assert.ok(s.log.lastIndexOf("view:") < s.log.indexOf("restore:Second"))
  assert.equal(s.views.at(-1), "")
  await s.f.controller.stop()
})


test("a final that is only an ambiguous annotation leaves the screen and goes to the draft", async () => {
  const s = shown()
  s.f.start(1); s.partial(1, "so far"); s.f.end(1); s.f.turn(1, "[door slams]")
  await settled()
  assert.equal(s.views.at(-1), "")
  assert.deepEqual(s.f.prompts, [])
  assert.deepEqual(s.f.restored, ["[door slams]"])
  await s.f.controller.stop()
})

test("a screen that throws does not stop Live from sending", async () => {
  const s = shown({onView: () => { throw new Error("screen gone") }})
  s.f.start(1); s.partial(1, "hello"); s.f.end(1); s.f.turn(1, "Hello there")
  await settled()
  assert.deepEqual(s.f.prompts, ["Hello there"])
  assert.ok(s.f.errors.some(error => /screen gone/.test(error.message)))
})

test("the words stay on screen until the model accepts them, not just until they are sent", async () => {
  const admission = deferred()
  const s = shown({prompt: () => admission.promise})
  s.f.start(1); s.f.end(1); s.f.turn(1, "Is it done?")
  await settled()
  assert.equal(s.views.at(-1), "Is it done?", "handed over but not yet accepted: still shown")
  admission.resolve(undefined)
  await settled()
  assert.equal(s.views.at(-1), "", "accepted: gone")
  await s.f.controller.stop()
})

test("words said while a turn waits for the model's acceptance are shown after it, in speaking order", async () => {
  const admission = deferred()
  const s = shown({prompt: () => admission.promise})
  s.f.start(1); s.f.end(1); s.f.turn(1, "First")
  await settled()
  s.f.start(2); s.partial(2, "second")
  assert.equal(s.views.at(-1), "First second")
  admission.resolve(undefined)
  await settled()
  assert.equal(s.views.at(-1), "second")
  await s.f.controller.stop()
})

test("a preview that arrives after its turn's final cannot replace the final words while they are held", async () => {
  const s = shown({chatBusy: () => true})
  s.f.start(1); s.partial(1, "so"); s.f.end(1); s.f.turn(1, "Final words held")
  await settled()
  s.partial(1, "so far stale")
  assert.equal(s.views.at(-1), "Final words held")
  await s.f.controller.stop()
})

test("the view says where the words are: being said, queued behind a running reply, or being sent", async () => {
  const admission = deferred()
  let busy = true
  const s = shown({chatBusy: () => busy, prompt: () => admission.promise})
  s.f.start(1); s.partial(1, "one moment")
  assert.equal(s.statuses.at(-1), "saying")
  s.f.end(1); s.f.turn(1, "One moment please")
  await settled()
  assert.equal(s.statuses.at(-1), "queued", "finished and waiting for the running reply")
  busy = false
  s.f.controller.executionEnded({...s.f.identity(), outcome: "succeeded"})
  await settled()
  assert.equal(s.statuses.at(-1), "sending", "handed over, not yet accepted")
  admission.resolve(undefined)
  await settled()
  assert.equal(s.views.at(-1), "")
  await s.f.controller.stop()
})

test("a helper that ends after a visible preview returns those words to the draft, once, and a late preview cannot bring them back", async () => {
  const s = shown()
  s.f.start(1); s.partial(1, "half of what I sa")
  await s.f.controller.stop()
  assert.equal(s.views.at(-1), "")
  assert.deepEqual(s.f.restored, [], "the final may still arrive: nothing is returned before the helper ends")
  s.f.controller.captureClosed()
  assert.deepEqual(s.f.restored, ["half of what I sa"])
  assert.ok(s.log.indexOf("restore:half of what I sa") > s.log.lastIndexOf("view:"), "the screen is cleared first")
  s.f.controller.captureClosed()
  s.partial(1, "late preview")
  s.f.turn(1, "late final")
  assert.deepEqual(s.f.restored, ["half of what I sa"], "returned exactly once")
})

test("a finished turn held behind a turn the helper never finished goes back with it, in speaking order", async () => {
  const s = shown({chatBusy: () => true})
  s.f.start(1); s.partial(1, "first half")
  s.f.start(2); s.f.end(2); s.f.turn(2, "Second turn done")
  await settled()
  await s.f.controller.stop()
  s.f.controller.captureClosed()
  assert.deepEqual(s.f.restored, ["first half Second turn done"])
})

test("a final that did arrive is not returned a second time when the helper ends", async () => {
  const s = shown()
  s.f.start(1); s.partial(1, "so far")
  const stopping = s.f.controller.stop()
  s.f.end(1); s.f.turn(1, "So far, the final words")
  await stopping
  assert.deepEqual(s.f.restored, ["So far, the final words"])
  s.f.controller.captureClosed()
  assert.deepEqual(s.f.restored, ["So far, the final words"])
})

// ---- Spoken sentences go in batches (owner report 2026-12-06) ----------------
// One speak call is one helper process, which prepares the next sentence while the
// current one plays. A process per sentence put a start-up and a synthesis between
// every two sentences ("5 seconds or more" at each period).
function slowSpeaker() {
  const calls: string[] = []
  const batches: Array<readonly string[] | undefined> = []
  const gates: Array<() => void> = []
  const fx = fixture({
    speak: (text, phrases) => {
      calls.push(text)
      batches.push(phrases)
      return new Promise<void>(resolve => gates.push(resolve))
    },
  })
  const release = async () => { gates.shift()?.(); await settled() }
  return { fx, calls, batches, release }
}

test("sentences waiting while one is spoken go together in the next call, in order", async () => {
  const { fx, calls, batches, release } = slowSpeaker()
  fx.start(1); fx.end(1); fx.turn(1, "Tell me")
  await settled()
  fx.step("r")
  fx.delta("r", "First sentence. ")
  await settled()
  fx.delta("r", "Second sentence. Third sentence. Fourth sentence. ")
  await settled()
  assert.deepEqual(calls, ["First sentence."], "the first goes alone, at once")
  await release()
  assert.deepEqual(calls, ["First sentence.", "Second sentence. Third sentence. Fourth sentence."])
  assert.deepEqual(batches, [undefined, ["Second sentence.", "Third sentence.", "Fourth sentence."]])
  await fx.controller.stop()
})

test("a batch never exceeds its cap and keeps every sentence", async () => {
  const { fx, calls, release } = slowSpeaker()
  fx.start(1); fx.end(1); fx.turn(1, "Tell me")
  await settled()
  fx.step("r")
  fx.delta("r", "Lead sentence here. ")
  await settled()
  const sentences = Array.from({length: 40}, (_, i) => `Sentence number ${i} says something.`)
  fx.delta("r", sentences.join(" ") + " ")
  await settled()
  for (let i = 0; i < 10; i++) await release()
  assert.ok(calls.length >= 3, "the rest is split into more than one call")
  assert.ok(calls.every(call => call.length <= 700))
  assert.equal(calls.join(" "), ["Lead sentence here.", ...sentences].join(" "))
  await fx.controller.stop()
})

test("speaking over a reply drops the waiting sentences instead of batching them later", async () => {
  const { fx, calls, release } = slowSpeaker()
  fx.start(1); fx.end(1); fx.turn(1, "Tell me")
  await settled()
  fx.step("r")
  fx.delta("r", "Playing now. ")
  await settled()
  fx.delta("r", "Waiting one. Waiting two. ")
  await settled()
  fx.start(2) // the user speaks: the voice stops and the rest of this reply stays silent
  await settled()
  await release()
  fx.delta("r", "Later sentence. ")
  await settled()
  assert.deepEqual(calls, ["Playing now."])
  await fx.controller.stop()
})
