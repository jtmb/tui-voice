import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  DEFAULT_VOICE_BINDS,
  KEYBIND_DIALOG_EFFECTIVE_LABEL,
  KEYBIND_DIALOG_VOICE_LABEL,
  KEYBIND_HOST_SETTINGS_NOTICE,
  MAX_BIND_ALTERNATIVES,
  OPENCODE_DEFAULT_BINDS,
  OPENCODE_DEFAULT_BINDS_READ_AT,
  OPENCODE_DEFAULT_BINDS_SOURCE_URL,
  RESERVED_BINDS,
  TUI_VOICE_BINDS,
  VOICE_ACTIONS,
  VOICE_ACTION_IDS,
  VOICE_SUPPORT_COMMANDS,
  bindPlanFor,
  canonicalChordForPlatform,
  checkBindable,
  defaultBindsFor,
  formatBindForDisplay,
  formatChordForDisplay,
  formatKeybindDisplay,
  hasDuplicatePhysicalModifier,
  isBareChord,
  isDisabledBindValue,
  normalizeVoiceBindOverrides,
  parseBind,
  parseChord,
  platformOf,
  reservedBindFor,
  resolveVoiceBind,
  voiceAction,
} from "../src/keybinds.ts"

const guiSource = readFileSync(new URL("../src/gui_renderer.tsx", import.meta.url), "utf8")
const tuiSource = readFileSync(new URL("../tui.tsx", import.meta.url), "utf8")
const keybindSource = readFileSync(new URL("../src/keybinds.ts", import.meta.url), "utf8")

