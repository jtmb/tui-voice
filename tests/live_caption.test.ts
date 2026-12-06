import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { fitLiveCaption, registerLiveCaption, type LiveCaption } from "../live_caption.ts"
import { LiveConversationMode } from "../live_mode.ts"

type Host = Parameters<typeof registerLiveCaption>[0]
type Claim = Parameters<NonNullable<Host["slot"]>>[0]
type Route = ReturnType<Host["router"]["current"]>

function fakeHost(support: "slot" | "missing" | "rejects" = "slot") {
  let route: Route = {type: "session", sessionID: "a"}
  let claim: Claim | undefined
  const renders: Array<{read: () => LiveCaption | null; unmount: () => void}> = []
  const ui: Host = {
    router: {current: () => route},
    ...(support === "missing" ? {} : {
      slot: (value: Claim) => {
        if (support === "rejects") throw new Error("Unsupported slot")
        claim = value
        return () => { claim = undefined }
      },
    }),
  }
  const captions = registerLiveCaption(ui, (read, unmount) => {
    renders.push({read, unmount})
    return null
  })
  return {
    captions,
    registered: () => claim?.append,
    navigate: (next: Route) => { route = next },
    current: () => route.type === "session" ? route.sessionID : null,
    mount: (input: {sessionID: string}) => {
      assert.ok(claim)
      claim.render(input)
      return renders.at(-1)!
    },
  }
}

test("registers a session-scoped caption outside the footer and follows the host slot's lifetime", () => {
  const host = fakeHost()
  assert.equal(host.registered(), "session.composer.top")
  assert.equal(host.captions.available("a"), false)
  // An older host may place an additive claim at its ancestor without a session input.
  host.mount({} as {sessionID: string})
  assert.equal(host.captions.available("a"), false)
  const a = host.mount({sessionID: "a"})
  const b = host.mount({sessionID: "b"})
  assert.equal(host.captions.available("a"), true)
  assert.equal(host.captions.available("b"), false)
  host.captions.view("a", "Words so far", "saying")
  assert.deepEqual(a.read(), {sessionID: "a", text: "Words so far", status: "saying"})
  assert.equal(b.read(), null)
  host.navigate({type: "session", sessionID: "b"})
  assert.equal(a.read(), null)
  assert.equal(b.read(), null)
  host.captions.view("a", "Late words in chat A", "queued")
  assert.equal(b.read(), null)
  host.navigate({type: "home"})
  assert.equal(a.read(), null)
  assert.equal(b.read(), null)
  host.navigate({type: "session", sessionID: "a"})
  a.unmount()
  assert.equal(host.captions.available("a"), false)
  host.captions.dispose()
  assert.equal(host.registered(), undefined)
  assert.equal(a.read(), null)
})

test("missing or rejected caption slots leave Live available without requesting partials", () => {
  for (const support of ["missing", "rejects"] as const) {
    const host = fakeHost(support)
    assert.equal(host.registered(), undefined)
    assert.equal(host.captions.available("a"), false)
    host.captions.view("a", "No destination for these words", "saying")
    host.captions.dispose()
  }
})

test("caption fitting keeps recent words in the actual width and bounds stored text", () => {
  const host = fakeHost()
  const slot = host.mount({sessionID: "a"})
  host.captions.view("a", "discard ".repeat(200) + "\x1bnewest\nrecognized words", "queued")
  const caption = slot.read()!
  assert.ok(caption.text.length <= 512)
  assert.match(caption.text, / newest recognized words$/)
  assert.doesNotMatch(caption.text, /[\x1b\n]/)
  assert.match(fitLiveCaption(caption, 38), /^Live · queued: ….*recognized words$/)
  assert.equal(fitLiveCaption(caption, 9), "…words")
  assert.equal(fitLiveCaption({...caption, text: "previous 最新"}, 6), "…最新")
  assert.equal(fitLiveCaption({...caption, text: "hello"}, 0), "")
})

