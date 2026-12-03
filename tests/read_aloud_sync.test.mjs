import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { runInNewContext } from "node:vm"
import { commitSharedReadAloud, readSharedReadAloud, writeSharedReadAloud } from "../src/read_aloud_file.ts"

// Exercises the Desktop main side of the read-aloud Ipc in the bundle the host
// loads: the shared gate, action-time ordering, the per-window token, the
// migration path and the live push to windows. Real files in a temp state
// directory; no app, audio or net.
const require = createRequire(import.meta.url)
const bundle = readFileSync(process.env.TUI_VOICE_BUILD_DIR
  ? resolve(process.env.TUI_VOICE_BUILD_DIR, "gui-experimental.cjs")
  : new URL("../dist/gui-experimental.cjs", import.meta.url), "utf8")

function fixture(dir, fsOverrides = {}) {
  const events = {}
  const logs = []
  let readAloud, keybinds, cleanup
  const module = { exports: {} }
  runInNewContext(bundle, {
    module,
    exports: module.exports,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console,
    process: {
      platform: process.platform,
      env: {
        TUI_VOICE_LOG_DIR: dir,
        TUI_VOICE_READ_ALOUD_POLL_MS: "20",
      },
      pid: process.pid,
    },
    require(id) {
      if (id === "@opencode/plugin/gui") {
        return {
          Ipc: { define: value => value },
          Plugin: { define: value => value },
          Store: { global: () => null },
        }
      }
      if (id === "effect") {
        return {
          Schema: {
            String: {},
            Boolean: {},
            Number: {},
            Literals: () => ({}),
            optional: inner => ({ ...inner }),
            Array: () => ({}),
            Struct: () => ({}),
            Record: () => ({}),
          },
        }
      }
      if (id.startsWith("solid-js")) return new Proxy({}, { get: () => () => () => null })
      if (id === "node:fs") return { ...require(id), ...fsOverrides }
      if (id.startsWith("node:")) return require(id)
      throw Error(id)
    },
  })
  const plugin = module.exports.default ?? module.exports
  plugin.main({
    id: "tui-voice",
    client: {
      plugin: { list: async () => ({ data: [{ id: "tui-voice", source: { path: "fixture" } }] }) },
    },
    provide(ipc, methods) {
      if (ipc?.id === "tui-voice.read-aloud") readAloud = methods
      if (ipc?.id === "tui-voice.keybinds") keybinds = methods
      return {
        changed() {},
        emit(name, payload) { (events[name] ??= []).push(payload) },
        dispose() {},
      }
    },
    windows: { on() { return () => {} } },
    onCleanup(fn) { cleanup = fn },
    log: { write(level, message, data) { logs.push({ level, message, data }) } },
  })
  return {
    events,
    logs,
    keybinds,
    read: () => readAloud.read(),
    write: input => readAloud.write(input),
    migrate: () => readAloud.migrate(),
    cleanup: () => { if (typeof cleanup === "function") cleanup() },
  }
}

function withStateDir() {
  const dir = mkdtempSync(join(tmpdir(), "tui-voice-sync-"))
  return { dir, file: join(dir, "read-aloud.json"), done: () => rmSync(dir, { recursive: true, force: true }) }
}

test("Desktop set and clear refuse malformed or incompatible files without changing bytes", t => {
  const state = withStateDir()
  const h = fixture(state.dir)
  t.after(() => { h.cleanup(); state.done() })
  const file = join(state.dir, "keybinds.json")
  for (const [bytes, status] of [["{broken\n", "malformed"], ['{"version":2}', "incompatible"]]) {
    for (const edit of [
      () => h.keybinds.set({ action: "read-last", value: "f12" }),
      () => h.keybinds.clear({ action: "dictate" }),
    ]) {
      writeFileSync(file, bytes)
      const result = edit()
      assert.equal(readFileSync(file, "utf8"), bytes)
      assert.equal(result.ok, false)
      assert.equal(result.status, status)
      assert.ok(result.error)
      assert.ok(h.logs.some(log => log.level === "warn" && log.data.status === status))
    }
  }
  writeFileSync(file, '{"version":1,"updatedAt":1,"binds":{"dictate":"f11"}}')
  assert.equal(h.keybinds.set({ action: "read-last", value: "f12" }).ok, true)
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).binds, { dictate: "f11", "read-last": "f12" })
  assert.equal(h.keybinds.clear({ action: "dictate" }).ok, true)
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")).binds, { "read-last": "f12" })
})

