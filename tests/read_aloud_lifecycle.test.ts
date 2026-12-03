import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  DeferredReadAloudResume,
  READ_ALOUD_PERSIST_FAILURE,
  applyReadAloudToggle,
  commitStartupReadAloud,
  pollReadAloudChange,
  readAloudAdoptionDecision,
  readAloudSpeechContext,
  readAloudStartupFollowUp,
  readAloudToggleAction,
  readAloudToggleToast,
  readReadAloudStartupSnapshot,
} from "../src/read_aloud_lifecycle.ts"
import { LiveConversationMode } from "../live_mode.ts"
import { commitSharedReadAloudAsync, readSharedReadAloud, writeSharedReadAloud } from "../src/read_aloud_file.ts"
import {
  reconcileReadAloud,
  shouldAdoptSharedReadAloud,
  type ReadAloudState,
} from "../src/read_aloud_prefs.ts"

const tuiSource = readFileSync(new URL("../tui.tsx", import.meta.url), "utf8")

function withStateDir() {
  const dir = mkdtempSync(join(tmpdir(), "tui-voice-read-aloud-lifecycle-"))
  return {dir, file: join(dir, "read-aloud.json"), done: () => rmSync(dir, {recursive: true, force: true})}
}

test("a Desktop choice during the startup gap wins over the older snapshot", async () => {
  const state = withStateDir()
  try {
    const localAt = Date.now() - 1000
    // The snapshot says Off (older); the local TUI marker is a newer On, so the
    // startup plan would mirror it.
    writeSharedReadAloud({
      readAloud: false, updatedAt: localAt - 2000, origin: "desktop-tab", surface: "desktop",
    }, state.file)
    const snapshot = readReadAloudStartupSnapshot(state.file)
    const decision = reconcileReadAloud({
      readAloud: true, updatedAt: localAt, origin: "tui-row", surface: "tui",
    }, snapshot.shared, "tui")
    assert.equal(decision.writeShared, true)
    assert.equal(decision.reason, "local-newer")

    // The gap: a Desktop user action newer than the local marker lands while
    // the TUI is still awaiting its host-store update.
    const desktopAt = localAt + 1000
    const gap = await commitSharedReadAloudAsync({
      readAloud: false, requestedAt: desktopAt, origin: "desktop-tab", surface: "desktop",
    }, state.file)
    assert.equal(gap.ok, true)

    const startup = await commitStartupReadAloud(snapshot, decision, state.file)
    assert.equal(startup.kind, "adopt")
    if (startup.kind === "adopt") {
      assert.equal(startup.snapshotStale, true)
      assert.equal(startup.state.readAloud, false)
      assert.equal(startup.state.updatedAt, desktopAt)
    }
    // The older snapshot never overwrote the newer concurrent choice.
    assert.deepEqual(readSharedReadAloud(state.file), {
      readAloud: false, updatedAt: desktopAt, origin: "desktop-tab", surface: "desktop",
    })
  } finally {
    state.done()
  }
})

test("a startup mirror with no gap still persists the newer local action", async () => {
  const state = withStateDir()
  try {
    const sharedAt = Date.now() - 2000
    writeSharedReadAloud({
      readAloud: false, updatedAt: sharedAt, origin: "desktop-tab", surface: "desktop",
    }, state.file)
    const snapshot = readReadAloudStartupSnapshot(state.file)
    const localAt = Date.now()
    const decision = reconcileReadAloud({
      readAloud: true, updatedAt: localAt, origin: "tui-row", surface: "tui",
    }, snapshot.shared, "tui")
    const startup = await commitStartupReadAloud(snapshot, decision, state.file)
    assert.equal(startup.kind, "commit")
    if (startup.kind === "commit") {
      assert.equal(startup.snapshotStale, false)
      assert.equal(startup.commit.ok, true)
      if (startup.commit.ok) assert.equal(startup.commit.applied, true)
    }
    assert.deepEqual(readSharedReadAloud(state.file), {
      readAloud: true, updatedAt: localAt, origin: "tui-row", surface: "tui",
    })
  } finally {
    state.done()
  }
})

