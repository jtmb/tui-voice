import { test } from "node:test"
import fs from "node:fs"
import { syncBuiltinESMExports } from "node:module"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  READ_ALOUD_DEFAULT,
  READ_ALOUD_FILE_NAME,
  READ_ALOUD_STORE_KEYS,
  isReadAloudUserOrigin,
  planReadAloudWrite,
  reconcileReadAloud,
  shouldAdoptSharedReadAloud,
  shouldAdoptWriteReply,
} from "../src/read_aloud_prefs.ts"
import {
  readAloudFilePath,
  readAloudFileVersion,
  readAloudLockOwnedBy,
  releaseReadAloudLock,
  commitReadAloudUnderLock,
  commitSharedReadAloud,
  commitSharedReadAloudAsync,
  orderReadAloudCommit,
  parseReadAloudRecord,
  readSharedReadAloud,
  writeSharedReadAloud,
} from "../src/read_aloud_file.ts"

const guiSource = readFileSync(new URL("../gui/init.js", import.meta.url), "utf8")
const tuiSource = readFileSync(new URL("../tui.tsx", import.meta.url), "utf8")

test("read-aloud is Off by default and the host store keys are unchanged", () => {
  assert.equal(READ_ALOUD_DEFAULT, false)
  assert.deepEqual(READ_ALOUD_STORE_KEYS, {
    desktop: "plugin.tui-voice.prefs",
    tui: "tui-voice",
  })
  assert.match(tuiSource, /readAloud: false/)
  assert.doesNotMatch(tuiSource, /readAloud: true/)
  assert.match(guiSource, /Store\.Value\("readAloud", false\)/)
  assert.match(guiSource, /Store\.Value\("voice", "heart"\)/)
})

test("a legacy TUI true value migrates to Off instead of re-enabling speech", () => {
  const decision = reconcileReadAloud({readAloud: true, updatedAt: 0}, undefined, "tui")
  assert.equal(decision.readAloud, false)
  assert.equal(decision.origin, "migrate-legacy")
  assert.equal(decision.updatedAt, 0)
  assert.equal(decision.reason, "migrate-legacy")
  assert.equal(decision.writeLocal, true)
  assert.equal(decision.writeShared, true)
})

test("a malformed legacy value never turns speech on", () => {
  for (const legacy of [
    {readAloud: "true"},
    {readAloud: 1},
    {readAloud: true, updatedAt: -1, origin: "tui-footer"},
    {readAloud: true, updatedAt: 10, origin: "auto-read"},
    {},
  ]) {
    const decision = reconcileReadAloud(legacy, undefined, "tui")
    assert.equal(decision.readAloud, false)
    assert.equal(decision.reason, "migrate-legacy")
  }
})

test("an explicit local choice survives startup", () => {
  const decision = reconcileReadAloud({
    readAloud: true, updatedAt: 100, origin: "tui-row",
  }, undefined, "tui")
  assert.equal(decision.readAloud, true)
  assert.equal(decision.origin, "tui-row")
  assert.equal(decision.writeLocal, false)
  assert.equal(decision.writeShared, true)
  assert.equal(decision.reason, "local-newer")
})

test("the newest explicit choice wins across the two surfaces", () => {
  const localNewer = reconcileReadAloud({
    readAloud: false, updatedAt: 200, origin: "desktop-tab",
  }, {
    readAloud: true, updatedAt: 100, origin: "tui-footer", surface: "tui",
  }, "desktop")
  assert.equal(localNewer.readAloud, false)
  assert.equal(localNewer.writeLocal, false)
  assert.equal(localNewer.writeShared, true)

  const sharedNewer = reconcileReadAloud({
    readAloud: false, updatedAt: 100, origin: "desktop-tab",
  }, {
    readAloud: true, updatedAt: 200, origin: "tui-footer", surface: "tui",
  }, "desktop")
  assert.equal(sharedNewer.readAloud, true)
  assert.equal(sharedNewer.writeLocal, true)
  assert.equal(sharedNewer.writeShared, false)
  assert.equal(sharedNewer.reason, "shared-newer")
})

test("an exact timestamp tie follows the shared file", () => {
  const sharedWins = reconcileReadAloud({
    readAloud: false, updatedAt: 300, origin: "desktop-tab",
  }, {
    readAloud: true, updatedAt: 300, origin: "tui-footer", surface: "tui",
  }, "desktop")
  assert.equal(sharedWins.readAloud, true)
  assert.equal(sharedWins.reason, "shared-newer")
})

test("a chosen value always beats a legacy value", () => {
  const decision = reconcileReadAloud({
    readAloud: true, updatedAt: 0,
  }, {
    readAloud: false, updatedAt: 50, origin: "desktop-tab", surface: "desktop",
  }, "tui")
  assert.equal(decision.readAloud, false)
  assert.equal(decision.writeLocal, true)
  assert.equal(decision.reason, "shared-newer")
})

