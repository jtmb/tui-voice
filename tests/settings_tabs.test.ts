import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import {
  SETTINGS_CONTROLS,
  SETTING_STORE_KEYS,
  SETTINGS_TABS,
  SETTINGS_TAB_IDS,
  controlTab,
  controlsFor,
  nextTab,
  previousTab,
  stepTab,
  tabAt,
  tabIndex,
} from "../src/settings_tabs.ts"

const guiSource = readFileSync(new URL("../gui/init.js", import.meta.url), "utf8")
const tuiSource = readFileSync(new URL("../tui.tsx", import.meta.url), "utf8")

test("both surfaces share one tab order", () => {
  assert.deepEqual(SETTINGS_TAB_IDS, ["voices", "dictation", "read-aloud", "live", "keybinds"])
  assert.deepEqual(SETTINGS_TABS.map(tab => tab.label), ["Voices", "Dictation", "Read-aloud", "Live", "Keybinds"])
  assert.equal(new Set(SETTINGS_TAB_IDS).size, SETTINGS_TAB_IDS.length)
  // The TUI dialog renders this exact list; Desktop 2.6 uses native titled sections.
  assert.match(tuiSource, /<For each=\{SETTINGS_TABS\}>/)
  assert.match(guiSource, /ctx\.AddSettingsPage\(\{/)
  for (const title of ["Read aloud", "Speech models", "Live conversation", "Shortcuts"]) {
    assert.match(guiSource, new RegExp(`title: "${title}"`), `Desktop 2.6 page lost section: ${title}`)
  }
})

test("next and previous wrap around the ends", () => {
  assert.equal(nextTab("voices"), "dictation")
  assert.equal(nextTab("read-aloud"), "live")
  assert.equal(nextTab("live"), "keybinds")
  assert.equal(nextTab("keybinds"), "voices")
  assert.equal(previousTab("voices"), "keybinds")
  assert.equal(previousTab("dictation"), "voices")
  assert.equal(stepTab("keybinds", 1), "voices")
  assert.equal(stepTab("voices", -1), "keybinds")
})

test("tabAt wraps any index and an unknown current id starts at Voices", () => {
  assert.equal(tabAt(0), "voices")
  assert.equal(tabAt(-1), "keybinds")
  assert.equal(tabAt(5), "voices")
  assert.equal(tabAt(9), "keybinds")
  assert.equal(tabIndex("dictation"), 1)
  assert.equal(tabIndex("missing"), -1)
  assert.equal(nextTab("missing"), "dictation")
  assert.equal(previousTab("missing"), "keybinds")
})

test("every pre-tab Desktop control still has exactly one tab", () => {
  const expected = {
    voices: [
      "voice-browse", "voice-clones", "voice-search", "voice-language", "voice-kind",
      "voice-list", "voice-preview-stop", "voice-current", "clone-preview", "clone-use",
      "clone-remove", "clone-record-name", "clone-record-length", "clone-record",
      "clone-cancel", "clone-model-setup", "clone-import",
    ],
    dictation: ["dictation-status"],
    "read-aloud": ["read-aloud-toggle", "read-aloud-voice"],
    live: ["live-notice"],
    keybinds: [
      "keybind-dictate", "keybind-read-last", "keybind-read-aloud",
      "keybind-voices", "keybinds-notice",
    ],
  }
  assert.deepEqual(SETTINGS_CONTROLS.desktop, expected)
  const all = SETTINGS_TAB_IDS.flatMap(tab => [...controlsFor("desktop", tab)])
  assert.equal(all.length, 26)
  assert.equal(new Set(all).size, all.length)
  for (const tab of SETTINGS_TAB_IDS) {
    for (const control of controlsFor("desktop", tab)) {
      assert.equal(controlTab("desktop", control), tab)
    }
  }
  // Desktop 2.6 still renders the equivalent native settings controls.
  for (const label of [
    "Browse voices", "Local clones", "Reading voice", "Read replies aloud",
    "Speech models", "Unload now", "Live conversation", "Shortcuts",
  ]) {
    assert.ok(guiSource.includes(label), `Desktop 2.6 page lost: ${label}`)
  }
})

test("every pre-tab TUI setting still has exactly one tab", () => {
  const expected = {
    voices: ["voice", "testSpeech"],
    dictation: ["mic", "threshold", "gain", "test", "idle", "unload", "reset"],
    "read-aloud": ["readAloud"],
    live: ["live", "liveDestination", "liveSilence"],
    keybinds: [
      "keybind-dictate", "keybind-read-last", "keybind-read-aloud",
      "keybind-voices", "keybinds-notice",
    ],
  }
  assert.deepEqual(SETTINGS_CONTROLS.tui, expected)
  const all = SETTINGS_TAB_IDS.flatMap(tab => [...controlsFor("tui", tab)])
  assert.equal(all.length, 18)
  assert.equal(new Set(all).size, all.length)
  for (const tab of SETTINGS_TAB_IDS) {
    for (const control of controlsFor("tui", tab)) {
      assert.equal(controlTab("tui", control), tab)
    }
  }
  // Each row is assigned through tabOf(...), so a row cannot fall out of the dialog.
  for (const control of ["voice", "testSpeech", "mic", "threshold", "gain", "test", "idle", "unload", "reset", "readAloud", "live", "liveDestination", "liveSilence",
    "keybind-dictate", "keybind-read-last", "keybind-read-aloud", "keybind-voices", "keybinds-notice"]) {
    assert.match(tuiSource, new RegExp(`id: "${control}"`), `TUI dialog lost row: ${control}`)
    assert.match(tuiSource, new RegExp(`tabOf\\("tui", "${control}"\\)`), `TUI row has no tab: ${control}`)
  }
  assert.match(tuiSource, /const IDLE_CHOICES = VOICE_IDLE_CHOICES/)
  assert.match(tuiSource, /helperPayload\(\["warm", "--stop"\]/)
  assert.match(tuiSource, /keybindRowsTui\(/)
  assert.match(tuiSource, /keymap\.shortcuts\(/)
  assert.match(tuiSource, /KEYBIND_DIALOG_EFFECTIVE_LABEL/)
  // The cloud warning is wired from the pure helper, not inlined copy.
  assert.match(tuiSource, /liveCloudWarning\(liveDestination\(\)\)/)
  assert.match(tuiSource, /liveDestinationLabel\(destination\)/)
})

test("the Keybinds tab lists every voice action with its store and host wiring", () => {
  const expected = [
    "keybind-dictate", "keybind-read-last", "keybind-read-aloud",
    "keybind-voices", "keybinds-notice",
  ]
  assert.deepEqual(SETTINGS_CONTROLS.desktop.keybinds, expected)
  assert.deepEqual(SETTINGS_CONTROLS.tui.keybinds, expected)

  // Desktop 2.6 lists the native shortcuts through the host Command service.
  assert.match(guiSource, /title: "Shortcuts"/)
  assert.match(guiSource, /ctx\.services\.Commands\.Keybind\("tui-voice\." \+ key\)/)
  // TUI rows read the same stored binds and the host keymap shortcuts.
  assert.match(tuiSource, /keybindRowsTui\(\{/)
  assert.match(tuiSource, /tuiCommandBindPair\(voiceKeybinds\(\), "dictate"\)/)
  assert.match(tuiSource, /keymap\.shortcuts\(id\)/)
  assert.match(tuiSource, /KEYBIND_RESTART_LIMITATION/)

  assert.doesNotMatch(SETTINGS_CONTROLS.desktop.keybinds.join(","), /readAloud|mic|threshold|gain/)
  assert.doesNotMatch(SETTINGS_CONTROLS.tui.keybinds.join(","), /readAloud|mic|threshold|gain/)
})

test("moving controls into tabs did not rename a store key", () => {
  assert.deepEqual(SETTING_STORE_KEYS.desktop, {
    voice: "prefs.voice",
    readAloud: "prefs.readAloud",
  })
  assert.deepEqual(SETTING_STORE_KEYS.tui, {
    mic: "mic",
    voice: "voice",
    threshold: "threshold",
    gain: "gain",
    readAloud: "readAloud",
    idleMinutes: "idleMinutes",
    liveSilence: "liveSilence",
  })
  // The writers the controls use are unchanged in both surfaces.
  assert.match(guiSource, /Store\.Value\("readAloud", false\)/)
  assert.match(guiSource, /Store\.Value\("voice", "heart"\)/)
  assert.match(guiSource, /enabled\.Set\(on\)/)
  assert.match(guiSource, /voice\.Set\(/)
  assert.match(tuiSource, /saveSetting\("readAloud"/)
  assert.match(tuiSource, /planReadAloudWrite\(/)
  assert.match(tuiSource, /saveSetting\("voice"/)
  assert.match(tuiSource, /cycleNumber\("threshold"/)
  assert.match(tuiSource, /cycleNumber\("gain"/)
})
