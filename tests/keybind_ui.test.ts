import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  KEYBIND_CAPTURE_TAB_CHANGED_MESSAGE,
  KEYBIND_RESTART_LIMITATION,
  captureBlockedReason,
  captureStopsOnTabChange,
  chordFromKeyboardEvent,
  desktopCommandBind,
  isEditableCaptureTarget,
  keybindRowsDesktop,
  keybindRowsTui,
  keybindStoreNotice,
  tuiCommandBindPair,
} from "../src/keybind_ui.ts"
import { resolveVoiceBind } from "../src/keybinds.ts"
import { SETTINGS_TABS } from "../src/settings_tabs.ts"

const desktopSource = readFileSync(new URL("../src/voice_library.tsx", import.meta.url), "utf8")
const guiSource = readFileSync(new URL("../src/gui_renderer.tsx", import.meta.url), "utf8")
const tuiSource = readFileSync(new URL("../tui.tsx", import.meta.url), "utf8")

test("a stored bind maps to the Desktop Command value", () => {
  assert.equal(desktopCommandBind({}, "dictate", "windows"), "mod+shift+v")
  assert.equal(desktopCommandBind({}, "read-last", "windows"), "mod+alt+shift+u")
  assert.equal(desktopCommandBind({}, "read-aloud", "windows"), "mod+shift+m")
  assert.equal(desktopCommandBind({}, "voices", "windows"), null)

  assert.equal(desktopCommandBind({dictate: "ctrl+alt+shift+v"}, "dictate", "windows"), "ctrl+alt+shift+v")
  assert.equal(desktopCommandBind({voices: "ctrl+alt+o"}, "voices", "windows"), "ctrl+alt+o")
  // An explicit none is an unbound command, not the literal string "none".
  assert.equal(desktopCommandBind({dictate: "none"}, "dictate", "windows"), null)
  assert.equal(desktopCommandBind({dictate: "a"}, "dictate", "windows"), "mod+shift+v")
  // mod+c is Cmd+C on macOS (valid) and the reserved Ctrl+C on Windows.
  assert.equal(desktopCommandBind({dictate: "mod+c"}, "dictate", "macos"), "mod+c")
  assert.equal(desktopCommandBind({dictate: "mod+c"}, "dictate", "windows"), "mod+shift+v")
})

test("a stored bind maps to the TUI primary and legacy .alt pair", () => {
  assert.deepEqual(tuiCommandBindPair({}, "dictate", "windows"), ["f9", "ctrl+alt+v"])
  assert.deepEqual(tuiCommandBindPair({}, "read-aloud", "windows"), ["ctrl+alt+m", "f10"])
  assert.deepEqual(tuiCommandBindPair({}, "read-last", "windows"), [null])

  // A custom chord replaces the primary and leaves the legacy alternate inert.
  assert.deepEqual(tuiCommandBindPair({dictate: "ctrl+alt+shift+v"}, "dictate", "windows"),
    ["ctrl+alt+shift+v", null])
  assert.deepEqual(tuiCommandBindPair({dictate: "none"}, "dictate", "windows"), [null, null])
  assert.deepEqual(tuiCommandBindPair({"read-aloud": "none"}, "read-aloud", "windows"), [null, null])
})

test("Desktop rows show the voice setting and the host shortcut separately", () => {
  const rows = keybindRowsDesktop({
    overrides: {dictate: "ctrl+alt+shift+v"},
    effective: commandId => commandId === "tui-voice.dictate" ? ["Ctrl", "Shift", "V"] : [],
    platform: "windows",
  })
  assert.equal(rows.length, 5)
  assert.ok(rows.some(row => row.action === "live"), "Live conversation is a Keybinds row")
  const dictate = rows.find(row => row.action === "dictate")
  assert.ok(dictate)
  if (dictate) {
    assert.equal(dictate.voice, "Ctrl+Alt+Shift+V")
    assert.equal(dictate.effective, "Ctrl+Shift+V")
    assert.equal(dictate.differs, true)
    assert.match(dictate.hint, /OpenCode is using Ctrl\+Shift\+V/)
    assert.match(dictate.hint, /Settings → Shortcuts/)
    assert.equal(dictate.available, true)
    assert.deepEqual(dictate.desktopCommandIds, ["tui-voice.dictate"])
  }

  const defaults = keybindRowsDesktop({effective: () => [], platform: "windows"})
  const readLast = defaults.find(row => row.action === "read-last")
  assert.ok(readLast)
  if (readLast) {
    assert.equal(readLast.voice, "Default Ctrl+Alt+Shift+U")
    assert.equal(readLast.effective, "Not set")
    assert.equal(readLast.differs, false)
    assert.match(readLast.hint, /reports no shortcut/)
  }
})