test("write order is not authority: an older gap record loses the action-time CAS", async () => {
  const state = withStateDir()
  try {
    const localAt = Date.now() + 2000
    writeSharedReadAloud({
      readAloud: false, updatedAt: localAt - 4000, origin: "desktop-tab", surface: "desktop",
    }, state.file)
    const snapshot = readReadAloudStartupSnapshot(state.file)
    const decision = reconcileReadAloud({
      readAloud: false, updatedAt: localAt, origin: "tui-footer", surface: "tui",
    }, snapshot.shared, "tui")
    assert.equal(decision.writeShared, true)

    // A later write whose user action is older must not win just by arriving
    // last.
    const gap = await commitSharedReadAloudAsync({
      readAloud: true, requestedAt: localAt - 1000, origin: "desktop-tab", surface: "desktop",
    }, state.file)
    assert.equal(gap.ok, true)

    const startup = await commitStartupReadAloud(snapshot, decision, state.file)
    assert.equal(startup.kind, "commit")
    if (startup.kind === "commit") assert.equal(startup.commit.ok, true)
    assert.deepEqual(readSharedReadAloud(state.file), {
      readAloud: false, updatedAt: localAt, origin: "tui-footer", surface: "tui",
    })
  } finally {
    state.done()
  }
})

test("an exact action-time tie in the gap keeps the record on disk", async () => {
  const state = withStateDir()
  try {
    const at = Date.now()
    writeSharedReadAloud({
      readAloud: false, updatedAt: at - 2000, origin: "desktop-tab", surface: "desktop",
    }, state.file)
    const snapshot = readReadAloudStartupSnapshot(state.file)
    const decision = reconcileReadAloud({
      readAloud: true, updatedAt: at, origin: "tui-row", surface: "tui",
    }, snapshot.shared, "tui")

    const gap = await commitSharedReadAloudAsync({
      readAloud: false, requestedAt: at, origin: "desktop-tab", surface: "desktop",
    }, state.file)
    assert.equal(gap.ok, true)

    const startup = await commitStartupReadAloud(snapshot, decision, state.file)
    assert.equal(startup.kind, "adopt")
    if (startup.kind === "adopt") assert.equal(startup.state.readAloud, false)
    assert.equal(readSharedReadAloud(state.file)?.readAloud, false)
    assert.equal(readSharedReadAloud(state.file)?.updatedAt, at)
  } finally {
    state.done()
  }
})

test("a transient lock during the startup commit is retried, never reported busy", async () => {
  const state = withStateDir()
  try {
    const snapshot = readReadAloudStartupSnapshot(state.file)
    const at = Date.now()
    const decision = reconcileReadAloud({
      readAloud: true, updatedAt: at, origin: "tui-row", surface: "tui",
    }, snapshot.shared, "tui")
    writeFileSync(`${state.file}.lock`, "", {encoding: "utf8"})
    let ticks = 0
    const timer = setInterval(() => { ticks++ }, 10)
    try {
      const pending = commitStartupReadAloud(snapshot, decision, state.file)
      await new Promise(done => setTimeout(done, 60))
      assert.ok(ticks >= 2, `the TUI event loop kept running while the lock was held (${ticks})`)
      rmSync(`${state.file}.lock`, {force: true})
      const startup = await pending
      assert.equal(startup.kind, "commit")
      if (startup.kind === "commit") {
        assert.equal(startup.commit.ok, true)
        if (startup.commit.ok) assert.equal(startup.commit.state.readAloud, true)
      }
    } finally {
      clearInterval(timer)
    }
  } finally {
    state.done()
  }
})