test("Desktop set and clear refuse an unreadable but replaceable file without changing bytes", t => {
  const state = withStateDir()
  const file = join(state.dir, "keybinds.json")
  const h = fixture(state.dir, {
    readFileSync(path, ...options) {
      if (path === file) throw Object.assign(new Error("fixture read denied"), { code: "EACCES" })
      return readFileSync(path, ...options)
    },
  })
  t.after(() => { h.cleanup(); state.done() })
  const bytes = '{"version":1,"updatedAt":1,"binds":{"dictate":"f11"}}'
  for (const edit of [
    () => h.keybinds.set({ action: "read-last", value: "f12" }),
    () => h.keybinds.clear({ action: "dictate" }),
  ]) {
    writeFileSync(file, bytes)
    const result = edit()
    assert.equal(readFileSync(file, "utf8"), bytes)
    assert.equal(result.ok, false)
    assert.equal(result.status, "io")
    assert.match(result.error, /read denied/)
    assert.ok(h.logs.some(log => log.level === "warn" && log.data.status === "io"))
  }
})

test("the main gate rejects every non-user origin, a no-op and a timeless write", async () => {
  const state = withStateDir()
  const t = fixture(state.dir)
  try {
    const now = Date.now()
    for (const origin of [
      "migrate-legacy", "auto-read", "mute-resume", "load", "reset-defaults", "render", "unknown", "",
    ]) {
      const reply = await t.write({
        readAloud: true, updatedAt: now, origin, surface: "desktop", from: false, seq: 1,
      })
      assert.equal(reply.ok, false, origin)
      assert.equal(reply.error, "not-a-user-origin", origin)
    }
    const noOp = await t.write({
      readAloud: true, updatedAt: now, origin: "desktop-tab", surface: "desktop", from: true, seq: 1,
    })
    assert.equal(noOp.ok, false)
    assert.equal(noOp.error, "unchanged")
    const timeless = await t.write({
      readAloud: true, updatedAt: 0, origin: "desktop-tab", surface: "desktop", from: false, seq: 1,
    })
    assert.equal(timeless.ok, false)
    assert.equal(timeless.error, "missing-time")
    const badSurface = await t.write({
      readAloud: true, updatedAt: now, origin: "desktop-tab", surface: "phone", from: false, seq: 1,
    })
    assert.equal(badSurface.ok, false)
    assert.equal(badSurface.error, "invalid-surface")
    assert.equal(readSharedReadAloud(state.file), null, "a rejected write persists nothing")
    assert.ok(t.logs.some(line => line.level === "warn" &&
      line.message === "tui-voice read-aloud write rejected"))
  } finally {
    t.cleanup()
    state.done()
  }
})

test("a legal write persists four fields and an older action time is refused", async () => {
  const state = withStateDir()
  const t = fixture(state.dir)
  try {
    const onAt = Date.now()
    const first = await t.write({
      readAloud: true, updatedAt: onAt, origin: "desktop-tab", surface: "desktop",
      from: false, seq: 1, token: "window-a",
    })
    assert.equal(first.ok, true)
    assert.equal(first.applied, true)
    assert.equal(first.state.updatedAt, onAt, "the action time is persisted unchanged")
    const raw = JSON.parse(readFileSync(state.file, "utf8"))
    assert.deepEqual(Object.keys(raw), ["readAloud", "updatedAt", "origin", "surface"])
    assert.equal(raw.readAloud, true)

    // Same window, same seq: the per-window duplicate guard still applies.
    const duplicate = await t.write({
      readAloud: false, updatedAt: onAt + 1000, origin: "desktop-tab", surface: "desktop",
      from: true, seq: 1, token: "window-a",
    })
    assert.equal(duplicate.ok, false)
    assert.equal(duplicate.error, "stale-request")

    // A delayed Off taken before the On is refused by its action time, even
    // though its value differs. It is never re-stamped over the newer On.
    const delayed = await t.write({
      readAloud: false, updatedAt: onAt - 2000, origin: "desktop-tab", surface: "desktop",
      from: true, seq: 2, token: "window-a",
    })
    assert.equal(delayed.ok, false)
    assert.equal(delayed.error, "stale-intent")
    assert.equal(delayed.state.readAloud, true)
    assert.equal(readSharedReadAloud(state.file)?.readAloud, true)

    // A genuinely newer action wins with its own time.
    const offAt = onAt + 2000
    const off = await t.write({
      readAloud: false, updatedAt: offAt, origin: "desktop-tab", surface: "desktop",
      from: true, seq: 3, token: "window-a",
    })
    assert.equal(off.ok, true)
    assert.equal(off.state.updatedAt, offAt)
    assert.equal(readSharedReadAloud(state.file)?.readAloud, false)
  } finally {
    t.cleanup()
    state.done()
  }
})