test("read-last shows a native OpenCode override apart from the Voice fallback", () => {
  const row = keybindRowsDesktop({
    effective: id => id === "tui-voice.read-last" ? ["Ctrl", "Shift", "U"] : [],
    platform: "windows",
  }).find(row => row.action === "read-last")
  assert.equal(row?.voice, "Default Ctrl+Alt+Shift+U")
  assert.equal(row?.effective, "Ctrl+Shift+U")
  assert.equal(row?.differs, true)
  assert.match(row?.hint ?? "", /OpenCode is using Ctrl\+Shift\+U/)
})

test("TUI rows read keymap shortcuts as alternatives, not key parts", () => {
  const shortcuts: Record<string, readonly string[]> = {
    "tui.voice.toggle": ["F9"],
    "tui.voice.toggle.alt": ["Ctrl+Alt+V"],
    "tui.voice.read-last": [],
    "tui.voice.mute": ["Ctrl+Alt+M"],
    "tui.voice.mute.alt": ["F10"],
  }
  const rows = keybindRowsTui({
    overrides: {},
    shortcuts: id => shortcuts[id] ?? [],
    platform: "windows",
  })
  const dictate = rows.find(row => row.action === "dictate")
  assert.ok(dictate)
  if (dictate) {
    assert.equal(dictate.voice, "Default F9 or Ctrl+Alt+V")
    assert.equal(dictate.effective, "F9 or Ctrl+Alt+V")
    assert.equal(dictate.differs, false)
    assert.equal(dictate.hint, "OpenCode is using this shortcut.")
  }

  // The TUI has no voices command; its stored value is still shown for reference.
  const voices = rows.find(row => row.action === "voices")
  assert.ok(voices)
  if (voices) {
    assert.equal(voices.available, false)
    assert.match(voices.hint, /Desktop pill/)
  }

  const custom = keybindRowsTui({
    overrides: {dictate: "ctrl+alt+shift+v"},
    shortcuts: id => id === "tui.voice.toggle" ? ["Ctrl+Alt+Shift+V"] : [],
    platform: "windows",
  }).find(row => row.action === "dictate")
  assert.ok(custom)
  if (custom) {
    assert.equal(custom.effective, "Ctrl+Alt+Shift+V")
    assert.equal(custom.voice, "Ctrl+Alt+Shift+V")
    assert.equal(custom.differs, false)
  }

  const mismatch = keybindRowsTui({
    overrides: {dictate: "ctrl+alt+shift+v"},
    shortcuts: id => id === "tui.voice.toggle" ? ["F9"] : [],
    platform: "windows",
  }).find(row => row.action === "dictate")
  assert.ok(mismatch)
  if (mismatch) assert.equal(mismatch.differs, true)
})