function liveFixture() {
  const host = fakeHost()
  const slot = host.mount({sessionID: "a"})
  const drafts: Array<[string, string, LiveCaption | null]> = []
  const prompts: Array<[string, LiveCaption | null]> = []
  let replying = false
  let captureCount = 0
  let emit: (event: unknown) => void = () => assert.fail("Live capture has not started")
  let finishAdmission!: () => void
  const admission = new Promise<void>(resolve => { finishAdmission = resolve })
  const mode = new LiveConversationMode({
    currentSession: host.current,
    snapshot: async (sessionID = "a") => ({
      sessionID, model: {providerID: "fixture", modelID: "fixture"}, location: {directory: "/fixture"}, cloud: false,
    }),
    busy: () => replying,
    prompt: async (_snapshot, text, request) => {
      prompts.push([text, slot.read()])
      await admission
      return {id: request?.id ?? "msg_fixture", sessionID: "a"}
    },
    subscribe: () => () => {},
    isPending: async () => false,
    cancelPending: async () => "gone",
  }, {
    listen: receive => {
      captureCount++
      assert.equal(host.captions.available("a"), true)
      emit = receive
      return {done: new Promise(resolve => { endCapture = resolve }), stop: () => endCapture(), cancel: () => endCapture()}
    },
    warm: () => {},
    speak: async () => {},
    stopSpeech: () => {},
  }, {
    active: enabled => { if (!enabled) host.captions.clear() },
    view: (sessionID, text, status) => { if (mode.active) host.captions.view(sessionID, text, status) },
    error: error => assert.fail(String(error)),
    state: () => {},
    restoreDraft: (sessionID, text) => {
      host.captions.clear()
      drafts.push([sessionID, text, slot.read()])
    },
  })
  let endCapture: (value?: unknown) => void
  return {
    host, mode, slot, drafts, prompts, admission: finishAdmission,
    captures: () => captureCount,
    replying: (value: boolean) => { replying = value },
    say: (event: string, turn_id: number, text?: string) => emit({event, turn_id, text}),
  }
}

const settled = () => new Promise<void>(resolve => setImmediate(resolve))

test("Live shows completed phrases while a reply runs, removes sent words, and keeps newer speech", async () => {
  const f = liveFixture()
  assert.equal(f.mode.active, false)
  assert.equal(f.captures(), 0)
  await f.mode.start("a")
  f.replying(true)
  f.say("speech_start", 1)
  f.say("partial", 1, "Completed phrase")
  assert.equal(f.slot.read()?.text, "Completed phrase")
  assert.equal(f.slot.read()?.status, "saying")
  assert.deepEqual(f.drafts, [])
  f.say("turn", 1, "Completed phrase for the model")
  await settled()
  assert.equal(f.slot.read()?.status, "queued")
  assert.deepEqual(f.prompts, [])
  f.replying(false)
  // A subsequent finalized turn wakes the controller without waiting for its idle poll.
  f.say("speech_start", 2)
  f.say("turn", 2, "And one more")
  await settled()
  assert.deepEqual(f.prompts, [["Completed phrase for the model And one more",
    {sessionID: "a", status: "sending", text: "Completed phrase for the model And one more"}]])
  f.say("speech_start", 3)
  f.say("partial", 3, "More words while it sends")
  assert.equal(f.slot.read()?.text, "Completed phrase for the model And one more More words while it sends")
  f.admission()
  await settled()
  assert.equal(f.slot.read()?.text, "More words while it sends")
  const stopping = f.mode.stop()
  assert.equal(f.slot.read(), null)
  await stopping
  assert.deepEqual(f.drafts, [["a", "More words while it sends", null]])
})

test("Live route changes hide immediately, restore words only to their original chat, and stay Off", async () => {
  const f = liveFixture()
  await f.mode.start("a")
  f.say("speech_start", 1)
  f.say("partial", 1, "Keep this in chat A")
  assert.equal(f.slot.read()?.text, "Keep this in chat A")
  f.host.navigate({type: "session", sessionID: "b"})
  assert.equal(f.slot.read(), null)
  f.mode.checkRoute()
  await f.mode.stop()
  assert.deepEqual(f.drafts, [["a", "Keep this in chat A", null]])
  f.host.navigate({type: "session", sessionID: "a"})
  assert.equal(f.slot.read(), null)
  assert.equal(f.mode.active, false)
})

test("a final filtered out of sending clears its caption before the draft is restored", async () => {
  const f = liveFixture()
  await f.mode.start("a")
  f.say("speech_start", 1)
  f.say("partial", 1, "Earlier recognition")
  assert.equal(f.slot.read()?.text, "Earlier recognition")
  f.say("turn", 1, "[door slams]")
  assert.deepEqual(f.drafts, [["a", "[door slams]", null]])
  assert.equal(f.slot.read(), null)
  assert.deepEqual(f.prompts, [])
  await f.mode.stop()
})

test("TUI wires the caption during Live only; manual dictation still uses its draft queue", () => {
  // node --test does not load the host's JSX runtime. Check the two actual call
  // sites alongside the fake-host lifecycle test, without spawning a helper.
  const source = readFileSync(new URL("../tui.tsx", import.meta.url), "utf8")
  const manual = source.slice(source.indexOf("async function toggleVoice"), source.indexOf("function stopLiveSpeech"))
  assert.match(manual, /const args = \[\s*"dictate"/)
  assert.match(manual, /event\.event === "partial"[\s\S]*?queueDraft\(context, receipt, draft\)/)
  assert.doesNotMatch(manual, /--partials|registerLiveCaption/)
  assert.match(source, /if \(showCaptions\) args\.push\("--partials"\)/)
  assert.match(source, /liveCapture\(deliver, Boolean\(sessionID && captions\.available\(sessionID\)\)\)/)
  assert.match(source, /captions\.clear\(\)\s+const receipt: DraftReceipt = \{sessionID, text, origin: "live-recovery"\}/)
})