test("Off stops ordinary playback even while Live is busy", () => {
  // The W3c low finding: a remote Off while Live was busy returned before the
  // stop, so ordinary read-aloud kept speaking. Off now always stops.
  assert.equal(readAloudToggleAction({enabled: false, previous: true, liveBusy: true}), "stop")
  assert.equal(readAloudToggleAction({enabled: false, previous: true, liveBusy: false}), "stop")
  // On while Live is busy defers only the resume; Off is never deferred.
  assert.equal(readAloudToggleAction({enabled: true, previous: false, liveBusy: true}), "defer-resume")
  assert.equal(readAloudToggleAction({enabled: true, previous: false, liveBusy: false}), "resume")
  assert.equal(readAloudToggleAction({enabled: true, previous: null, liveBusy: true}), "observe")
  assert.equal(readAloudToggleAction({enabled: true, previous: true, liveBusy: true}), "none")

  // The TUI effect uses this decision, calls the ordinary interrupt path and
  // never Live's own stop. Live's speech stays separate. Off's cancel-before-
  // interrupt order is covered behaviorally below.
  assert.match(tuiSource, /applyReadAloudToggle\(\{/)
  const effect = tuiSource.slice(tuiSource.indexOf("applyReadAloudToggle({"),
    tuiSource.indexOf("createEffect", tuiSource.indexOf("applyReadAloudToggle({")))
  assert.match(effect, /cancel: \(\) => deferredReadAloudResume\.cancel\(\)/)
  assert.match(effect, /interrupt: \(\) => interruptSpeech\(\)/)
  assert.match(effect, /liveBusy: Boolean\(liveMode\?\.busy\) \|\| livePreparing\(\)/)
  assert.doesNotMatch(effect, /stopLiveSpeech/)
})

test("Off cancels the deferred resume before stopping ordinary speech", () => {
  const calls: string[] = []
  const reply = {text: "interrupted"}
  const run = (enabled: boolean, previous: boolean, liveBusy: boolean,
    interrupted: typeof reply | null) => applyReadAloudToggle({
    enabled, previous, liveBusy, interrupted,
    cancel: () => calls.push("cancel"),
    interrupt: () => calls.push("interrupt"),
    defer: value => calls.push("defer:" + value.text),
    resume: value => calls.push("resume:" + (value?.text ?? "none")),
  })

  // Off while Live is busy: the pending resume dies first, then ordinary
  // playback stops. Live's own stop is not in this path at all.
  assert.equal(run(false, true, true, reply), "stop")
  assert.deepEqual(calls, ["cancel", "interrupt"])
  calls.length = 0

  // On while busy only defers; it never stops or speaks anything.
  assert.equal(run(true, false, true, reply), "defer-resume")
  assert.deepEqual(calls, ["defer:interrupted"])
  calls.length = 0

  // On while idle supersedes any stale pending and resumes the reply.
  assert.equal(run(true, false, false, reply), "resume")
  assert.deepEqual(calls, ["cancel", "resume:interrupted"])
  calls.length = 0

  // No interrupted reply means nothing to defer.
  assert.equal(run(true, false, true, null), "defer-resume")
  assert.deepEqual(calls, [])
  calls.length = 0

  // Observe and no-op runs never touch the speech path.
  assert.equal(run(true, true, true, reply), "none")
  assert.deepEqual(calls, [])
})

test("a deferred resume fires once when Live goes idle", () => {
  const resume = new DeferredReadAloudResume<{text: string}>()
  const reply = {text: "the interrupted ordinary reply"}
  assert.equal(resume.defer(reply, "session:chat-a|local/chat|"), true)
  assert.equal(resume.pending, true)
  assert.equal(resume.settle({enabled: true, context: "session:chat-a|local/chat|"}), reply)
  assert.equal(resume.pending, false)
  // A second idle reason, from the same or a later run, cannot fire again.
  assert.equal(resume.settle({enabled: true, context: "session:chat-a|local/chat|"}), null)
})

test("Off consumes a deferred resume without speaking", () => {
  const resume = new DeferredReadAloudResume<{text: string}>()
  resume.defer({text: "interrupted"}, "ctx")
  assert.equal(resume.settle({enabled: false, context: "ctx"}), null)
  // The entry is gone, not merely skipped: a later On cannot revive it.
  assert.equal(resume.pending, false)
  assert.equal(resume.settle({enabled: true, context: "ctx"}), null)
})

test("a chat, model or variant change cancels a deferred resume", () => {
  const chatA = readAloudSpeechContext({type: "session", sessionID: "chat-a"},
    {providerID: "local", modelID: "chat"})
  assert.equal(chatA, "session:chat-a|local/chat|")
  assert.notEqual(readAloudSpeechContext({type: "session", sessionID: "chat-b"},
    {providerID: "local", modelID: "chat"}), chatA)
  assert.notEqual(readAloudSpeechContext({type: "session", sessionID: "chat-a"},
    {providerID: "local", modelID: "other"}), chatA)
  assert.notEqual(readAloudSpeechContext({type: "session", sessionID: "chat-a"},
    {providerID: "local", modelID: "chat", variant: "fast"}), chatA)
  assert.equal(readAloudSpeechContext({type: "home"}), "route:none")

  const resume = new DeferredReadAloudResume<{text: string}>()
  resume.defer({text: "interrupted"}, chatA)
  resume.retain("session:chat-b|local/chat|")
  assert.equal(resume.pending, false)
  // Even if the user navigates back, the retired reply does not return.
  resume.retain(chatA)
  assert.equal(resume.settle({enabled: true, context: chatA}), null)

  const mismatch = new DeferredReadAloudResume<{text: string}>()
  mismatch.defer({text: "interrupted"}, chatA)
  assert.equal(mismatch.settle({enabled: true, context: "session:chat-b|local/chat|"}), null)
})

test("a second Live run and a missing reply both cancel the resume", () => {
  const resume = new DeferredReadAloudResume<{text: string}>()
  resume.defer({text: "interrupted"}, "ctx")
  resume.liveStarted()
  assert.equal(resume.pending, false)
  assert.equal(resume.settle({enabled: true, context: "ctx"}), null)

  const empty = new DeferredReadAloudResume<{text: string}>()
  assert.equal(empty.defer(null, "ctx"), false)
  assert.equal(empty.defer(undefined, "ctx"), false)
  assert.equal(empty.settle({enabled: true, context: "ctx"}), null)
})

function fakeLive(onIdle: () => void) {
  const adapter: any = {
    snapshot: (_sessionID: string, options: {signal: AbortSignal}) => new Promise((_, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("aborted")), {once: true})
    }),
    currentSession: () => "chat-a",
    subscribe: () => () => {},
  }
  const audio: any = {
    listen: () => ({done: Promise.resolve(), stop() {}, cancel() {}}),
    speak: async () => {},
    stopSpeech() {},
    warm() {},
  }
  return new LiveConversationMode(adapter, audio, {
    active() {}, state() {}, error() {}, restoreDraft() {}, onIdle,
  })
}