test("captured chords use the platform's primary modifier", () => {
  assert.deepEqual(
    chordFromKeyboardEvent({key: "v", ctrlKey: true, shiftKey: true}, "windows"),
    {kind: "chord", value: "mod+shift+v", display: "Ctrl+Shift+V"},
  )
  assert.deepEqual(
    chordFromKeyboardEvent({key: "v", metaKey: true, altKey: true}, "macos"),
    {kind: "chord", value: "mod+alt+v", display: "Cmd+Option+V"},
  )
  // Ctrl on macOS is a separate modifier, not the primary one.
  assert.deepEqual(
    chordFromKeyboardEvent({key: "v", ctrlKey: true, altKey: true}, "macos"),
    {kind: "chord", value: "ctrl+alt+v", display: "Ctrl+Option+V"},
  )
  assert.deepEqual(
    chordFromKeyboardEvent({key: "F9"}, "windows"),
    {kind: "chord", value: "f9", display: "F9"},
  )
  assert.equal(chordFromKeyboardEvent({key: "Control", ctrlKey: true}, "windows").kind, "modifier")
})

test("capture refuses bare typing, Shift-only letters and duplicate modifiers", () => {
  for (const event of [
    {key: "a"},
    {key: "1"},
    {key: "Home"},
    {key: "a", shiftKey: true},
    {key: "1", shiftKey: true},
    {key: " ", shiftKey: true},
  ]) {
    const captured = chordFromKeyboardEvent(event, "windows")
    assert.equal(captured.kind, "invalid", JSON.stringify(event))
    if (captured.kind === "invalid") assert.match(captured.message, /steal typing|modifier other than Shift/)
  }
  // Cmd+Ctrl is a real distinct chord on macOS, not a duplicate; a duplicate
  // physical modifier only reaches the store as a typed string (tested above).
  const macCmdCtrl = chordFromKeyboardEvent({key: "v", metaKey: true, ctrlKey: true}, "macos")
  assert.equal(macCmdCtrl.kind, "chord")
  if (macCmdCtrl.kind === "chord") assert.equal(macCmdCtrl.value, "mod+ctrl+v")

  const shiftedPunctuation = chordFromKeyboardEvent({key: "!", shiftKey: true}, "windows")
  assert.equal(shiftedPunctuation.kind, "invalid")
  if (shiftedPunctuation.kind === "invalid") assert.match(shiftedPunctuation.message, /Shift/)
})

test("a captured host chord resolves through the W5a resolver", () => {
  const captured = chordFromKeyboardEvent({key: "p", ctrlKey: true}, "windows")
  assert.equal(captured.kind, "chord")
  if (captured.kind !== "chord") return
  const check = resolveVoiceBind({action: "dictate", value: captured.value, platform: "windows"})
  assert.equal(check.requiresConfirmation, true)
  assert.ok(check.collisions.some(collision =>
    collision.kind === "host" && collision.action === "command.palette.show"))

  const reserved = chordFromKeyboardEvent({key: "c", ctrlKey: true}, "windows")
  assert.equal(reserved.kind, "chord")
  if (reserved.kind !== "chord") return
  const blocked = resolveVoiceBind({action: "dictate", value: reserved.value, platform: "windows"})
  assert.equal(blocked.blocked, true)
  assert.ok(blocked.collisions.some(collision =>
    collision.kind === "reserved" && collision.action === "app.exit"))
})

test("capture is refused while an editable field has focus", () => {
  assert.equal(isEditableCaptureTarget({tagName: "INPUT"}), true)
  assert.equal(isEditableCaptureTarget({tagName: "textarea"}), true)
  assert.equal(isEditableCaptureTarget({tagName: "SELECT"}), true)
  assert.equal(isEditableCaptureTarget({tagName: "DIV", isContentEditable: true}), true)
  assert.equal(isEditableCaptureTarget({tagName: "DIV", getAttribute: name => name === "role" ? "textbox" : null}), true)
  assert.equal(isEditableCaptureTarget({tagName: "BUTTON"}), false)
  assert.equal(isEditableCaptureTarget(null), false)
  assert.match(captureBlockedReason({tagName: "INPUT"}) ?? "", /text field/)
  assert.equal(captureBlockedReason({tagName: "BUTTON"}), null)
})