test("defaults match the command ids and binds registered today", () => {
  assert.deepEqual(VOICE_ACTION_IDS, ["dictate", "read-last", "read-aloud", "voices", "live"])
  assert.deepEqual(VOICE_ACTIONS.map(action => action.id), [...VOICE_ACTION_IDS])

  const desktop = VOICE_ACTIONS.map(action => action.desktop.map(registration => registration.commandId))
  assert.deepEqual(desktop, [
    ["tui-voice.dictate"],
    ["tui-voice.read-last"],
    ["tui-voice.read-aloud"],
    ["tui-voice.voices"],
    ["tui-voice.live"],
  ])
  const tui = VOICE_ACTIONS.map(action => action.tui.map(registration => registration.commandId))
  assert.deepEqual(tui, [
    ["tui.voice.toggle", "tui.voice.toggle.alt"],
    ["tui.voice.read-last"],
    ["tui.voice.mute", "tui.voice.mute.alt"],
    [],
    ["tui.voice.live"],
  ])
  // Desktop Live (owner decision 2026-12-04) is a rebindable voice action on both surfaces.
  assert.match(guiSource,
    /id: "live",\s+title: "Voice: start or stop Live conversation",[\s\S]*?bind: desktopCommandBind\(keybinds\(\), "live", keybindRulesPlatform\(\)\) \?\? undefined/)
  assert.match(tuiSource, /id: "tui\.voice\.live",[\s\S]*?bind: liveBinds\[0\] \?\? false/)
  assert.match(tuiSource, /tuiCommandBindPair\(voiceKeybinds\(\), "live"\)/)

  // Desktop reads the exact command registration, not a copied guess. Each
  // bind comes from the shared store through the UI mapping helper, so a saved
  // chord re-runs the Command getter.
  assert.match(guiSource,
    /id: "dictate",\s+title: "Voice: start or stop dictation",[\s\S]*?bind: desktopCommandBind\(keybinds\(\), "dictate", keybindRulesPlatform\(\)\) \?\? undefined/)
  assert.match(guiSource,
    /id: "read-last",\s+title: "Voice: read the last reply aloud",[\s\S]*?bind: desktopCommandBind\(keybinds\(\), "read-last", keybindRulesPlatform\(\)\) \?\? undefined/)
  assert.match(guiSource,
    /id: "read-aloud",\s+title: "Voice: toggle reading replies aloud",[\s\S]*?bind: desktopCommandBind\(keybinds\(\), "read-aloud", keybindRulesPlatform\(\)\) \?\? undefined/)
  assert.match(guiSource,
    /id: "voices",\s+title: "Voice: local voices and cloned voices",[\s\S]*?bind: desktopCommandBind\(keybinds\(\), "voices", keybindRulesPlatform\(\)\) \?\? undefined/)
  assert.match(guiSource, /capturing\(\)\) return false/)

  // TUI reads the same ids, including the two-id toggle and read-aloud pair.
  // The pair helper keeps the primary and legacy alternate in one plan.
  assert.match(tuiSource, /id: "tui\.voice\.toggle",\s+title: "Voice: Dictate into message",[\s\S]*?bind: dictateBinds\[0\] \?\? false/)
  assert.match(tuiSource,
    /id: "tui\.voice\.toggle\.alt",\s+title: "Voice: Dictate into message \(Ctrl\+Alt\+V\)",[\s\S]*?bind: dictateBinds\[1\] \?\? false/)
  assert.match(tuiSource, /id: "tui\.voice\.mute",\s+title: "Voice: Toggle reply sound",[\s\S]*?bind: readAloudBinds\[0\] \?\? false/)
  assert.match(tuiSource,
    /id: "tui\.voice\.mute\.alt",\s+title: "Voice: Toggle reply sound \(F10\)",[\s\S]*?bind: readAloudBinds\[1\] \?\? false/)
  assert.match(tuiSource, /tuiCommandBindPair\(voiceKeybinds\(\), "dictate"\)/)
  assert.match(tuiSource, /tuiCommandBindPair\(voiceKeybinds\(\), "read-last"\)/)
  assert.match(tuiSource, /tuiCommandBindPair\(voiceKeybinds\(\), "read-aloud"\)/)

  // Read-last has a palette command and no TUI default bind.
  const readLastStart = tuiSource.indexOf('id: "tui.voice.read-last"')
  const readLastEnd = tuiSource.indexOf('id: "tui.voice.mic"', readLastStart)
  assert.ok(readLastStart > 0 && readLastEnd > readLastStart)
  assert.match(tuiSource.slice(readLastStart, readLastEnd), /bind: readLastBinds\[0\] \?\? false/)

  // Support commands are not editable but still participate in conflicts.
  assert.deepEqual(VOICE_SUPPORT_COMMANDS.map(command => command.bind), ["ctrl+alt+s"])
  assert.match(tuiSource, /id: "tui\.voice\.settings",[\s\S]*?bind: "ctrl\+alt\+s"/)

  // The exported defaults are exactly what those registrations say.
  for (const action of VOICE_ACTIONS) {
    const desktopBind = action.desktop[0]?.bind ?? "none"
    assert.equal(DEFAULT_VOICE_BINDS[action.id], desktopBind)
    assert.deepEqual(defaultBindsFor(action.id, "desktop"), desktopBind === "none" ? [] : [desktopBind])
    assert.deepEqual(defaultBindsFor(action.id, "tui"),
      action.tui.flatMap(registration => registration.bind ? [registration.bind] : []))
    assert.deepEqual([...TUI_VOICE_BINDS[action.id]], defaultBindsFor(action.id, "tui"))
  }

  for (const bind of Object.values(DEFAULT_VOICE_BINDS)) {
    if (bind === "none") continue
    const parsed = parseBind(bind)
    assert.equal(parsed.ok, true, bind)
    if (parsed.ok) assert.equal(parsed.canonical, bind)
  }
})

test("chords normalize case, modifier order, aliases and named keys", () => {
  const modShiftV = parseChord("Shift+Mod+V")
  assert.equal(modShiftV.ok, true)
  if (modShiftV.ok) {
    assert.deepEqual(modShiftV.chord.modifiers, ["mod", "shift"])
    assert.equal(modShiftV.chord.key, "v")
    assert.equal(modShiftV.chord.canonical, "mod+shift+v")
    const again = parseChord(modShiftV.chord.canonical)
    assert.equal(again.ok, true)
    if (again.ok) assert.equal(again.chord.canonical, "mod+shift+v")
  }

  const cases: [string, string][] = [
    ["CTRL + ALT + v", "ctrl+alt+v"],
    ["cmd+z", "meta+z"],
    ["Command+Shift+Z", "shift+meta+z"],
    ["Super+Page-Down", "meta+pagedown"],
    ["ctrl+alt+[", "ctrl+alt+bracketleft"],
    ["ctrl+alt+]", "ctrl+alt+bracketright"],
    ["ctrl+-", "ctrl+minus"],
    ["ctrl+.", "ctrl+period"],
    ["shift+return", "shift+return"],
    ["ctrl+alt+shift+k", "ctrl+alt+shift+k"],
    ["f24", "f24"],
    ["0", "0"],
  ]
  for (const [input, canonical] of cases) {
    const parsed = parseChord(input)
    assert.equal(parsed.ok, true, input)
    if (parsed.ok) assert.equal(parsed.chord.canonical, canonical)
  }

  // Syntax parsing deliberately allows bare and reserved chords; the bind
  // gate below is what rejects them.
  for (const input of ["a", "1", "escape", "tab"]) {
    assert.equal(parseChord(input).ok, true, input)
  }

  const failures: [unknown, string][] = [
    ["", "empty"],
    [42, "invalid-type"],
    ["ctrl", "missing-key"],
    ["ctrl+", "empty-token"],
    ["ctrl++v", "empty-token"],
    ["ctrl+a+b", "multiple-keys"],
    ["ctrl+ctrl+a", "duplicate-modifier"],
    ["ctrl+foo", "unknown-token"],
    ["ctrl+f25", "unknown-token"],
  ]
  for (const [input, error] of failures) {
    const parsed = parseChord(input)
    assert.equal(parsed.ok, false, String(input))
    if (!parsed.ok) assert.equal(parsed.error, error, String(input))
  }
})