test("Live reports idle through the hook once per run", async () => {
  let idles = 0
  const mode = fakeLive(() => { idles++ })
  const first = mode.start("chat-a")
  await Promise.all([first, mode.stop()])
  assert.equal(idles, 1)
  assert.equal(mode.busy, false)
  // A second run has its own single idle edge.
  const second = mode.start("chat-a")
  await Promise.all([second, mode.stop()])
  assert.equal(idles, 2)
})

test("a reply deferred during Live is resumed once from the idle hook", async () => {
  const resume = new DeferredReadAloudResume<{text: string}>()
  const spoken: string[] = []
  const mode = fakeLive(() => {
    const pending = resume.settle({enabled: true, context: "ctx"})
    if (pending) spoken.push(pending.text)
  })
  resume.defer({text: "interrupted"}, "ctx")
  const starting = mode.start("chat-a")
  await Promise.all([starting, mode.stop()])
  assert.deepEqual(spoken, ["interrupted"])
  // Stopping an idle mode must not deliver a second idle edge.
  await mode.stop()
  assert.deepEqual(spoken, ["interrupted"])
})

test("a newer user toggle beats a slower poll adoption", () => {
  const local = {readAloud: true, updatedAt: 3000, origin: "tui-footer", surface: "tui"} as const
  const shared: ReadAloudState = {
    readAloud: true, updatedAt: 2000, origin: "desktop-tab", surface: "desktop",
  }
  // The poll captured token 6; the user toggle moved it to 7 while the read
  // waited. The stale poll must not write at all.
  assert.equal(readAloudAdoptionDecision({token: 6, currentToken: 7, local, shared}), "stale-token")
  // Even with an unchanged token, a reply older than the store loses.
  assert.equal(readAloudAdoptionDecision({token: 7, currentToken: 7, local, shared}), "newer-local")
  // A genuinely newer shared choice still adopts.
  assert.equal(readAloudAdoptionDecision({
    token: 7, currentToken: 7, local, shared: {...shared, updatedAt: 4000},
  }), "adopt")
  // An equal reply time is this adoption's own record and is safe.
  assert.equal(readAloudAdoptionDecision({
    token: 7, currentToken: 7, local, shared: {...shared, updatedAt: 3000},
  }), "adopt")
})

