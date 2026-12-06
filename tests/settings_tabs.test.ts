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

const desktopSource = readFileSync(new URL("../src/voice_library.tsx", import.meta.url), "utf8")
const guiSource = readFileSync(new URL("../src/gui_renderer.tsx", import.meta.url), "utf8")
const tuiSource = readFileSync(new URL("../tui.tsx", import.meta.url), "utf8")

test("both surfaces share one tab order", () => {
  assert.deepEqual(SETTINGS_TAB_IDS, ["voices", "dictation", "read-aloud", "live", "keybinds"])
  assert.deepEqual(SETTINGS_TABS.map(tab => tab.label), ["Voices", "Dictation", "Read-aloud", "Live", "Keybinds"])
  assert.equal(new Set(SETTINGS_TAB_IDS).size, SETTINGS_TAB_IDS.length)
  // Both dialogs render this exact list instead of keeping their own copy.
  assert.match(desktopSource, /<For each=\{SETTINGS_TABS\}>/)
  assert.match(tuiSource, /<For each=\{SETTINGS_TABS\}>/)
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
  // The visible labels for those controls are still in the dialog.
  for (const label of [
    "Browse voices", "Cloned voices", "Selected voice:", "Stop preview", "Search voices",
    "Voice language", "Voice type", "Record a new voice", "Recording length",
    "Import a recording…", "Read replies aloud", "Change voice", "Keybinds",
    "Live conversation",
  ]) {
    assert.ok(desktopSource.includes(label), `Desktop dialog lost: ${label}`)
  }
})

test("every pre-tab TUI setting still has exactly one tab", () => {
  const expected = {
    voices: ["voice", "testSpeech"],
    dictation: ["mic", "threshold", "gain", "test", "idle", "reset"],
    "read-aloud": ["readAloud"],
    live: ["live", "liveDestination", "liveSilence"],
    keybinds: [
      "keybind-dictate", "keybind-read-last", "keybind-read-aloud",
      "keybind-voices", "keybinds-notice",
    ],
  }
  assert.deepEqual(SETTINGS_CONTROLS.tui, expected)
  const all = SETTINGS_TAB_IDS.flatMap(tab => [...controlsFor("tui", tab)])
  assert.equal(all.length, 17)
  assert.equal(new Set(all).size, all.length)
  for (const tab of SETTINGS_TAB_IDS) {
    for (const control of controlsFor("tui", tab)) {
      assert.equal(controlTab("tui", control), tab)
    }
  }
  // Each row is assigned through tabOf(...), so a row cannot fall out of the dialog.
  for (const control of ["voice", "testSpeech", "mic", "threshold", "gain", "test", "idle", "reset", "readAloud", "live", "liveDestination", "liveSilence",
    "keybind-dictate", "keybind-read-last", "keybind-read-aloud", "keybind-voices", "keybinds-notice"]) {
    assert.match(tuiSource, new RegExp(`id: "${control}"`), `TUI dialog lost row: ${control}`)
    assert.match(tuiSource, new RegExp(`tabOf\\("tui", "${control}"\\)`), `TUI row has no tab: ${control}`)
  }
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

  // Desktop saves through the shared store and reads the host's effective bind.
  assert.match(desktopSource, /keybindRowsDesktop\(/)
  assert.match(desktopSource, /ctx\.keybinds\.keybind\(commandId\)/)
  assert.match(desktopSource, /resolveVoiceBind\(/)
  assert.match(desktopSource, /KEYBIND_HOST_SETTINGS_NOTICE/)
  assert.match(desktopSource, /KEYBIND_RESTART_LIMITATION/)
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
  assert.match(guiSource, /prefs\.value, voice: id/)
  assert.match(guiSource, /readAloud: plan\.to/)
  assert.match(guiSource, /planReadAloudWrite\(/)
  assert.match(tuiSource, /saveSetting\("readAloud"/)
  assert.match(tuiSource, /planReadAloudWrite\(/)
  assert.match(tuiSource, /saveSetting\("voice"/)
  assert.match(tuiSource, /cycleNumber\("threshold"/)
  assert.match(tuiSource, /cycleNumber\("gain"/)
})

test("the composer pill rows: dictation first, then Live (2026-12-04), then the existing rows unchanged", () => {
  const start = guiSource.indexOf("rows: [")
  const end = guiSource.indexOf("],", start)
  assert.ok(start >= 0 && end > start)
  const rows = guiSource.slice(start, end)
  const ids = [...rows.matchAll(/id: "([^"]+)"/g)].map(match => match[1])
  assert.deepEqual(ids, ["dictate", "live", "live-mute", "read", "auto", "settings"])
  assert.match(rows, /label: "Voice settings"/)
  // The Live mute row exists only while Live is on, and never writes read-aloud.
  assert.match(rows, /\.\.\.\(live \? \[\{\s+id: "live-mute"/)
  assert.match(rows, /run: \(\) => setLiveMuted\(!liveMuted\(\)\)/)
})