test("binds support none/false, comma alternatives and dedupe", () => {
  for (const input of ["none", "NONE", "false", "off", "disabled", "unbound", "", false, null, undefined]) {
    assert.equal(isDisabledBindValue(input), true, String(input))
    const parsed = parseBind(input)
    assert.equal(parsed.ok, true, String(input))
    if (parsed.ok) {
      assert.equal(parsed.disabled, true)
      assert.equal(parsed.canonical, "none")
      assert.deepEqual(parsed.chords, [])
    }
  }
  for (const input of [true, 0, [], {}]) {
    assert.equal(isDisabledBindValue(input), false, String(input))
    assert.equal(parseBind(input).ok, false, String(input))
  }

  const alternatives = parseBind("F9, ctrl+ alt + v")
  assert.equal(alternatives.ok, true)
  if (alternatives.ok) {
    assert.equal(alternatives.canonical, "f9,ctrl+alt+v")
    assert.deepEqual(alternatives.chords.map(chord => chord.canonical), ["f9", "ctrl+alt+v"])
  }

  const deduped = parseBind("f9,F9,ctrl+alt+v")
  assert.equal(deduped.ok, true)
  if (deduped.ok) assert.equal(deduped.canonical, "f9,ctrl+alt+v")

  const tooMany = parseBind(Array.from({length: MAX_BIND_ALTERNATIVES + 1}, (_, index) => `f${index + 1}`).join(","))
  assert.equal(tooMany.ok, false)
  if (!tooMany.ok) assert.equal(tooMany.error, "too-many-alternatives")

  for (const input of ["f9,", ",f9", "f9,,ctrl+alt+v"]) {
    const parsed = parseBind(input)
    assert.equal(parsed.ok, false, input)
    if (!parsed.ok) assert.equal(parsed.error, "empty-token")
  }

  // Bare keys would steal typing; F-keys are the exception.
  for (const input of ["a", "V", "1", "0", "home", "space", "left"]) {
    const parsed = parseBind(input)
    assert.equal(parsed.ok, false, input)
    if (!parsed.ok) assert.equal(parsed.error, "bare-key", input)
  }
  for (const input of ["f1", "f9", "F10", "f24"]) {
    assert.equal(parseBind(input).ok, true, input)
  }
  const bare = parseBind("a")
  assert.equal(bare.ok, false)
  if (!bare.ok) assert.match(bare.message, /modifier or an F-key/)
})

test("reserved chords are rejected and name the reserved use", () => {
  const required = ["escape", "return", "ctrl+c", "ctrl+d", "tab", "shift+tab", "ctrl+tab",
    "ctrl+shift+tab", "alt+up", "alt+down", "alt+left", "alt+right"]
  const available = new Set(RESERVED_BINDS.map(entry => entry.bind))
  for (const bind of required) {
    assert.equal(available.has(bind), true, bind)
    const parsed = parseBind(bind)
    assert.equal(parsed.ok, false, bind)
    if (!parsed.ok) {
      assert.equal(parsed.error, "reserved", bind)
      assert.ok(parsed.reserved, bind)
      assert.equal(parsed.reserved?.bind, bind)
      assert.ok((parsed.reserved?.use.length ?? 0) > 0, bind)
    }
  }

  assert.equal(reservedBindFor("Ctrl+C")?.action, "app.exit")
  assert.equal(reservedBindFor("ALT+DOWN")?.action, "session.tab.next")
  assert.equal(reservedBindFor("ctrl+alt+v"), undefined)

  const escape = parseChord("escape")
  assert.equal(escape.ok, true)
  if (escape.ok) {
    const check = checkBindable([escape.chord])
    assert.equal(check.ok, false)
    if (!check.ok) {
      assert.equal(check.error, "reserved")
      assert.match(check.message, /Interrupt the current session/)
    }
  }
})