test("a reload or second window is not denied by an earlier window's sequence", async () => {
  const state = withStateDir()
  const a = fixture(state.dir)
  const b = fixture(state.dir)
  try {
    const at = Date.now()
    // Both windows start at seq 1 with their own token.
    const first = await a.write({
      readAloud: true, updatedAt: at, origin: "desktop-tab", surface: "desktop",
      from: false, seq: 1, token: "window-a",
    })
    assert.equal(first.ok, true)
    const second = await b.write({
      readAloud: false, updatedAt: at + 1000, origin: "pill-row", surface: "desktop",
      from: true, seq: 1, token: "window-b",
    })
    assert.equal(second.ok, true, "a new window token is never denied")
    assert.equal(second.applied, true)
    // A is still at seq 1; a fresh request from A is not blocked by B's token.
    const third = await a.write({
      readAloud: true, updatedAt: at + 2000, origin: "desktop-tab", surface: "desktop",
      from: false, seq: 1, token: "window-a-reloaded",
    })
    assert.equal(third.ok, true)
    assert.equal(readSharedReadAloud(state.file)?.readAloud, true)
    assert.equal(readSharedReadAloud(state.file)?.updatedAt, at + 2000)
  } finally {
    a.cleanup()
    b.cleanup()
    state.done()
  }
})

test("a future-stamped record refuses a later-looking but older local action", async () => {
  const state = withStateDir()
  const t = fixture(state.dir)
  try {
    const future = Date.now() + 60_000
    writeSharedReadAloud({
      readAloud: true, updatedAt: future, origin: "tui-footer", surface: "tui",
    }, state.file)
    // The action time is the authority and is never moved forward, so a wall
    // clock behind the record cannot claim to be newer.
    const off = await t.write({
      readAloud: false, updatedAt: Date.now(), origin: "desktop-tab", surface: "desktop",
      from: true, seq: 1, token: "window-a",
    })
    assert.equal(off.ok, false)
    assert.equal(off.error, "stale-intent")
    assert.equal(off.state.updatedAt, future)
    assert.equal(readSharedReadAloud(state.file)?.readAloud, true)
  } finally {
    t.cleanup()
    state.done()
  }
})

test("a startup mirror with a newer local marker passes the gate and persists", async () => {
  const state = withStateDir()
  const t = fixture(state.dir)
  try {
    const offAt = Date.now() - 2000
    writeSharedReadAloud({
      readAloud: false, updatedAt: offAt, origin: "tui-footer", surface: "tui",
    }, state.file)
    // What gui.tsx now sends for a local-newer On: the shared value is the
    // `from`, the local value is the `to`. Passing local as `from` was the bug
    // that made main answer `unchanged` and never mirror.
    const onAt = Date.now()
    const mirror = await t.write({
      readAloud: true, updatedAt: onAt, origin: "pill-row", surface: "desktop",
      from: false, seq: 1, token: "window-a",
    })
    assert.equal(mirror.ok, true)
    assert.equal(mirror.applied, true)
    assert.deepEqual(readSharedReadAloud(state.file), {
      readAloud: true, updatedAt: onAt, origin: "pill-row", surface: "desktop",
    })
    // The same mirror is idempotent after a lost reply: same time, same value.
    const replay = await t.write({
      readAloud: true, updatedAt: onAt, origin: "pill-row", surface: "desktop",
      from: false, seq: 2, token: "window-a",
    })
    assert.equal(replay.ok, true)
    assert.equal(replay.applied, false)
  } finally {
    t.cleanup()
    state.done()
  }
})