test("a startup commit refused by a newer record adopts the winner", () => {
  const winner: ReadAloudState = {
    readAloud: true, updatedAt: 5000, origin: "desktop-tab", surface: "desktop",
  }
  assert.deepEqual(readAloudStartupFollowUp({kind: "adopt", state: winner, snapshotStale: true}),
    {kind: "adopt", state: winner})
  assert.deepEqual(readAloudStartupFollowUp({
    kind: "commit", snapshotStale: false,
    commit: {ok: false, error: "stale-intent", state: winner},
  }), {kind: "adopt", state: winner})
  const applied: ReadAloudState = {
    readAloud: false, updatedAt: 7000, origin: "tui-row", surface: "tui",
  }
  assert.deepEqual(readAloudStartupFollowUp({
    kind: "commit", snapshotStale: false,
    commit: {ok: true, applied: true, state: applied},
  }), {kind: "none"})
  // An exact-tie loss is already resolved by the shared file.
  assert.deepEqual(readAloudStartupFollowUp({
    kind: "commit", snapshotStale: true, commit: {ok: false, error: "stale"},
  }), {kind: "none"})
  // A real failure stays visible.
  assert.deepEqual(readAloudStartupFollowUp({
    kind: "commit", snapshotStale: false, commit: {ok: false, error: "io", detail: "disk"},
  }), {kind: "failure", error: "io", detail: "disk"})
  assert.deepEqual(readAloudStartupFollowUp({kind: "none"}), {kind: "none"})
})

test("the poll sees a gap write when startup committed nothing", async () => {
  const state = withStateDir()
  try {
    const at = Date.now() - 1000
    writeSharedReadAloud({
      readAloud: false, updatedAt: at, origin: "tui-row", surface: "tui",
    }, state.file)
    const snapshot = readReadAloudStartupSnapshot(state.file)
    const decision = reconcileReadAloud({
      readAloud: false, updatedAt: at, origin: "tui-row", surface: "tui",
    }, snapshot.shared, "tui")
    assert.equal(decision.writeShared, false)
    const startup = await commitStartupReadAloud(snapshot, decision, state.file)
    assert.equal(startup.kind, "none")

    // A Desktop write lands after the snapshot and after the no-op commit.
    const gapAt = at + 500
    writeSharedReadAloud({
      readAloud: true, updatedAt: gapAt, origin: "desktop-tab", surface: "desktop",
    }, state.file)
    const change = pollReadAloudChange(snapshot.version, state.file)
    assert.ok(change)
    assert.equal(change!.shared?.readAloud, true)
    assert.equal(change!.shared?.updatedAt, gapAt)
    assert.equal(shouldAdoptSharedReadAloud({
      readAloud: false, updatedAt: at, origin: "tui-row",
    }, change!.shared), true)
    // The advanced baseline is quiet on the next tick.
    assert.equal(pollReadAloudChange(change!.version, state.file), null)
  } finally {
    state.done()
  }
})