test("voice-vs-voice conflicts name the other action", () => {
  const duplicate = resolveVoiceBind({action: "dictate", value: "mod+alt+shift+u", platform: "windows"})
  assert.equal(duplicate.ok, false)
  assert.equal(duplicate.blocked, false)
  assert.equal(duplicate.requiresConfirmation, true)
  assert.equal(duplicate.bind, "mod+alt+shift+u")
  const voice = duplicate.collisions.find(collision => collision.kind === "voice")
  assert.ok(voice)
  if (voice) {
    assert.equal(voice.action, "read-last")
    assert.equal(voice.label, "Read the last reply aloud")
    assert.equal(voice.commandId, "tui-voice.read-last")
    assert.equal(voice.surface, "desktop")
    assert.match(voice.message, /already used by Read the last reply aloud/)
  }

  const tuiToggle = resolveVoiceBind({action: "read-last", value: "f9"})
  assert.equal(tuiToggle.requiresConfirmation, true)
  assert.ok(tuiToggle.collisions.some(collision =>
    collision.kind === "voice" && collision.commandId === "tui.voice.toggle" && collision.surface === "tui"))

  const tuiToggleAlt = resolveVoiceBind({action: "read-last", value: "ctrl+alt+v"})
  assert.ok(tuiToggleAlt.collisions.some(collision =>
    collision.kind === "voice" && collision.commandId === "tui.voice.toggle.alt"))

  const readAloud = resolveVoiceBind({action: "read-last", value: "ctrl+alt+m"})
  assert.ok(readAloud.collisions.some(collision =>
    collision.kind === "voice" && collision.action === "read-aloud" && collision.commandId === "tui.voice.mute"))

  const settings = resolveVoiceBind({action: "read-last", value: "ctrl+alt+s"})
  assert.ok(settings.collisions.some(collision =>
    collision.kind === "voice" && collision.commandId === "tui.voice.settings"))

  // The action's own current default is not a conflict with itself.
  assert.equal(resolveVoiceBind({action: "read-aloud", value: "ctrl+alt+m"}).ok, true)
  assert.equal(resolveVoiceBind({action: "read-last", value: "mod+alt+shift+u"}).ok, true)
  assert.equal(resolveVoiceBind({action: "dictate", value: "f9"}).ok, true)

  // A stored override makes the fallback inert; the explicitly saved old
  // chord is still a collision, not silently migrated.
  const moved = {"read-last": "mod+shift+u"} as const
  assert.equal(resolveVoiceBind({action: "dictate", value: "mod+alt+shift+u", current: moved}).ok, true)
  assert.equal(resolveVoiceBind({action: "dictate", value: "mod+shift+u", current: moved}).requiresConfirmation, true)

  // Invalid current entries are ignored instead of breaking the dialog.
  assert.deepEqual(normalizeVoiceBindOverrides({dictate: "a", "read-last": "ctrl+alt+shift+y", extra: "ctrl+x"}),
    {"read-last": "ctrl+alt+shift+y"})

  const unique = resolveVoiceBind({action: "dictate", value: "ctrl+alt+shift+v"})
  assert.deepEqual(unique, {
    ok: true,
    blocked: false,
    requiresConfirmation: false,
    collisions: [],
    bind: "ctrl+alt+shift+v",
    message: "",
  })
})

test("Desktop read-last fallback and aliases agree on Windows, Linux and macOS", () => {
  assert.deepEqual(DEFAULT_VOICE_BINDS, {
    dictate: "mod+shift+v", "read-last": "mod+alt+shift+u", "read-aloud": "mod+shift+m", voices: "none",
    live: "ctrl+alt+l",
  })
  assert.deepEqual(TUI_VOICE_BINDS, {
    dictate: ["f9", "ctrl+alt+v"], "read-last": [], "read-aloud": ["ctrl+alt+m", "f10"], voices: [],
    live: ["ctrl+alt+l"],
  })
  for (const [platform, alias, label] of [
    ["windows", "Ctrl+Alt+Shift+U", "Ctrl+Alt+Shift+U"],
    ["linux", "Control+Alt+Shift+U", "Ctrl+Alt+Shift+U"],
    ["macos", "Cmd+Option+Shift+U", "Cmd+Option+Shift+U"],
  ] as const) {
    const fallback = defaultBindsFor("read-last", "desktop")[0]!
    assert.equal(formatChordForDisplay(fallback, platform), label, platform)
    assert.equal(canonicalChordForPlatform(fallback, platform), canonicalChordForPlatform(alias, platform), platform)
    const collisions = resolveVoiceBind({action: "dictate", value: alias, platform}).collisions
    assert.ok(collisions.some(c => c.kind === "voice" && c.action === "read-last"), platform)
    assert.equal(resolveVoiceBind({action: "dictate", value: "mod+shift+u", platform})
      .collisions.some(c => c.kind === "voice" && c.action === "read-last"), false, platform)
  }
  assert.equal(resolveVoiceBind({action: "dictate", value: "ctrl+alt+shift+u", platform: "macos"})
    .collisions.some(c => c.kind === "voice" && c.action === "read-last"), false)
})