test("only the four user surfaces are legal writers", () => {
  for (const origin of ["pill-row", "desktop-tab", "tui-row", "tui-footer", "command"]) {
    assert.equal(isReadAloudUserOrigin(origin), true)
    const plan = planReadAloudWrite({
      surface: origin.startsWith("tui") ? "tui" : "desktop",
      origin, current: false, next: true, updatedAt: 100,
    })
    assert.equal(plan.ok, true)
    if (plan.ok) assert.equal(plan.state.readAloud, true)
  }
  for (const origin of [
    "auto-read", "mute-resume", "load", "reset-defaults", "render", "migrate-legacy", "unknown", "",
  ]) {
    assert.equal(isReadAloudUserOrigin(origin), false)
    const plan = planReadAloudWrite({
      surface: "tui", origin, current: false, next: true, updatedAt: 100,
    })
    assert.equal(plan.ok, false)
    if (!plan.ok) assert.equal(plan.reason, "not-a-user-origin")
  }
})

test("a write without a change or a timestamp is refused", () => {
  const unchanged = planReadAloudWrite({
    surface: "desktop", origin: "desktop-tab", current: true, next: true, updatedAt: 100,
  })
  assert.equal(unchanged.ok, false)
  if (!unchanged.ok) assert.equal(unchanged.reason, "unchanged")

  const timeless = planReadAloudWrite({
    surface: "tui", origin: "tui-row", current: false, next: true, updatedAt: 0,
  })
  assert.equal(timeless.ok, false)
  if (!timeless.ok) assert.equal(timeless.reason, "missing-time")
})

