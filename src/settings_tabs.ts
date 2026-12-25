/**
 * Tab order and reachability for voice settings.
 *
 * The TUI dialog (`tui.tsx` `VoiceSettings`) renders these tabs in this order.
 * Desktop 2.6 uses native titled sections in `gui/init.js`; the control map
 * below still names each legacy Desktop control's tab for the tests. Keeping
 * the list and the step logic here means the order, the wraparound and the
 * "every setting still has a home" contract can be tested without a renderer.
 */

export type SettingsTabId = "voices" | "dictation" | "read-aloud" | "live" | "keybinds"
export type SettingsTab = { readonly id: SettingsTabId; readonly label: string; readonly hint: string }
export type SettingsSurface = "desktop" | "tui"

export const SETTINGS_TABS: readonly SettingsTab[] = [
  { id: "voices", label: "Voices", hint: "Pick the local voice used for spoken replies." },
  { id: "dictation", label: "Dictation", hint: "Microphone and speech capture. Dictation types into the prompt for review." },
  { id: "read-aloud", label: "Read-aloud", hint: "Speak completed replies with a local voice." },
  { id: "live", label: "Live", hint: "Optional hands-free conversation, Off until you turn it on. Audio stays local; the conversation model may be remote." },
  { id: "keybinds", label: "Keybinds", hint: "Choose a shortcut for each voice action." },
]

export const SETTINGS_TAB_IDS: readonly SettingsTabId[] = SETTINGS_TABS.map(tab => tab.id)

export function tabIndex(id: string): number {
  return SETTINGS_TAB_IDS.indexOf(id as SettingsTabId)
}

/** Index lookup that wraps, so callers never need a bounds check. */
export function tabAt(index: number): SettingsTabId {
  const count = SETTINGS_TAB_IDS.length
  return SETTINGS_TAB_IDS[((index % count) + count) % count]
}

/**
 * Step through the shared tab order. Both ends wrap in either direction. An
 * unknown id starts from the first tab, so a stale stored value can never
 * leave the dialog with no panel.
 */
export function stepTab(current: string, direction: number): SettingsTabId {
  const found = tabIndex(current)
  const start = found < 0 ? 0 : found
  return tabAt(start + (direction < 0 ? -1 : 1))
}

export function nextTab(current: string): SettingsTabId {
  return stepTab(current, 1)
}

export function previousTab(current: string): SettingsTabId {
  return stepTab(current, -1)
}

/**
 * Every control each surface exposed before the dialog was split into tabs,
 * mapped to the tab that now shows it. The TUI reads this table for each row's
 * tab (through `tabOf`), so a control cannot silently fall out of the dialog;
 * the tests assert each one is reachable exactly once.
 */
export const SETTINGS_CONTROLS = {
  desktop: {
    voices: [
      "voice-browse",
      "voice-clones",
      "voice-search",
      "voice-language",
      "voice-kind",
      "voice-list",
      "voice-preview-stop",
      "voice-current",
      "clone-preview",
      "clone-use",
      "clone-remove",
      "clone-record-name",
      "clone-record-length",
      "clone-record",
      "clone-cancel",
      "clone-model-setup",
      "clone-import",
    ],
    dictation: ["dictation-status"],
    "read-aloud": ["read-aloud-toggle", "read-aloud-voice"],
    live: ["live-notice"],
    keybinds: [
      "keybind-dictate",
      "keybind-read-last",
      "keybind-read-aloud",
      "keybind-voices",
      "keybinds-notice",
    ],
  },
  tui: {
    voices: ["voice", "testSpeech"],
    dictation: ["mic", "threshold", "gain", "test", "idle", "unload", "reset"],
    "read-aloud": ["readAloud"],
    live: ["live", "liveDestination", "liveSilence"],
    keybinds: [
      "keybind-dictate",
      "keybind-read-last",
      "keybind-read-aloud",
      "keybind-voices",
      "keybinds-notice",
    ],
  },
} as const satisfies Record<SettingsSurface, Record<SettingsTabId, readonly string[]>>

export function controlsFor(surface: SettingsSurface, tab: SettingsTabId): readonly string[] {
  return SETTINGS_CONTROLS[surface][tab]
}

/** The tab that renders one control, or undefined for a name this build does not know. */
export function controlTab(surface: SettingsSurface, control: string): SettingsTabId | undefined {
  for (const tab of SETTINGS_TAB_IDS) {
    if (controlsFor(surface, tab).includes(control)) return tab
  }
  return undefined
}

/** The tab that renders one control. Throws in development if a row has no home. */
export function tabOf(surface: SettingsSurface, control: string): SettingsTabId {
  const tab = controlTab(surface, control)
  if (!tab) throw new Error(`voice settings control has no tab: ${surface}/${control}`)
  return tab
}

/**
 * Store keys the moved controls write. Moving a control between tabs must not
 * rename any of these; the tests pin them.
 */
export const SETTING_STORE_KEYS = {
  desktop: {
    voice: "prefs.voice",
    readAloud: "prefs.readAloud",
  },
  tui: {
    mic: "mic",
    voice: "voice",
    threshold: "threshold",
    gain: "gain",
    readAloud: "readAloud",
    idleMinutes: "idleMinutes",
    liveSilence: "liveSilence",
  },
} as const