test("a failed startup persist is retried on the next start", async () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-sync-"))
  const blocked = join(root, "blocked")
  writeFileSync(blocked, "not a directory")
  const onAt = Date.now()
  const first = fixture(blocked)
  try {
    const reply = await first.write({
      readAloud: true, updatedAt: onAt, origin: "pill-row", surface: "desktop",
      from: false, seq: 1, token: "window-a",
    })
    assert.equal(reply.ok, false)
    assert.equal(reply.error, "io")
  } finally {
    first.cleanup()
  }

  // A restart with a working state directory sends the same local marker again.
  const state = withStateDir()
  const second = fixture(state.dir)
  try {
    const retry = await second.write({
      readAloud: true, updatedAt: onAt, origin: "pill-row", surface: "desktop",
      from: false, seq: 1, token: "window-b",
    })
    assert.equal(retry.ok, true)
    assert.equal(retry.applied, true)
    assert.equal(readSharedReadAloud(state.file)?.readAloud, true)
  } finally {
    second.cleanup()
    state.done()
    rmSync(root, { recursive: true, force: true })
  }
})

test("a same-value newer action time confirms instead of being dropped as a no-op", async () => {
  const state = withStateDir()
  const t = fixture(state.dir)
  try {
    const t1 = Date.now() - 5000
    writeSharedReadAloud({
      readAloud: false, updatedAt: t1, origin: "tui-footer", surface: "tui",
    }, state.file)

    // Off@t2 against shared Off@t1: the user re-stated Off, so its newer action
    // time must persist or a delayed On could later win.
    const t2 = t1 + 2000
    const confirm = await t.write({
      readAloud: false, updatedAt: t2, origin: "desktop-tab", surface: "desktop",
      from: false, fromUpdatedAt: t1, seq: 1, token: "window-a",
    })
    assert.equal(confirm.ok, true)
    assert.equal(confirm.applied, true)
    assert.equal(confirm.state.updatedAt, t2)
    assert.deepEqual(readSharedReadAloud(state.file), {
      readAloud: false, updatedAt: t2, origin: "desktop-tab", surface: "desktop",
    })
    // The log names a confirm and never claims a value change.
    const logged = t.logs.find(line => line.message === "read-aloud confirm")
    assert.ok(logged, "the confirm is logged distinctly")
    assert.equal(logged.data.change, false)
    assert.equal(logged.data.reason, "confirm")
    assert.equal(logged.data.from, logged.data.to)

    // A same value at the same action time is still the idempotent no-op.
    const equal = await t.write({
      readAloud: false, updatedAt: t2, origin: "desktop-tab", surface: "desktop",
      from: false, fromUpdatedAt: t2, seq: 2, token: "window-a",
    })
    assert.equal(equal.ok, false)
    assert.equal(equal.error, "unchanged")

    // An older same-value intent is refused by the action-time CAS as
    // stale-intent, with the newer record returned for adoption.
    const older = await t.write({
      readAloud: false, updatedAt: t1, origin: "desktop-tab", surface: "desktop",
      from: false, fromUpdatedAt: t2, seq: 3, token: "window-a",
    })
    assert.equal(older.ok, false)
    assert.equal(older.error, "stale-intent")
    assert.equal(older.state.updatedAt, t2)

    // The delayed On that motivated the confirm rule is then stale.
    const delayed = await t.write({
      readAloud: true, updatedAt: t1 + 1500, origin: "tui-footer", surface: "tui",
      from: false, fromUpdatedAt: t2, seq: 1, token: "tui-a",
    })
    assert.equal(delayed.ok, false)
    assert.equal(delayed.error, "stale-intent")
    assert.equal(delayed.state.readAloud, false)
    assert.equal(readSharedReadAloud(state.file)?.readAloud, false)
    assert.equal(readSharedReadAloud(state.file)?.updatedAt, t2)
  } finally {
    t.cleanup()
    state.done()
  }
})

