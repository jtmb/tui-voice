import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  KEYBINDS_FILE_NAME,
  KEYBINDS_SCHEMA_VERSION,
  clearStoredBind,
  defaultStoredKeybinds,
  keybindFilePath,
  keybindStateDir,
  parseStoredKeybinds,
  readKeybindStore,
  setStoredBind,
  updateKeybindStore,
  writeKeybindStore,
  type StoredVoiceKeybinds,
} from "../src/keybind_store.ts"
import { DEFAULT_VOICE_BINDS, bindPlanFor } from "../src/keybinds.ts"
import { readAloudStateDir } from "../src/read_aloud_file.ts"

function tempRoot(): { root: string; file: string } {
  const root = mkdtempSync(join(tmpdir(), "tui-voice-keybinds-"))
  return {root, file: join(root, KEYBINDS_FILE_NAME)}
}

test("the store lives beside read-aloud.json and resolves portably", () => {
  assert.equal(KEYBINDS_FILE_NAME, "keybinds.json")
  assert.equal(keybindStateDir({TUI_VOICE_LOG_DIR: "/override"}, "linux", "/home/person"), "/override")
  assert.equal(readAloudStateDir({TUI_VOICE_LOG_DIR: "/override"}, "linux", "/home/person"), "/override")
  assert.equal(
    keybindFilePath({LOCALAPPDATA: "C:\\data"}, "win32", "C:\\home"),
    join("C:\\data", "tui-voice", "state", KEYBINDS_FILE_NAME),
  )
  assert.equal(
    keybindFilePath({}, "win32", "C:\\home"),
    join("C:\\home", "AppData", "Local", "tui-voice", "state", KEYBINDS_FILE_NAME),
  )
  assert.equal(
    keybindFilePath({XDG_STATE_HOME: "/state"}, "linux", "/home/person"),
    join("/state", "tui-voice", KEYBINDS_FILE_NAME),
  )
  assert.equal(
    keybindFilePath({}, "linux", "/home/person"),
    join("/home/person", ".local", "state", "tui-voice", KEYBINDS_FILE_NAME),
  )
  assert.equal(
    keybindFilePath({TUI_VOICE_LOG_DIR: "/override"}, "linux", "/home/person"),
    join("/override", KEYBINDS_FILE_NAME),
  )
  for (const [env, platform, home] of [
    [{LOCALAPPDATA: "C:\\data"}, "win32", "C:\\home"],
    [{XDG_STATE_HOME: "/state"}, "linux", "/home/person"],
    [{}, "linux", "/home/person"],
  ] as const) {
    assert.equal(
      dirname(keybindFilePath(env, platform, home)),
      readAloudStateDir(env, platform, home),
    )
  }
})