test("host default conflicts name the host action", () => {
  const palette = resolveVoiceBind({action: "dictate", value: "ctrl+p", platform: "windows"})
  assert.equal(palette.ok, false)
  assert.equal(palette.blocked, false)
  assert.equal(palette.requiresConfirmation, true)
  const host = palette.collisions.find(collision => collision.kind === "host")
  assert.ok(host)
  if (host) {
    assert.equal(host.action, "command.palette.show")
    assert.equal(host.label, "Open the command palette")
    assert.match(host.message, /OpenCode default for Open the command palette/)
  }

  const cases: [string, string][] = [
    ["f2", "model.cycle_recent"],
    ["shift+f2", "model.cycle_recent_reverse"],
    ["ctrl+alt+b", "session.page.up"],
    ["ctrl+alt+d", "session.half.page.down"],
    ["meta+a", "input.select.all"],
    ["ctrl+alt+shift+k", "which-key.layout.toggle"],
    ["ctrl+alt+[", "which-key.group.previous"],
    ["ctrl+shift+t", "session.tab.reopen"],
  ]
  for (const [value, id] of cases) {
    const check = resolveVoiceBind({action: "dictate", value, platform: "windows"})
    assert.equal(check.requiresConfirmation, true, value)
    assert.ok(check.collisions.some(collision => collision.kind === "host" && collision.action === id), value)
  }

  for (const entry of OPENCODE_DEFAULT_BINDS) {
    for (const bind of entry.binds) {
      const parsed = parseChord(bind)
      assert.equal(parsed.ok, true, `${entry.id}: ${bind}`)
      if (parsed.ok) assert.equal(parsed.chord.canonical, bind, `${entry.id}: ${bind}`)
    }
  }
  assert.equal(OPENCODE_DEFAULT_BINDS_SOURCE_URL, "https://opencode.ai/docs/keybinds/")
  assert.match(OPENCODE_DEFAULT_BINDS_READ_AT, /^\d{4}-\d{2}-\d{2}$/)
  assert.match(keybindSource, /does not\s+\*\s+enumerate live host binds/)
  assert.match(keybindSource, /not a\s+\*\s+complete list/)
})

test("reserved and bare shortcuts are hard-blocked, never confirmable", () => {
  for (const value of ["ctrl+c", "escape", "alt+down", "tab", "ctrl+tab"]) {
    const check = resolveVoiceBind({action: "dictate", value, platform: "windows"})
    assert.equal(check.ok, false, value)
    assert.equal(check.blocked, true, value)
    assert.equal(check.requiresConfirmation, false, value)
    const reserved = check.collisions.find(collision => collision.kind === "reserved")
    assert.ok(reserved, value)
    if (reserved) {
      assert.ok(reserved.use.length > 0, value)
      assert.match(reserved.message, /reserved by OpenCode/)
    }
  }

  const bare = resolveVoiceBind({action: "dictate", value: "a"})
  assert.equal(bare.blocked, true)
  assert.equal(bare.requiresConfirmation, false)
  assert.match(bare.message, /modifier or an F-key/)

  const unknown = resolveVoiceBind({action: "nope", value: "ctrl+alt+v"})
  assert.equal(unknown.blocked, true)
  assert.match(unknown.message, /Unknown voice action/)
})

test("none and false disable an action without a conflict", () => {
  for (const value of ["none", false, null, undefined]) {
    const check = resolveVoiceBind({action: "read-last", value})
    assert.equal(check.ok, true)
    assert.equal(check.blocked, false)
    assert.equal(check.requiresConfirmation, false)
    assert.deepEqual(check.collisions, [])
    assert.equal(check.bind, "none")
    assert.equal(check.message, "")
  }
  assert.equal(formatBindForDisplay("none"), "Not set")
  assert.equal(formatBindForDisplay(false), "Not set")
})