test("a missing shared file still persists a same-value Off action time", async () => {
  const state = withStateDir()
  const t = fixture(state.dir)
  try {
    const offAt = Date.now()
    const reply = await t.write({
      readAloud: false, updatedAt: offAt, origin: "desktop-tab", surface: "desktop",
      from: false, fromUpdatedAt: 0, seq: 1, token: "window-a",
    })
    assert.equal(reply.ok, true)
    assert.equal(reply.applied, true)
    assert.deepEqual(readSharedReadAloud(state.file), {
      readAloud: false, updatedAt: offAt, origin: "desktop-tab", surface: "desktop",
    })
  } finally {
    t.cleanup()
    state.done()
  }
})

test("one main isolates two window tokens and accepts a reload token", async () => {
  const state = withStateDir()
  // One main process and one provider instance, two windows.
  const t = fixture(state.dir)
  try {
    const at = Date.now()
    const a1 = await t.write({
      readAloud: true, updatedAt: at, origin: "desktop-tab", surface: "desktop",
      from: false, fromUpdatedAt: 0, seq: 1, token: "window-a",
    })
    assert.equal(a1.ok, true)
    // Window B's own seq 1 is accepted by the same main.
    const b1 = await t.write({
      readAloud: false, updatedAt: at + 1000, origin: "pill-row", surface: "desktop",
      from: true, fromUpdatedAt: at, seq: 1, token: "window-b",
    })
    assert.equal(b1.ok, true, "a second window's seq 1 is never denied")
    // Window A's repeated seq is still refused for A's own token.
    const aRepeat = await t.write({
      readAloud: true, updatedAt: at + 2000, origin: "desktop-tab", surface: "desktop",
      from: false, fromUpdatedAt: at + 1000, seq: 1, token: "window-a",
    })
    assert.equal(aRepeat.ok, false)
    assert.equal(aRepeat.error, "stale-request")
    // A reloaded window starts a fresh token and is accepted.
    const reload = await t.write({
      readAloud: true, updatedAt: at + 3000, origin: "desktop-tab", surface: "desktop",
      from: false, fromUpdatedAt: at + 1000, seq: 1, token: "window-a-reloaded",
    })
    assert.equal(reload.ok, true)
    assert.equal(readSharedReadAloud(state.file)?.updatedAt, at + 3000)
  } finally {
    t.cleanup()
    state.done()
  }
})

test("the per-surface token map evicts the oldest window after 16 tokens", async () => {
  const state = withStateDir()
  const t = fixture(state.dir)
  try {
    const at = Date.now()
    for (let index = 0; index < 17; index++) {
      const value = index % 2 === 0
      const reply = await t.write({
        readAloud: value, updatedAt: at + index, origin: "desktop-tab", surface: "desktop",
        from: !value, seq: 1, token: `window-${index}`,
      })
      assert.equal(reply.ok, true, `window-${index}`)
    }
    // window-0 was the least recently used and is evicted, so its seq 1 is
    // fresh again. The newest token is still remembered and is refused.
    const evicted = await t.write({
      readAloud: true, updatedAt: at + 100, origin: "desktop-tab", surface: "desktop",
      from: false, seq: 1, token: "window-0",
    })
    assert.equal(evicted.ok, true, "the evicted 17th-oldest token starts fresh")
    const repeated = await t.write({
      readAloud: true, updatedAt: at + 200, origin: "desktop-tab", surface: "desktop",
      from: false, seq: 1, token: "window-16",
    })
    assert.equal(repeated.ok, false)
    assert.equal(repeated.error, "stale-request")
    assert.equal(readSharedReadAloud(state.file)?.updatedAt, at + 100)
  } finally {
    t.cleanup()
    state.done()
  }
})