test("a missing file reads as the surface defaults", () => {
  const {root, file} = tempRoot()
  try {
    const read = readKeybindStore(file)
    assert.equal(read.status, "missing")
    assert.deepEqual(read.record, defaultStoredKeybinds())
    assert.equal(read.record.version, KEYBINDS_SCHEMA_VERSION)
    assert.deepEqual(read.record.binds, {})

    // With no overrides the Desktop and TUI keep their registered defaults.
    assert.deepEqual(bindPlanFor("dictate", "desktop", read.record.binds).map(plan => plan.bind),
      [DEFAULT_VOICE_BINDS.dictate])
    assert.deepEqual(bindPlanFor("dictate", "tui", read.record.binds).map(plan => plan.bind),
      ["f9", "ctrl+alt+v"])
    assert.deepEqual(bindPlanFor("read-aloud", "tui", read.record.binds).map(plan => plan.bind),
      ["ctrl+alt+m", "f10"])
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("a record round-trips, normalizes chords and keeps only schema fields", () => {
  const {root, file} = tempRoot()
  try {
    const first = setStoredBind(defaultStoredKeybinds(), "dictate", "Shift+Mod+V", 1234)
    writeKeybindStore(first, file)

    const read = readKeybindStore(file)
    assert.equal(read.status, "ok")
    assert.deepEqual(read.record, {
      version: 1,
      updatedAt: 1234,
      binds: {dictate: "mod+shift+v"},
    })

    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>
    assert.deepEqual(Object.keys(raw).sort(), ["binds", "updatedAt", "version"])
    assert.doesNotMatch(readFileSync(file, "utf8"), /secret|token|api[-_]?key/i)

    const none = setStoredBind(read.record, "read-last", "none", 2000)
    writeKeybindStore(none, file)
    const disabled = readKeybindStore(file)
    assert.equal(disabled.status, "ok")
    assert.equal(disabled.record.binds["read-last"], "none")
    // An explicit none is an unbound command, not a literal chord.
    assert.deepEqual(bindPlanFor("read-last", "desktop", disabled.record.binds).map(plan => plan.bind), [null])
    assert.equal(bindPlanFor("read-last", "desktop", disabled.record.binds)[0]?.custom, true)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("read-last fallback is used only when unset or reset, never over a saved chord", () => {
  const {root, file} = tempRoot()
  try {
    const entry = () => bindPlanFor("read-last", "desktop", readKeybindStore(file).record.binds)[0]
    assert.equal(entry()?.bind, "mod+alt+shift+u", "unset uses the new fallback")
    for (const bind of ["mod+shift+u", "none", "ctrl+alt+y"] as const) {
      writeKeybindStore(setStoredBind(defaultStoredKeybinds(), "read-last", bind, 10), file)
      assert.equal(readKeybindStore(file).record.binds["read-last"], bind)
      assert.equal(entry()?.bind, bind === "none" ? null : bind, `saved ${bind} wins`)
      assert.equal(entry()?.custom, true)
      writeKeybindStore(clearStoredBind(readKeybindStore(file).record, "read-last", 20), file)
      assert.equal(entry()?.bind, "mod+alt+shift+u", `reset ${bind} restores the fallback`)
      assert.equal(entry()?.custom, false)
      assert.equal(bindPlanFor("read-last", "tui", readKeybindStore(file).record.binds)[0]?.bind, null)
    }
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("writes are atomic and leave no temp file", () => {
  const {root, file} = tempRoot()
  try {
    writeKeybindStore(setStoredBind(defaultStoredKeybinds(), "dictate", "ctrl+alt+shift+v", 1), file)
    writeKeybindStore(setStoredBind(defaultStoredKeybinds(), "read-last", "ctrl+alt+shift+u", 2), file)
    assert.deepEqual(readdirSync(root), [KEYBINDS_FILE_NAME])
    assert.equal(readKeybindStore(file).record.updatedAt, 2)
    assert.deepEqual(readKeybindStore(file).record.binds, {"read-last": "ctrl+alt+shift+u"})
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("malformed records fall back to defaults", () => {
  const {root, file} = tempRoot()
  try {
    const malformed: string[] = [
      "{not json",
      JSON.stringify([]),
      JSON.stringify({version: 1, updatedAt: 0, binds: "nope"}),
      JSON.stringify({version: 1, updatedAt: -1, binds: {}}),
      JSON.stringify({version: 1, updatedAt: 0, binds: {nope: "ctrl+alt+v"}}),
      JSON.stringify({version: 1, updatedAt: 0, binds: {dictate: 3}}),
      JSON.stringify({version: 1, updatedAt: 0, binds: {dictate: "a"}}),
      JSON.stringify({version: 1, updatedAt: 0, binds: {dictate: "escape"}}),
      JSON.stringify({updatedAt: 0, binds: {}}),
    ]
    for (const input of malformed) {
      writeFileSync(file, input)
      const read = readKeybindStore(file)
      assert.deepEqual(read.record, defaultStoredKeybinds(), String(input))
      assert.ok(read.status === "malformed" || read.status === "incompatible", String(input))
    }
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("older and newer schemas are incompatible, not partially loaded", () => {
  const {root, file} = tempRoot()
  try {
    for (const version of [0, 2, "1", null]) {
      writeFileSync(file, JSON.stringify({version, updatedAt: 10, binds: {dictate: "ctrl+alt+v"}}))
      const read = readKeybindStore(file)
      assert.equal(read.status, "incompatible", String(version))
      assert.deepEqual(read.record, defaultStoredKeybinds())
      const parsed = parseStoredKeybinds({version, updatedAt: 10, binds: {dictate: "ctrl+alt+v"}})
      assert.equal(parsed.ok, false)
      if (!parsed.ok) assert.equal(parsed.status, "incompatible")
    }
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("set and clear overrides are immutable and validated", () => {
  const base = defaultStoredKeybinds()
  const first = setStoredBind(base, "dictate", "ctrl+alt+shift+v", 100)
  assert.deepEqual(base.binds, {})
  assert.deepEqual(first.binds, {dictate: "ctrl+alt+shift+v"})
  assert.equal(first.updatedAt, 100)

  const second = setStoredBind(first, "read-last", "ctrl+alt+shift+u", 200)
  assert.deepEqual(first.binds, {dictate: "ctrl+alt+shift+v"})
  assert.deepEqual(second.binds, {
    dictate: "ctrl+alt+shift+v",
    "read-last": "ctrl+alt+shift+u",
  })

  const cleared = clearStoredBind(second, "dictate", 300)
  assert.deepEqual(cleared.binds, {"read-last": "ctrl+alt+shift+u"})
  assert.equal(cleared.updatedAt, 300)
  assert.deepEqual(second.binds, {
    dictate: "ctrl+alt+shift+v",
    "read-last": "ctrl+alt+shift+u",
  })

  assert.throws(() => setStoredBind(base, "dictate", "a", 1), /invalid voice keybind/)
  assert.throws(() => setStoredBind(base, "dictate", "ctrl+c", 1), /reserved/)
  assert.throws(() => setStoredBind(base, "nope" as never, "ctrl+alt+v", 1), /unknown voice action/)
  assert.throws(() => clearStoredBind(base, "nope" as never, 1), /unknown voice action/)
})

test("a confirmed host-default chord persists; the resolver gates, not the store", () => {
  const {root, file} = tempRoot()
  try {
    // `ctrl+p` is a host default and needs confirmation in the dialog, but once
    // the user confirms it the file must keep it instead of re-imposing a default.
    const record = setStoredBind(defaultStoredKeybinds(), "dictate", "ctrl+p", 400)
    writeKeybindStore(record, file)
    const read = readKeybindStore(file)
    assert.equal(read.status, "ok")
    assert.equal(read.record.binds.dictate, "ctrl+p")
    assert.deepEqual(bindPlanFor("dictate", "desktop", read.record.binds).map(plan => plan.bind), ["ctrl+p"])
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("unknown top-level fields are ignored and never written back", () => {
  const parsed = parseStoredKeybinds({
    version: 1,
    updatedAt: 50,
    binds: {dictate: "SHIFT+MOD+V"},
    secret: "should never persist",
  })
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.record, {version: 1, updatedAt: 50, binds: {dictate: "mod+shift+v"}})
  assert.equal("secret" in parsed.record, false)

  const {root, file} = tempRoot()
  try {
    writeKeybindStore(parsed.record, file)
    const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>
    assert.deepEqual(Object.keys(raw).sort(), ["binds", "updatedAt", "version"])
    assert.equal("secret" in raw, false)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("invalid writes are refused and do not replace the stored file", () => {
  const {root, file} = tempRoot()
  try {
    writeKeybindStore(setStoredBind(defaultStoredKeybinds(), "dictate", "ctrl+alt+shift+v", 10), file)
    const before = readFileSync(file, "utf8")
    assert.throws(() => writeKeybindStore({
      version: 1,
      updatedAt: 20,
      binds: {dictate: "a"},
    } as StoredVoiceKeybinds, file), /invalid voice keybind record/)
    assert.equal(readFileSync(file, "utf8"), before)
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("mod is validated as the platform's primary modifier", () => {
  // On Windows/Linux mod is Ctrl, so mod+c is the reserved Ctrl+C.
  for (const platform of ["windows", "linux"] as const) {
    assert.throws(
      () => setStoredBind(defaultStoredKeybinds(), "dictate", "mod+c", 1, platform),
      /reserved/,
      platform,
    )
    const parsed = parseStoredKeybinds({
      version: 1,
      updatedAt: 1,
      binds: {dictate: "mod+c"},
    }, platform)
    assert.equal(parsed.ok, false, platform)
  }
  // On macOS mod is Cmd, and Cmd+C is not the host's Ctrl+C app.exit.
  assert.equal(parseStoredKeybinds({
    version: 1,
    updatedAt: 1,
    binds: {dictate: "mod+c"},
  }, "macos").ok, true)
  // A duplicate physical modifier is never a valid stored chord.
  assert.throws(
    () => setStoredBind(defaultStoredKeybinds(), "dictate", "mod+ctrl+v", 1, "windows"),
    /main modifier twice/,
  )
})

test("a read error falls back to defaults and a failed write leaves no temp file", () => {
  const {root, file} = tempRoot()
  try {
    // Reading a directory is a real read error, not a missing file.
    mkdirSync(file)
    const read = readKeybindStore(file)
    assert.equal(read.status, "io")
    assert.deepEqual(read.record, defaultStoredKeybinds())

    // Renaming a file over a directory fails after the temp file exists; the
    // store must remove the temp and leave the target untouched.
    assert.throws(() => writeKeybindStore(
      setStoredBind(defaultStoredKeybinds(), "dictate", "ctrl+alt+shift+v", 1), file))
    assert.deepEqual(readdirSync(root), [KEYBINDS_FILE_NAME])
  } finally {
    rmSync(root, {recursive: true, force: true})
  }
})

test("guard refuses malformed and incompatible bytes, then saves from a valid or missing base", t => {
  const {root, file} = tempRoot()
  t.after(() => rmSync(root, {recursive: true, force: true}))
  const save = (base: StoredVoiceKeybinds) => setStoredBind(base, "read-last", "f12", 42)
  for (const [input, status] of [
    ["{\r\nbroken", "malformed"],
    ['{"version":2,"updatedAt":5,"binds":{"dictate":"f11"}}', "incompatible"],
  ]) {
    writeFileSync(file, input)
    const before = readFileSync(file)
    const refused = updateKeybindStore(save, file)
    assert.deepEqual(readFileSync(file), before, "the unsafe input stays byte-for-byte intact")
    assert.equal(refused.ok, false)
    assert.equal(refused.status, status)
  }
  writeKeybindStore(setStoredBind(defaultStoredKeybinds(), "dictate", "f11", 1), file)
  assert.equal(updateKeybindStore(save, file).ok, true)
  assert.deepEqual(readKeybindStore(file).record.binds, {dictate: "f11", "read-last": "f12"})
  rmSync(file)
  assert.equal(updateKeybindStore(save, file).ok, true)
  assert.deepEqual(readKeybindStore(file).record.binds, {"read-last": "f12"})
})

test("guard refuses an unreadable target before building a replacement", t => {
  const {root, file} = tempRoot()
  t.after(() => rmSync(root, {recursive: true, force: true}))
  mkdirSync(file)
  const contents = join(file, "fixture")
  writeFileSync(contents, "original bytes")
  let built = false
  const result = updateKeybindStore(base => {
    built = true
    return clearStoredBind(base, "dictate", 2)
  }, file)
  assert.equal(built, false)
  assert.equal(result.ok, false)
  assert.equal(result.status, "io")
  assert.equal(readFileSync(contents, "utf8"), "original bytes")
  assert.deepEqual(readdirSync(root), [KEYBINDS_FILE_NAME])
})

test("raw-byte CAS retries once and preserves the concurrent record on conflict", t => {
  const {root, file} = tempRoot()
  t.after(() => rmSync(root, {recursive: true, force: true}))
  writeKeybindStore(defaultStoredKeybinds(), file)
  let attempts = 0
  const save = (base: StoredVoiceKeybinds) => setStoredBind(base, "read-last", "f12", 4)
  const concurrent = setStoredBind(defaultStoredKeybinds(), "dictate", "f11", 2)
  const rebased = updateKeybindStore(base => {
    if (++attempts === 1) writeKeybindStore(concurrent, file)
    return save(base)
  }, file)
  assert.equal(rebased.ok, true)
  assert.equal(attempts, 2)
  assert.deepEqual(readKeybindStore(file).record.binds, {dictate: "f11", "read-last": "f12"})

  attempts = 0
  let external = ""
  const refused = updateKeybindStore(base => {
    // Same decoded record each time, but distinct raw bytes.
    external = JSON.stringify(base) + " ".repeat(++attempts)
    writeFileSync(file, external)
    return clearStoredBind(base, "dictate", 5)
  }, file)
  assert.equal(attempts, 2)
  assert.equal(refused.ok, false)
  assert.equal(refused.status, "conflict")
  if (!refused.ok) assert.match(refused.error, /Try again/)
  assert.equal(readFileSync(file, "utf8"), external)
  assert.deepEqual(readdirSync(root), [KEYBINDS_FILE_NAME])
})