test("mod stays portable in storage and platform-aware only in display", () => {
  assert.equal(platformOf("darwin"), "macos")
  assert.equal(platformOf("win32"), "windows")
  assert.equal(platformOf("linux"), "linux")
  assert.equal(formatChordForDisplay("mod+shift+v", "macos"), "Cmd+Shift+V")
  assert.equal(formatChordForDisplay("mod+shift+v", "windows"), "Ctrl+Shift+V")
  assert.equal(formatChordForDisplay("mod+shift+v", "linux"), "Ctrl+Shift+V")
  assert.equal(formatChordForDisplay("meta+z", "macos"), "Cmd+Z")
  assert.equal(formatChordForDisplay("meta+z", "windows"), "Super+Z")
  assert.equal(formatChordForDisplay("alt+up", "macos"), "Option+Up")
  assert.equal(formatChordForDisplay("alt+up", "windows"), "Alt+Up")
  assert.equal(formatBindForDisplay("f9,ctrl+alt+v", "windows"), "F9 or Ctrl+Alt+V")
  assert.equal(formatBindForDisplay("mod+shift+m", "macos"), "Cmd+Shift+M")

  const stored = parseBind("Shift+Mod+V")
  assert.equal(stored.ok, true)
  if (stored.ok) assert.equal(stored.canonical, "mod+shift+v")
})

test("the dialog formatter never claims to override Settings > Shortcuts", () => {
  const platform = "windows"
  assert.equal(KEYBIND_DIALOG_VOICE_LABEL, "Voice setting")
  assert.equal(KEYBIND_DIALOG_EFFECTIVE_LABEL, "OpenCode shortcut (effective)")
  assert.match(KEYBIND_HOST_SETTINGS_NOTICE, /Settings → Shortcuts/)
  assert.match(KEYBIND_HOST_SETTINGS_NOTICE, /wins/)
  assert.match(KEYBIND_HOST_SETTINGS_NOTICE, /does not override/)
  assert.doesNotMatch(KEYBIND_HOST_SETTINGS_NOTICE, /\boverrides\b/)

  const fallback = formatKeybindDisplay({action: "dictate", platform})
  assert.equal(fallback.label, "Start or stop dictation")
  assert.equal(fallback.voice, "Default Ctrl+Shift+V")
  assert.equal(fallback.custom, false)
  assert.equal(fallback.effective, null)
  assert.equal(fallback.hint, KEYBIND_HOST_SETTINGS_NOTICE)

  const custom = formatKeybindDisplay({
    action: "dictate",
    overrides: {dictate: "ctrl+alt+shift+v"},
    effective: "Ctrl+Shift+V",
    platform,
  })
  assert.equal(custom.voice, "Ctrl+Alt+Shift+V")
  assert.equal(custom.custom, true)
  assert.equal(custom.effective, "Ctrl+Shift+V")
  assert.equal(custom.differs, true)
  assert.match(custom.hint, /OpenCode is using Ctrl\+Shift\+V/)
  assert.match(custom.hint, /Settings → Shortcuts/)
  assert.match(custom.hint, /wins/)
  assert.doesNotMatch(custom.hint, /\boverrides\b/)

  const same = formatKeybindDisplay({action: "dictate", effective: "Ctrl+Shift+V", platform})
  assert.equal(same.differs, false)
  assert.equal(same.hint, "OpenCode is using this shortcut.")

  const parts = formatKeybindDisplay({action: "dictate", effective: ["Ctrl", "Alt", "V"], platform})
  assert.equal(parts.effective, "Ctrl+Alt+V")
  assert.equal(parts.differs, true)

  const noEffective = formatKeybindDisplay({action: "voices", effective: "none", platform})
  assert.equal(noEffective.effective, "Not set")
  assert.match(noEffective.hint, /reports no shortcut/)

  const tui = formatKeybindDisplay({action: "dictate", surface: "tui", platform})
  assert.equal(tui.voice, "Default F9 or Ctrl+Alt+V")

  const unbound = formatKeybindDisplay({action: "voices", platform})
  assert.equal(unbound.voice, "Not set")
})