test("a same-value confirm is still ordered against a newer different value", async () => {
  const state = withStateDir()
  const t = fixture(state.dir)
  try {
    const t1 = Date.now() - 5000
    writeSharedReadAloud({
      readAloud: false, updatedAt: t1, origin: "tui-footer", surface: "tui",
    }, state.file)
    // Another surface writes a different, newer value after this window read
    // Off@t1 and before the confirm reaches the commit.
    const differentAt = t1 + 2000
    writeSharedReadAloud({
      readAloud: true, updatedAt: differentAt, origin: "tui-row", surface: "tui",
    }, state.file)

    const older = await t.write({
      readAloud: false, updatedAt: t1 + 1000, origin: "desktop-tab", surface: "desktop",
      from: false, fromUpdatedAt: t1, seq: 1, token: "window-a",
    })
    assert.equal(older.ok, false)
    assert.equal(older.error, "stale-intent")
    assert.equal(older.state.readAloud, true)
    assert.equal(older.state.updatedAt, differentAt)
    assert.equal(readSharedReadAloud(state.file)?.readAloud, true)

    // The same confirm with a genuinely newer action time wins.
    const newer = await t.write({
      readAloud: false, updatedAt: t1 + 3000, origin: "desktop-tab", surface: "desktop",
      from: false, fromUpdatedAt: t1, seq: 2, token: "window-a",
    })
    assert.equal(newer.ok, true)
    assert.equal(newer.applied, true)
    assert.equal(newer.state.readAloud, false)
    assert.equal(readSharedReadAloud(state.file)?.updatedAt, t1 + 3000)
  } finally {
    t.cleanup()
    state.done()
  }
})

test("main pushes a newer TUI choice to the windows and both surfaces agree", async () => {
  const state = withStateDir()
  const t = fixture(state.dir)
  try {
    const initial = await t.write({
      readAloud: false, updatedAt: Date.now() - 1000, origin: "desktop-tab", surface: "desktop",
      from: true, seq: 1, token: "window-a",
    })
    assert.equal(initial.ok, true)

    const tui = commitSharedReadAloud({
      readAloud: true, requestedAt: Date.now(), origin: "tui-footer", surface: "tui",
    }, state.file)
    assert.equal(tui.ok, true)

    await new Promise(done => setTimeout(done, 150))
    const changed = t.events.changed ?? []
    assert.ok(changed.length >= 1, "main emitted a changed event")
    const latest = changed.at(-1)
    assert.equal(latest.readAloud, true)
    assert.equal(latest.origin, "tui-footer")
    assert.equal(latest.surface, "tui")

    const read = t.read()
    assert.equal(read.found, true)
    assert.equal(read.readAloud, true)
    assert.equal(read.updatedAt, tui.state.updatedAt)
  } finally {
    t.cleanup()
    state.done()
  }
})

test("the migration method never overwrites a real choice", async () => {
  const state = withStateDir()
  const t = fixture(state.dir)
  try {
    const on = await t.write({
      readAloud: true, updatedAt: Date.now(), origin: "tui-row", surface: "tui",
      from: false, seq: 1, token: "tui-a",
    })
    assert.equal(on.ok, true)
    const blocked = await t.migrate()
    assert.equal(blocked.ok, false)
    assert.equal(blocked.error, "stale")
    assert.equal(readSharedReadAloud(state.file)?.readAloud, true)

    rmSync(state.file, { force: true })
    const fresh = await t.migrate()
    assert.equal(fresh.ok, true)
    assert.deepEqual(readSharedReadAloud(state.file), {
      readAloud: false, updatedAt: 0, origin: "migrate-legacy", surface: "desktop",
    })
  } finally {
    t.cleanup()
    state.done()
  }
})

test("a filesystem failure is visible and never reports success", async () => {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-sync-"))
  const blocked = join(root, "blocked")
  writeFileSync(blocked, "not a directory")
  const t = fixture(blocked)
  try {
    const reply = await t.write({
      readAloud: true, updatedAt: Date.now(), origin: "desktop-tab", surface: "desktop",
      from: false, seq: 1, token: "window-a",
    })
    assert.equal(reply.ok, false)
    assert.equal(reply.error, "io")
    assert.ok(t.logs.some(line => line.level === "error" &&
      line.message === "tui-voice read-aloud persist failed"))
  } finally {
    t.cleanup()
    rmSync(root, { recursive: true, force: true })
  }
})