test("the shared file round-trips and malformed records are ignored", () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-read-aloud-"))
  try {
    const env = {TUI_VOICE_LOG_DIR: root}
    const file = readAloudFilePath(env, "win32", root)
    assert.equal(file, join(root, READ_ALOUD_FILE_NAME))
    assert.equal(readSharedReadAloud(file), null)

    writeSharedReadAloud({
      readAloud: false, updatedAt: 300, origin: "desktop-tab", surface: "desktop",
    }, file)
    assert.deepEqual(readSharedReadAloud(file), {
      readAloud: false, updatedAt: 300, origin: "desktop-tab", surface: "desktop",
    })

    writeFileSync(file, JSON.stringify({readAloud: "yes", updatedAt: 3}))
    assert.equal(readSharedReadAloud(file), null)
    writeFileSync(file, "{not json")
    assert.equal(readSharedReadAloud(file), null)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("the state directory stays portable on both platforms", () => {
  assert.equal(
    readAloudFilePath({LOCALAPPDATA: "C:\\data"}, "win32", "C:\\home"),
    join("C:\\data", "tui-voice", "state", READ_ALOUD_FILE_NAME),
  )
  assert.equal(
    readAloudFilePath({XDG_STATE_HOME: "/state"}, "linux", "/home/person"),
    join("/state", "tui-voice", READ_ALOUD_FILE_NAME),
  )
  assert.equal(
    readAloudFilePath({}, "linux", "/home/person"),
    join("/home/person", ".local", "state", "tui-voice", READ_ALOUD_FILE_NAME),
  )
  assert.equal(
    readAloudFilePath({TUI_VOICE_LOG_DIR: "/override"}, "linux", "/home/person"),
    join("/override", READ_ALOUD_FILE_NAME),
  )
})

test("a migrated file keeps the next startup silent", () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-read-aloud-"))
  try {
    const file = join(root, READ_ALOUD_FILE_NAME)
    const first = reconcileReadAloud({readAloud: true}, undefined, "tui")
    assert.equal(first.readAloud, false)
    writeSharedReadAloud(first, file)

    const second = reconcileReadAloud({readAloud: true}, readSharedReadAloud(file), "tui")
    assert.equal(second.readAloud, false)
    assert.equal(second.reason, "migrate-legacy")
    assert.equal(second.writeShared, false)
    // The migration marker is time 0, so a later real choice always wins.
    const later = reconcileReadAloud({readAloud: true}, readSharedReadAloud(file), "tui")
    assert.equal(later.readAloud, false)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("source audit: no non-user writer remains in either surface", () => {
  // The TUI's old schema default and reset path are the root cause.
  assert.doesNotMatch(tuiSource, /draft\.readAloud = true/)
  assert.doesNotMatch(tuiSource, /readAloudEnabled\(\) \?\? true/)
  const reset = tuiSource.slice(tuiSource.indexOf("async function resetDefaults"),
    tuiSource.indexOf("const rows = () =>"))
  assert.doesNotMatch(reset, /readAloud/)

  // Every TUI read-aloud save goes through the single writer.
  assert.equal((tuiSource.match(/saveSetting\("readAloud"/g) ?? []).length, 1)
  assert.match(tuiSource, /writeReadAloud\(!currently, "tui-footer"\)/)
  assert.match(tuiSource, /writeReadAloud\(!readAloudEnabled\(\), "tui-row"\)/)

  // Desktop 2.6 routes the read-aloud switch through the store; the
  // host-stub behaviour is covered in tests/desktop_overlay.test.mjs.
  assert.match(guiSource, /function setSound\(on\) \{\s+enabled\.Set\(on\)/)
  assert.match(guiSource, /ctx\.AddCommand\(\{ id: "sound", title: "Toggle read-aloud", bind: "ctrl\+alt\+m", run: sound \}\)/)

  // The Read-aloud section only exposes the store, never its own effect.
  assert.match(guiSource, /ui\.switch\(\{ key: "read", checked: enabled\.Get\(\), onChange: e => setSound\(e\.checked\) \}\)/)
})

test("a same-state read-aloud callback cannot flip the setting", () => {
  // The Desktop switch hands the gate the state it was clicked into. Both the
  // real change and the no-op go through the one writer gate.
  const changed = planReadAloudWrite({
    surface: "desktop", origin: "desktop-tab", current: true, next: false, updatedAt: 1234,
  })
  assert.equal(changed.ok, true)
  const noOp = planReadAloudWrite({
    surface: "desktop", origin: "desktop-tab", current: true, next: true, updatedAt: 1234,
  })
  assert.deepEqual(noOp, {ok: false, reason: "unchanged"})
  // And the same no-op is refused on the TUI surface too.
  assert.deepEqual(planReadAloudWrite({
    surface: "tui", origin: "tui-row", current: false, next: false, updatedAt: 1234,
  }), {ok: false, reason: "unchanged"})
})

test("a live surface adopts only a newer marked shared choice", () => {
  const local = {readAloud: false, updatedAt: 100, origin: "desktop-tab", surface: "desktop"}
  assert.equal(shouldAdoptSharedReadAloud(local, {
    readAloud: true, updatedAt: 200, origin: "tui-footer", surface: "tui",
  }), true)
  assert.equal(shouldAdoptSharedReadAloud(local, {
    readAloud: true, updatedAt: 100, origin: "tui-footer", surface: "tui",
  }), true, "an exact tie follows the shared file")
  assert.equal(shouldAdoptSharedReadAloud(local, {
    readAloud: true, updatedAt: 50, origin: "tui-footer", surface: "tui",
  }), false, "an older record never rewinds a newer local choice")
  assert.equal(shouldAdoptSharedReadAloud({
    readAloud: true, updatedAt: 200, origin: "desktop-tab", surface: "desktop",
  }, {
    readAloud: false, updatedAt: 100, origin: "tui-footer", surface: "tui",
  }), false)
  assert.equal(shouldAdoptSharedReadAloud(local, undefined), false)
  assert.equal(shouldAdoptSharedReadAloud(local, {
    readAloud: false, updatedAt: 0, origin: "migrate-legacy", surface: "tui",
  }), false, "a legacy migration never drives live sync")
  // The TUI poll uses this predicate, not an ad-hoc comparison.
  assert.match(tuiSource, /shouldAdoptSharedReadAloud\(local, (?:shared|change\.shared)\)/)
})

test("the persisted record carries exactly the four allowed fields", () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-read-aloud-"))
  try {
    const file = join(root, READ_ALOUD_FILE_NAME)
    // A decision (the old TUI write) must never leak its extras into JSON.
    writeSharedReadAloud({
      readAloud: false, updatedAt: 300, origin: "tui-row", surface: "tui",
      writeLocal: true, writeShared: false, reason: "local-newer",
    } as any, file)
    const raw = JSON.parse(readFileSync(file, "utf8"))
    assert.deepEqual(Object.keys(raw), ["readAloud", "updatedAt", "origin", "surface"])
    assert.deepEqual(readSharedReadAloud(file), {
      readAloud: false, updatedAt: 300, origin: "tui-row", surface: "tui",
    })
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("the reader rejects extra, missing and malformed records", () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-read-aloud-"))
  try {
    const file = join(root, READ_ALOUD_FILE_NAME)
    const good = {readAloud: false, updatedAt: 100, origin: "desktop-tab", surface: "desktop"}
    writeFileSync(file, JSON.stringify(good))
    assert.deepEqual(readSharedReadAloud(file), good)
    assert.deepEqual(parseReadAloudRecord(good), good)
    for (const bad of [
      {...good, reason: "local-newer"},
      {...good, writeLocal: true},
      {readAloud: false, updatedAt: 100, surface: "desktop"},
      {readAloud: false, origin: "desktop-tab", surface: "desktop"},
      {readAloud: false, updatedAt: 100, origin: "auto-read", surface: "desktop"},
      {readAloud: true, updatedAt: 0, origin: "migrate-legacy", surface: "desktop"},
      {readAloud: true, updatedAt: 100, origin: "migrate-legacy", surface: "desktop"},
      {readAloud: false, updatedAt: 1.5, origin: "desktop-tab", surface: "desktop"},
      {readAloud: false, updatedAt: -1, origin: "desktop-tab", surface: "desktop"},
      {readAloud: false, updatedAt: 100, origin: "desktop-tab", surface: "phone"},
      {readAloud: "no", updatedAt: 100, origin: "desktop-tab", surface: "desktop"},
      [],
    ]) {
      writeFileSync(file, JSON.stringify(bad))
      assert.equal(readSharedReadAloud(file), null, JSON.stringify(bad))
      assert.equal(parseReadAloudRecord(bad), null, JSON.stringify(bad))
    }
    // The legacy migration is the one legal time-0 record, and it is Off.
    assert.deepEqual(parseReadAloudRecord({
      readAloud: false, updatedAt: 0, origin: "migrate-legacy", surface: "tui",
    }), {readAloud: false, updatedAt: 0, origin: "migrate-legacy", surface: "tui"})
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("the user-action time orders writes and an older intent is never re-stamped", async () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-read-aloud-"))
  try {
    const file = join(root, READ_ALOUD_FILE_NAME)
    const offAt = Date.now()
    writeSharedReadAloud({
      readAloud: false, updatedAt: offAt, origin: "tui-footer", surface: "tui",
    }, file)

    // The review case: a delayed Desktop On taken before the newer TUI Off is
    // refused even though its value differs. It is never re-stamped to
    // max(now, onDisk + 1, requestedAt) and never wins.
    const replay = await commitSharedReadAloudAsync({
      readAloud: true, requestedAt: offAt - 2000, origin: "desktop-tab", surface: "desktop",
    }, file)
    assert.equal(replay.ok, false)
    if (!replay.ok) {
      assert.equal(replay.error, "stale-intent")
      assert.deepEqual(replay.state, {
        readAloud: false, updatedAt: offAt, origin: "tui-footer", surface: "tui",
      })
    }
    assert.deepEqual(readSharedReadAloud(file), {
      readAloud: false, updatedAt: offAt, origin: "tui-footer", surface: "tui",
    })

    // A newer action is persisted with its own action time, not a future stamp.
    const onAt = offAt + 1000
    const on = await commitSharedReadAloudAsync({
      readAloud: true, requestedAt: onAt, origin: "desktop-tab", surface: "desktop",
    }, file)
    assert.equal(on.ok, true)
    if (!on.ok) return
    assert.equal(on.applied, true)
    assert.equal(on.state.updatedAt, onAt)
    assert.deepEqual(readSharedReadAloud(file), {
      readAloud: true, updatedAt: onAt, origin: "desktop-tab", surface: "desktop",
    })

    // The same value at an older action time is still refused: the time orders
    // the intent, not the value.
    const duplicate = await commitSharedReadAloudAsync({
      readAloud: true, requestedAt: offAt, origin: "desktop-tab", surface: "desktop",
    }, file)
    assert.equal(duplicate.ok, false)
    if (!duplicate.ok) assert.equal(duplicate.error, "stale-intent")
    assert.equal(readSharedReadAloud(file)?.updatedAt, onAt)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("an exact action-time tie keeps the record already on disk", async () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-read-aloud-"))
  try {
    const file = join(root, READ_ALOUD_FILE_NAME)
    const at = Date.now()
    writeSharedReadAloud({
      readAloud: false, updatedAt: at, origin: "tui-footer", surface: "tui",
    }, file)

    const different = await commitSharedReadAloudAsync({
      readAloud: true, requestedAt: at, origin: "desktop-tab", surface: "desktop",
    }, file)
    assert.equal(different.ok, false)
    if (!different.ok) assert.equal(different.error, "stale")

    // A retried request is idempotent at the same action time and value.
    const same = await commitSharedReadAloudAsync({
      readAloud: false, requestedAt: at, origin: "tui-footer", surface: "tui",
    }, file)
    assert.equal(same.ok, true)
    if (same.ok) {
      assert.equal(same.applied, false)
      assert.equal(same.state.updatedAt, at)
    }
    assert.equal(readSharedReadAloud(file)?.readAloud, false)
    assert.equal(readSharedReadAloud(file)?.updatedAt, at)

    // The pure rule agrees, including for an unmarked legacy record at time 0.
    assert.equal(orderReadAloudCommit(null, {
      readAloud: true, requestedAt: at, origin: "desktop-tab", surface: "desktop",
    }).kind, "write")
    assert.equal(orderReadAloudCommit({
      readAloud: false, updatedAt: 0, origin: "migrate-legacy", surface: "tui",
    }, {
      readAloud: true, requestedAt: at, origin: "desktop-tab", surface: "desktop",
    }).kind, "write")
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("true concurrent writers serialize and the newest action time wins", async () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-read-aloud-"))
  try {
    const file = join(root, READ_ALOUD_FILE_NAME)
    const base = Date.now()
    // Eight writers start in the same tick, alternating surfaces and values.
    const replies = await Promise.all(Array.from({length: 8}, (_, index) =>
      commitSharedReadAloudAsync({
        readAloud: index % 2 === 0,
        requestedAt: base + index * 10,
        origin: index % 2 === 0 ? "tui-footer" : "desktop-tab",
        surface: index % 2 === 0 ? "tui" : "desktop",
      }, file)))
    assert.ok(replies.every(reply => reply.ok ||
      reply.error === "stale" || reply.error === "stale-intent"), JSON.stringify(replies))
    // The greatest action time is the record on disk; no write was re-stamped
    // forward and no older value survived a newer one.
    assert.deepEqual(readSharedReadAloud(file), {
      readAloud: false, updatedAt: base + 70, origin: "desktop-tab", surface: "desktop",
    })
    const accepted = replies.filter(reply => reply.ok && reply.applied)
    assert.ok(accepted.length >= 1)
    for (const reply of accepted) {
      // Every accepted state is the request's own action time, never clamped.
      assert.equal(reply.ok, true)
      if (reply.ok) assert.equal((reply.state.updatedAt - base) % 10, 0)
    }

    // Same action time, different values: exactly one wins, deterministically
    // the one that reached the lock first. The rest are refused, never merged.
    const tieAt = base + 1000
    const ties = await Promise.all((["tui-footer", "desktop-tab"] as const).map(origin =>
      commitSharedReadAloudAsync({
        readAloud: origin === "tui-footer",
        requestedAt: tieAt,
        origin,
        surface: origin === "tui-footer" ? "tui" : "desktop",
      }, file)))
    assert.equal(ties.filter(reply => reply.ok && reply.applied).length, 1)
    assert.equal(ties.filter(reply => !reply.ok).length, 1)
    const winner = ties.find(reply => reply.ok && reply.applied)
    assert.ok(winner?.ok)
    const finalTie = readSharedReadAloud(file)
    assert.equal(finalTie?.readAloud, winner?.state.readAloud)
    assert.equal(finalTie?.origin, winner?.state.origin)
    assert.equal(finalTie?.updatedAt, tieAt)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("a contended lock waits asynchronously and never stalls the thread", async () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-read-aloud-"))
  try {
    const file = join(root, READ_ALOUD_FILE_NAME)
    writeFileSync(`${file}.lock`, "", {encoding: "utf8"})
    let ticks = 0
    const timer = setInterval(() => { ticks++ }, 10)
    const at = Date.now()
    const pending = commitSharedReadAloudAsync({
      readAloud: true, requestedAt: at, origin: "desktop-tab", surface: "desktop",
    }, file)

    // The TUI compatibility form never waits; a held lock is reported at once.
    const busy = commitSharedReadAloud({
      readAloud: true, requestedAt: at, origin: "desktop-tab", surface: "desktop",
    }, file)
    assert.equal(busy.ok, false)
    if (!busy.ok) assert.equal(busy.error, "busy")

    await new Promise(done => setTimeout(done, 60))
    assert.ok(ticks >= 2, `the event loop kept running while the lock was held (${ticks})`)
    rmSync(`${file}.lock`, {force: true})
    const reply = await pending
    clearInterval(timer)
    assert.equal(reply.ok, true)
    assert.equal(readSharedReadAloud(file)?.readAloud, true)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("the shared writer has no synchronous Atomics.wait path", () => {
  const source = readFileSync(new URL("../src/read_aloud_file.ts", import.meta.url), "utf8")
  assert.doesNotMatch(source, /Atomics\.wait/)
  // Lock contention is classified by structure, never by comparing a message.
  assert.doesNotMatch(source, /read-aloud lock timeout/)
  assert.doesNotMatch(source, /detail ===/)
  assert.match(source, /kind: "busy"/)
  assert.match(source, /kind: "io"/)
})

test("a write reply older than the adopted record never rewinds the store", () => {
  const adopted = {readAloud: true, updatedAt: 500, origin: "tui-footer", surface: "tui"}
  assert.equal(shouldAdoptWriteReply(adopted, {
    readAloud: false, updatedAt: 400, origin: "desktop-tab", surface: "desktop",
  }), false)
  assert.equal(shouldAdoptWriteReply(adopted, {
    readAloud: false, updatedAt: 500, origin: "desktop-tab", surface: "desktop",
  }), true, "this write's own stamp is safe to adopt")
  assert.equal(shouldAdoptWriteReply(adopted, {
    readAloud: false, updatedAt: 600, origin: "desktop-tab", surface: "desktop",
  }), true)
  assert.equal(shouldAdoptWriteReply(adopted, undefined), false)
  assert.equal(shouldAdoptWriteReply({readAloud: true, updatedAt: 0}, {
    readAloud: false, updatedAt: 0, origin: "migrate-legacy", surface: "desktop",
  }), false, "a legacy record is never adopted")
})

test("a same-value newer action time is a confirm; equal is a no-op", () => {
  const base = {
    surface: "desktop" as const,
    origin: "desktop-tab",
    current: false,
    next: false,
  }
  // Same value, newer action time: the user re-stated Off, so the time persists
  // instead of the write being dropped as `unchanged`.
  const newer = planReadAloudWrite({...base, updatedAt: 2000, currentUpdatedAt: 1000})
  assert.equal(newer.ok, true)
  if (newer.ok) {
    assert.equal(newer.reason, "confirm")
    assert.equal(newer.from, false)
    assert.equal(newer.to, false)
    assert.equal(newer.state.readAloud, false)
    assert.equal(newer.state.updatedAt, 2000)
  }
  // A missing file or legacy Off is time 0, so a real Off action still persists.
  const missing = planReadAloudWrite({...base, updatedAt: 2000, currentUpdatedAt: 0})
  assert.equal(missing.ok, true)
  if (missing.ok) assert.equal(missing.reason, "confirm")
  // Equal time is the idempotent retry, not a confirm.
  assert.deepEqual(
    planReadAloudWrite({...base, updatedAt: 1000, currentUpdatedAt: 1000}),
    {ok: false, reason: "unchanged"},
  )
  // An older same-value intent is submitted so the CAS can return stale-intent
  // with the winner instead of hiding a newer record behind `unchanged`.
  const older = planReadAloudWrite({...base, updatedAt: 500, currentUpdatedAt: 1000})
  assert.equal(older.ok, true)
  if (older.ok) assert.equal(older.reason, "confirm")
  // Without the shared marker, existing callers (the TUI) keep the no-op rule.
  assert.deepEqual(planReadAloudWrite({
    surface: "tui", origin: "tui-row", current: true, next: true, updatedAt: 2000,
  }), {ok: false, reason: "unchanged"})
  // A different value is still a change.
  const change = planReadAloudWrite({
    surface: "desktop", origin: "desktop-tab", current: false, next: true,
    updatedAt: 2000, currentUpdatedAt: 1000,
  })
  assert.equal(change.ok, true)
  if (change.ok) assert.equal(change.reason, "change")
})

test("the poll marker detects a same-size rewrite at the same timestamp", () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-read-aloud-"))
  try {
    const file = join(root, READ_ALOUD_FILE_NAME)
    // Same field lengths and the same persisted time; only the legal origin
    // changes, so size and mtime alone cannot tell the records apart.
    const first = {readAloud: false, updatedAt: 1000, origin: "tui-row", surface: "tui"}
    const second = {readAloud: false, updatedAt: 1000, origin: "command", surface: "tui"}
    const stamp = new Date(1_700_000_000_000)
    writeFileSync(file, JSON.stringify(first) + "\n")
    utimesSync(file, stamp, stamp)
    const size = statSync(file).size
    const mtime = statSync(file).mtimeMs
    const before = readAloudFileVersion(file)
    writeFileSync(file, JSON.stringify(second) + "\n")
    utimesSync(file, stamp, stamp)
    assert.equal(statSync(file).size, size, "the rewrite has the same size")
    assert.equal(statSync(file).mtimeMs, mtime, "and the same observed mtime")
    assert.notEqual(readAloudFileVersion(file), before)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("a reclaimed lock aborts the write instead of overwriting the new owner", () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-read-aloud-"))
  try {
    const file = join(root, READ_ALOUD_FILE_NAME)
    const lock = `${file}.lock`
    writeSharedReadAloud({
      readAloud: true, updatedAt: 1000, origin: "tui-footer", surface: "tui",
    }, file)
    writeFileSync(lock, "another-writer-token")
    assert.equal(readAloudLockOwnedBy(lock, "our-token"), false)
    const refused = commitReadAloudUnderLock({
      readAloud: false, requestedAt: 2000, origin: "desktop-tab", surface: "desktop",
    }, file, "our-token")
    assert.equal(refused.ok, false)
    if (!refused.ok) assert.equal(refused.error, "busy")
    assert.equal(readFileSync(lock, "utf8"), "another-writer-token", "the lock is not stolen")
    assert.equal(readSharedReadAloud(file)?.readAloud, true, "nothing was overwritten")
    // The owner token is the write authority: the same commit proceeds when the
    // lock still contains it.
    writeFileSync(lock, "our-token")
    const applied = commitReadAloudUnderLock({
      readAloud: false, requestedAt: 2000, origin: "desktop-tab", surface: "desktop",
    }, file, "our-token")
    assert.equal(applied.ok, true)
    assert.equal(readSharedReadAloud(file)?.readAloud, false)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("release removes only a lock that still contains this writer's token", () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-read-aloud-"))
  try {
    const lock = join(root, "read-aloud.json.lock")
    writeFileSync(lock, "another-writer-token")
    assert.equal(releaseReadAloudLock(lock, "our-token"), false)
    assert.equal(readFileSync(lock, "utf8"), "another-writer-token")
    writeFileSync(lock, "our-token")
    assert.equal(releaseReadAloudLock(lock, "our-token"), true)
    assert.equal(existsSync(lock), false)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("a lock held past the deadline is busy, does not stall, and is not stolen", async () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-read-aloud-"))
  try {
    const file = join(root, READ_ALOUD_FILE_NAME)
    const lock = `${file}.lock`
    writeFileSync(lock, "other-writer")
    let ticks = 0
    const timer = setInterval(() => { ticks++ }, 50)
    const started = Date.now()
    const reply = await commitSharedReadAloudAsync({
      readAloud: true, requestedAt: Date.now(), origin: "desktop-tab", surface: "desktop",
    }, file)
    const elapsed = Date.now() - started
    clearInterval(timer)
    assert.equal(reply.ok, false)
    if (!reply.ok) {
      assert.equal(reply.error, "busy")
      assert.match(reply.detail ?? "", /held by another writer/)
    }
    assert.ok(elapsed >= 700, `the async wait covered the lock deadline (${elapsed} ms)`)
    assert.ok(ticks >= 5, `the event loop kept running during the wait (${ticks} ticks)`)
    assert.equal(readFileSync(lock, "utf8"), "other-writer", "the held lock was not stolen")
    assert.equal(readSharedReadAloud(file), null, "a busy result persists nothing")
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("a lock acquisition error is io, not contention", async () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-read-aloud-"))
  try {
    const blocked = join(root, "blocked")
    writeFileSync(blocked, "not a directory")
    const reply = await commitSharedReadAloudAsync({
      readAloud: true, requestedAt: Date.now(), origin: "desktop-tab", surface: "desktop",
    }, join(blocked, READ_ALOUD_FILE_NAME))
    assert.equal(reply.ok, false)
    if (!reply.ok) {
      assert.equal(reply.error, "io")
      assert.notEqual(reply.error, "busy")
    }
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("Windows lock open retries transient EPERM but preserves persistent io", {skip:process.platform!=="win32"}, async t => {
  const dir=mkdtempSync(join(tmpdir(),"voice-lock-open-"))
  const file=join(dir,READ_ALOUD_FILE_NAME)
  const open=fs.openSync
  let attempts=0
  let persistent=false
  try {
    t.mock.method(fs,"openSync",(...args:Parameters<typeof open>)=>{
      if(args[0]===file+".lock" && args[1]==="wx" && (++attempts===1 || persistent))
        throw Object.assign(new Error("lock open denied"),{code:"EPERM",syscall:"open",path:args[0]})
      return open(...args)
    })
    syncBuiltinESMExports()
    const request={readAloud:true,requestedAt:Date.now(),origin:"desktop-tab",surface:"desktop"} as const
    assert.equal((await commitSharedReadAloudAsync(request,file)).ok,true)
    assert.equal(attempts,2)
    persistent=true
    const result=await commitSharedReadAloudAsync({...request,requestedAt:request.requestedAt+1,readAloud:false},file)
    assert.equal(result.ok,false)
    if(!result.ok) assert.equal(result.error,"io")
    assert.equal(readSharedReadAloud(file)?.readAloud,true)
  } finally {
    t.mock.restoreAll()
    syncBuiltinESMExports()
    rmSync(dir,{recursive:true,force:true})
  }
})

test("separate processes serialize through the real cross-process lock", async () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-xproc-"))
  try {
    const file = join(root, READ_ALOUD_FILE_NAME)
    const fixture = join(root, "child.mjs")
    const children = 4
    const rounds = 3
    const base = Date.now()
    const finalAt = base + (rounds - 1) * 1000
    const ready = Array.from({length: children}, (_, index) => join(root, `ready-${index}`))
    const results = Array.from({length: children}, (_, index) => join(root, `result-${index}`))
    const go = join(root, "go")
    writeFileSync(fixture, [
      'const { commitSharedReadAloudAsync } = await import(process.env.READ_ALOUD_MODULE)',
      'const { existsSync, writeFileSync } = await import("node:fs")',
      'const file = process.env.READ_ALOUD_FILE',
      'const index = Number(process.env.READ_ALOUD_INDEX)',
      'const base = Number(process.env.READ_ALOUD_BASE)',
      'const rounds = Number(process.env.READ_ALOUD_ROUNDS)',
      'writeFileSync(process.env.READ_ALOUD_READY, "")',
      'while (!existsSync(process.env.READ_ALOUD_GO)) {',
      '  await new Promise(done => setTimeout(done, 5))',
      '}',
      'const replies = []',
      'for (let round = 0; round < rounds; round++) {',
      '  const at = base + round * 1000',
      '  const reply = await commitSharedReadAloudAsync({',
      '    readAloud: (index + round) % 2 === 0,',
      '    requestedAt: at,',
      '    origin: index % 2 === 0 ? "tui-footer" : "desktop-tab",',
      '    surface: index % 2 === 0 ? "tui" : "desktop",',
      '  }, file)',
      '  replies.push({ at, reply })',
      '}',
      'writeFileSync(process.env.READ_ALOUD_RESULT, JSON.stringify({ index, replies }))',
    ].join("\n"))

    const run = (index: number) => new Promise<{index: number; replies: Array<{at: number; reply: any}>}>(
      (resolve, reject) => {
        const child = spawn(process.execPath, ["--experimental-strip-types", fixture], {
          env: {
            ...process.env,
            READ_ALOUD_MODULE: new URL("../src/read_aloud_file.ts", import.meta.url).href,
            READ_ALOUD_FILE: file,
            READ_ALOUD_INDEX: String(index),
            READ_ALOUD_BASE: String(base),
            READ_ALOUD_ROUNDS: String(rounds),
            READ_ALOUD_READY: ready[index],
            READ_ALOUD_RESULT: results[index],
            READ_ALOUD_GO: go,
          },
          stdio: "ignore",
          windowsHide: true,
        })
        const timer = setTimeout(() => {
          child.kill()
          reject(new Error(`child ${index} timed out`))
        }, 20_000)
        child.on("error", error => { clearTimeout(timer); reject(error) })
        child.on("close", code => {
          clearTimeout(timer)
          if (code !== 0) {
            reject(new Error(`child ${index} exited ${code}`))
            return
          }
          try {
            resolve(JSON.parse(readFileSync(results[index], "utf8")))
          } catch (error) {
            reject(error)
          }
        })
      },
    )

    const pending = Promise.all(Array.from({length: children}, (_, index) => run(index)))
    const deadline = Date.now() + 15_000
    while (!ready.every(path => existsSync(path))) {
      if (Date.now() > deadline) throw new Error("children did not reach the barrier")
      await new Promise(done => setTimeout(done, 10))
    }
    writeFileSync(go, "")
    const outputs = await pending

    const all = outputs.flatMap(output => output.replies)
    assert.equal(all.length, children * rounds)
    for (const item of all) {
      const reply = item.reply
      assert.ok(reply.ok || reply.error === "stale" || reply.error === "stale-intent" ||
        reply.error === "busy", JSON.stringify(reply))
      if (reply.ok) {
        assert.equal(reply.state.updatedAt, item.at, "no write is re-stamped forward")
      } else {
        assert.notEqual(reply.error, "io")
      }
    }

    // Every round is an exact action-time tie. Exactly one process may apply a
    // record at one action time; the rest are refused or skipped. Removing the
    // cross-process lock lets two processes both read and both apply.
    for (let round = 0; round < rounds; round++) {
      const at = base + round * 1000
      const group = all.filter(item => item.at === at)
      assert.equal(group.length, children)
      const applied = group.filter(item => item.reply.ok && item.reply.applied)
      assert.equal(applied.length, 1, JSON.stringify(group))
      assert.equal(applied[0].reply.state.updatedAt, at)
    }
    // The last round is the final tie; it is also exactly one applied record.
    const finalGroup = all.filter(item => item.at === finalAt)
    const finalApplied = finalGroup.filter(item => item.reply.ok && item.reply.applied)
    assert.equal(finalApplied.length, 1)
    const final = readSharedReadAloud(file)
    assert.ok(final)
    assert.equal(final.updatedAt, finalAt)
    assert.equal(final.readAloud, finalApplied[0].reply.state.readAloud)
    assert.equal(final.origin, finalApplied[0].reply.state.origin)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("the migration never overwrites a real choice and keeps a failed write visible", () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-read-aloud-"))
  try {
    const file = join(root, READ_ALOUD_FILE_NAME)
    writeSharedReadAloud({
      readAloud: true, updatedAt: Date.now(), origin: "tui-row", surface: "tui",
    }, file)
    const blocked = commitSharedReadAloud({
      readAloud: false, requestedAt: 0, origin: "migrate-legacy", surface: "desktop",
    }, file)
    assert.equal(blocked.ok, false)
    if (!blocked.ok) assert.equal(blocked.error, "stale")
    assert.equal(readSharedReadAloud(file)?.readAloud, true)

    const migrated = commitSharedReadAloud({
      readAloud: false, requestedAt: 0, origin: "migrate-legacy", surface: "tui",
    }, join(root, "fresh.json"))
    assert.equal(migrated.ok, true)
    if (migrated.ok) assert.equal(migrated.state.readAloud, false)

    // A real filesystem failure is a visible failure, never a reported success.
    const blocker = join(root, "blocked")
    writeFileSync(blocker, "not a directory")
    const failed = commitSharedReadAloud({
      readAloud: false, requestedAt: Date.now(), origin: "desktop-tab", surface: "desktop",
    }, join(blocker, READ_ALOUD_FILE_NAME))
    assert.equal(failed.ok, false)
    if (!failed.ok) assert.equal(failed.error, "io")
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})