test("two-id TUI actions replace both defaults with one custom chord", () => {
  assert.deepEqual(bindPlanFor("dictate", "desktop").map(plan => plan.bind), ["mod+shift+v"])
  assert.deepEqual(bindPlanFor("dictate", "tui").map(plan => plan.bind), ["f9", "ctrl+alt+v"])
  assert.deepEqual(bindPlanFor("read-aloud", "tui").map(plan => plan.bind), ["ctrl+alt+m", "f10"])

  const custom = bindPlanFor("dictate", "tui", {dictate: "ctrl+alt+shift+v"})
  assert.deepEqual(custom.map(plan => plan.bind), ["ctrl+alt+shift+v", null])
  assert.deepEqual(custom.map(plan => plan.custom), [true, true])

  const disabled = bindPlanFor("dictate", "tui", {dictate: "none"})
  assert.deepEqual(disabled.map(plan => plan.bind), [null, null])
  assert.deepEqual(disabled.map(plan => plan.custom), [true, true])
  assert.deepEqual(bindPlanFor("read-last", "desktop", {"read-last": "none"}).map(plan => plan.bind), [null])

  // The old alternates are gone, so the defaults no longer collide.
  const after = bindPlanFor("read-last", "tui", {dictate: "ctrl+alt+shift+v"})
  assert.deepEqual(after.map(plan => plan.bind), [null])
  assert.equal(voiceAction("dictate")?.desktop[0]?.commandId, "tui-voice.dictate")
  assert.equal(voiceAction("missing"), undefined)
})

test("mod is the same physical chord as the platform's primary modifier", () => {
  assert.equal(canonicalChordForPlatform("mod+p", "windows"), "ctrl+p")
  assert.equal(canonicalChordForPlatform("mod+p", "linux"), "ctrl+p")
  assert.equal(canonicalChordForPlatform("mod+p", "macos"), "meta+p")

  // A captured Ctrl+P on Windows is mod+p, so it must warn about the host
  // default; Cmd+P on macOS is a different chord from Ctrl+P.
  const windows = resolveVoiceBind({action: "dictate", value: "mod+p", platform: "windows"})
  assert.equal(windows.requiresConfirmation, true)
  assert.ok(windows.collisions.some(collision =>
    collision.kind === "host" && collision.action === "command.palette.show"))
  const mac = resolveVoiceBind({action: "dictate", value: "mod+p", platform: "macos"})
  assert.equal(mac.collisions.some(collision =>
    collision.kind === "host" && collision.action === "command.palette.show"), false)

  // Ctrl+Shift+V is dictation's own default on Windows, so another action
  // taking it is a voice collision there but not Cmd+Shift+V on macOS.
  const ctrlShiftV = resolveVoiceBind({action: "read-last", value: "ctrl+shift+v", platform: "windows"})
  assert.ok(ctrlShiftV.collisions.some(collision =>
    collision.kind === "voice" && collision.action === "dictate"))
  assert.equal(resolveVoiceBind({action: "read-last", value: "ctrl+shift+v", platform: "macos"})
    .collisions.some(collision => collision.kind === "voice" && collision.action === "dictate"), false)

  // The reserved hard-block follows the same expansion.
  for (const value of ["mod+c", "mod+d", "mod+tab", "mod+shift+tab"]) {
    const check = resolveVoiceBind({action: "dictate", value, platform: "windows"})
    assert.equal(check.blocked, true, value)
  }
  // Host defaults keep their confirmation, not a hard block.
  for (const value of ["mod+p", "mod+shift+t"]) {
    const check = resolveVoiceBind({action: "dictate", value, platform: "windows"})
    assert.equal(check.requiresConfirmation, true, value)
  }
  // Cmd+C is copy on macOS, not the host's Ctrl+C app.exit.
  assert.equal(resolveVoiceBind({action: "dictate", value: "mod+c", platform: "macos"}).blocked, false)
  const macReserved = resolveVoiceBind({action: "dictate", value: "ctrl+c", platform: "macos"})
  assert.equal(macReserved.blocked, true)
  assert.ok(macReserved.collisions.some(collision =>
    collision.kind === "reserved" && collision.action === "app.exit"))
})