test("leaving the Keybinds tab stops an armed capture", () => {
  // Only the Keybinds tab owns a capture; every other tab must clear it.
  for (const {id} of SETTINGS_TABS) {
    assert.equal(captureStopsOnTabChange(id, "dictate"), id !== "keybinds", id)
    // With nothing armed a tab change is a no-op on every tab.
    assert.equal(captureStopsOnTabChange(id, null), false, id)
  }
  assert.match(KEYBIND_CAPTURE_TAB_CHANGED_MESSAGE, /left the Keybinds tab/)
  assert.match(KEYBIND_CAPTURE_TAB_CHANGED_MESSAGE, /shortcut is unchanged/)

  // Source audit: the tab guard clears the action from a reactive effect, and
  // the window listener is attached only while an action is armed, so the tab
  // change also detaches it instead of swallowing keys on another tab.
  assert.match(desktopSource, /captureStopsOnTabChange\(tab\(\), captureAction\(\)\)/)
  assert.match(desktopSource,
    /createEffect\(\(\) => \{\s+if \(!captureAction\(\)\) return\s+window\.addEventListener\("keydown", onKeyDown, true\)\s+onCleanup\(\(\) => window\.removeEventListener\("keydown", onKeyDown, true\)\)/)
})

test("the surfaces use the shared mapping and the capture guard", () => {
  assert.match(guiSource, /desktopCommandBind\(keybinds\(\), "dictate", keybindRulesPlatform\(\)\) \?\? undefined/)
  assert.match(guiSource, /desktopCommandBind\(keybinds\(\), "read-last", keybindRulesPlatform\(\)\) \?\? undefined/)
  assert.match(guiSource, /desktopCommandBind\(keybinds\(\), "read-aloud", keybindRulesPlatform\(\)\) \?\? undefined/)
  assert.match(guiSource, /desktopCommandBind\(keybinds\(\), "voices", keybindRulesPlatform\(\)\) \?\? undefined/)
  assert.match(guiSource, /if \(capturing\(\)\) return false/)

  assert.match(tuiSource, /tuiCommandBindPair\(voiceKeybinds\(\), "dictate"\)/)
  assert.match(tuiSource, /bind: dictateBinds\[0\] \?\? false/)
  assert.match(tuiSource, /bind: dictateBinds\[1\] \?\? false/)
  assert.match(tuiSource, /keymap\.shortcuts\(id\)/)

  // The host dispatcher is capture-phase; our listener runs earlier on window,
  // stops the event, and the command getters decline while capture is armed.
  assert.match(desktopSource, /window\.addEventListener\("keydown", onKeyDown, true\)/)
  assert.match(desktopSource, /event\.preventDefault\(\)/)
  assert.match(desktopSource, /event\.stopPropagation\(\)/)
  assert.match(desktopSource, /captureBlockedReason\(document\.activeElement/)
  assert.match(desktopSource, /chordFromKeyboardEvent\(event\)/)
  assert.match(desktopSource, /resolveVoiceBind\(\{action, value, current: props\.keybinds\(\)\}\)/)
  assert.match(desktopSource, /ctx\.dialogs\.confirm\(/)
})

test("the restart limitation matches the W5 spike wording", () => {
  assert.match(KEYBIND_RESTART_LIMITATION, /surface where you saved it/)
  assert.match(KEYBIND_RESTART_LIMITATION, /other surface picks it up on next start/)
  assert.match(KEYBIND_RESTART_LIMITATION, /Settings → Shortcuts/)
  assert.match(KEYBIND_RESTART_LIMITATION, /keeps winning/)
})

test("an unusable stored file is reported, not silently presented as effective", () => {
  assert.match(keybindStoreNotice("malformed"), /could not be read/)
  assert.match(keybindStoreNotice("malformed"), /defaults/)
  assert.match(keybindStoreNotice("incompatible"), /unsupported format/)
  for (const status of ["io", "unavailable"]) {
    assert.match(keybindStoreNotice(status), /could not be read.*defaults/)
  }
  for (const status of ["malformed", "incompatible"]) {
    assert.doesNotMatch(keybindStoreNotice(status), /replaces the file/)
  }
  assert.equal(keybindStoreNotice("ok"), "")
  assert.equal(keybindStoreNotice("missing"), "")
})