test("a failed persist is shown as an error, never as success", () => {
  const failed = readAloudToggleToast({changed: false, enabled: true})
  assert.equal(failed.variant, "error")
  assert.equal(failed.message, READ_ALOUD_PERSIST_FAILURE)
  assert.match(failed.message, /not saved/)
  assert.deepEqual(readAloudToggleToast({changed: true, enabled: true}),
    {message: "Read-aloud muted.", variant: "info"})
  assert.deepEqual(readAloudToggleToast({changed: true, enabled: false}),
    {message: "Read-aloud on.", variant: "success"})
  // The footer toggle uses this decision instead of reporting success twice.
  const mute = tuiSource.slice(tuiSource.indexOf("async function toggleMute"),
    tuiSource.indexOf("function interruptSpeech"))
  assert.match(mute, /readAloudToggleToast\(\{changed, enabled: currently\}\)/)
  assert.match(mute, /toast\(context, notice\.message, notice\.variant\)/)
})

test("the TUI wires the deferred resume to Live idle and dispose", () => {
  assert.match(tuiSource, /defer: reply => \{[\s\S]*?const contextID = readAloudContext\(context\)[\s\S]*?if \(contextID === "route:none"\) return[\s\S]*?deferredReadAloudResume\.defer\(reply, contextID\)/)
  assert.match(tuiSource, /resume: pending => resumeInterruptedSpeech\(context, pending\)/)
  assert.match(tuiSource, /onIdle: \(\) => \{[\s\S]*?deferredReadAloudResume\.settle\(\{[\s\S]*?enabled: readAloudEnabled\(\),[\s\S]*?context: readAloudContext\(context\),/)
  assert.match(tuiSource, /resumeInterruptedSpeech\(context, pending\)/)
  assert.match(tuiSource, /deferredReadAloudResume\.liveStarted\(\)/)
  assert.match(tuiSource, /deferredReadAloudResume\.retain\(readAloudContext\(context\)\)/)
  assert.match(tuiSource, /clearInterval\(readAloudTimer\)[\s\S]*?deferredReadAloudResume\.cancel\(\)/)
  const liveSource = readFileSync(new URL("../live_mode.ts", import.meta.url), "utf8")
  assert.match(liveSource, /onIdle\?\(\): void/)
  assert.match(liveSource, /if \(this\.run === run\) \{[\s\S]*?this\.hooks\.state\(run\.failed \? "error" : "idle"\)[\s\S]*?this\.hooks\.onIdle\?\.\(\)/)
})

test("a poll adoption re-checks the token at the store write", () => {
  const adopt = tuiSource.slice(tuiSource.indexOf("async function adoptSharedReadAloud"),
    tuiSource.indexOf(" * The TUI's only read-aloud writer."))
  assert.match(adopt, /const token = readAloudSeq/)
  assert.match(adopt, /await enqueueReadAloudWrite\(async \(\) => \{/)
  assert.match(adopt, /readAloudAdoptionDecision\(\{[\s\S]*?token,[\s\S]*?currentToken: readAloudSeq,[\s\S]*?local: storedReadAloud\(\),[\s\S]*?shared: state,/)
  assert.match(adopt, /if \(decision !== "adopt"\)/)
})

test("the TUI startup uses the pre-await snapshot and both commits are async", () => {
  assert.match(tuiSource, /startupSnapshot = readReadAloudStartupSnapshot\(\)/)
  assert.match(tuiSource, /let sharedVersion = startupSnapshot\.version/)
  assert.match(tuiSource, /await commitStartupReadAloud\(startupSnapshot, decision\)/)
  // No synchronous commit remains in either call site: contention is retried.
  assert.doesNotMatch(tuiSource, /[^A-Za-z]commitSharedReadAloud\(/)
  assert.match(tuiSource, /await commitSharedReadAloudAsync\(/)
})