test("Shift alone or a duplicate physical modifier is rejected", () => {
  for (const value of ["shift+a", "shift+1", "shift+space", "shift+comma"]) {
    const parsed = parseBind(value, "windows")
    assert.equal(parsed.ok, false, value)
    if (!parsed.ok) assert.equal(parsed.error, "bare-key", value)
    const check = resolveVoiceBind({action: "dictate", value, platform: "windows"})
    assert.equal(check.blocked, true, value)
  }
  // Shift over a non-printable key or an F-key is still bindable.
  assert.equal(parseBind("shift+return", "windows").ok, true)
  assert.equal(parseBind("shift+f9", "windows").ok, true)

  const shiftA = parseChord("shift+a")
  assert.equal(shiftA.ok, true)
  if (shiftA.ok) {
    assert.equal(isBareChord(shiftA.chord), true)
    const check = checkBindable([shiftA.chord], "windows")
    assert.equal(check.ok, false)
    if (!check.ok) assert.match(check.message, /modifier other than Shift/)
  }

  const duplicate = parseChord("mod+ctrl+v")
  assert.equal(duplicate.ok, true)
  if (duplicate.ok) {
    assert.equal(hasDuplicatePhysicalModifier(duplicate.chord, "windows"), true)
    assert.equal(hasDuplicatePhysicalModifier(duplicate.chord, "macos"), false)
    assert.doesNotMatch(formatChordForDisplay(duplicate.chord, "windows"), /Ctrl\+Ctrl/)
  }
  const modCtrl = parseBind("mod+ctrl+v", "windows")
  assert.equal(modCtrl.ok, false)
  if (!modCtrl.ok) {
    assert.equal(modCtrl.error, "duplicate-modifier")
    assert.doesNotMatch(modCtrl.message, /Ctrl\+Ctrl/)
  }
  assert.equal(parseBind("mod+ctrl+v", "macos").ok, true)
  const modMeta = parseBind("mod+meta+v", "macos")
  assert.equal(modMeta.ok, false)
  if (!modMeta.ok) assert.equal(modMeta.error, "duplicate-modifier")
  assert.equal(parseBind("mod+meta+v", "windows").ok, true)

  const check = resolveVoiceBind({action: "dictate", value: "mod+ctrl+v", platform: "windows"})
  assert.equal(check.blocked, true)
  assert.match(check.message, /main modifier twice/)
})

test("reserved wins over a bare key in a mixed bind", () => {
  const parsed = parseBind("a,escape", "windows")
  assert.equal(parsed.ok, false)
  if (!parsed.ok) {
    assert.equal(parsed.error, "reserved")
    assert.match(parsed.message, /Interrupt the current session/)
  }
  const check = resolveVoiceBind({action: "dictate", value: "a,escape", platform: "windows"})
  assert.equal(check.blocked, true)
  assert.ok(check.collisions.some(collision => collision.kind === "reserved"))
  assert.match(check.message, /reserved by OpenCode/)
  assert.doesNotMatch(check.message, /bare key/)
})

test("effective alternatives stay alternatives and none is compared honestly", () => {
  const tuiDefaults = formatKeybindDisplay({
    action: "dictate",
    surface: "tui",
    effectiveAlternatives: ["F9", "Ctrl+Alt+V"],
    platform: "windows",
  })
  assert.equal(tuiDefaults.effective, "F9 or Ctrl+Alt+V")
  assert.equal(tuiDefaults.differs, false)
  assert.equal(tuiDefaults.hint, "OpenCode is using this shortcut.")

  const custom = formatKeybindDisplay({
    action: "dictate",
    overrides: {dictate: "ctrl+alt+shift+v"},
    surface: "tui",
    effectiveAlternatives: ["F9", "Ctrl+Alt+V"],
    platform: "windows",
  })
  assert.equal(custom.effective, "F9 or Ctrl+Alt+V")
  assert.equal(custom.differs, true)
  assert.match(custom.hint, /OpenCode is using F9 or Ctrl\+Alt\+V/)

  const noneWithHost = formatKeybindDisplay({
    action: "dictate",
    overrides: {dictate: "none"},
    surface: "tui",
    effectiveAlternatives: ["F9"],
    platform: "windows",
  })
  assert.equal(noneWithHost.voice, "Not set")
  assert.equal(noneWithHost.effective, "F9")
  assert.equal(noneWithHost.differs, true)
  assert.match(noneWithHost.hint, /has the shortcut off/)
  assert.match(noneWithHost.hint, /OpenCode is using F9/)
  assert.match(noneWithHost.hint, /Settings → Shortcuts/)

  const noneWithNone = formatKeybindDisplay({
    action: "dictate",
    overrides: {dictate: "none"},
    effectiveAlternatives: [],
    platform: "windows",
  })
  assert.equal(noneWithNone.effective, "Not set")
  assert.equal(noneWithNone.differs, false)
  assert.match(noneWithNone.hint, /reports no shortcut/)
})
