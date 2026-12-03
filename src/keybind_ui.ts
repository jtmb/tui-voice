/**
 * Mapping and capture rules shared by the Desktop and TUI Keybinds tab.
 *
 * The W5a core (`src/keybinds.ts`) owns the chord grammar, the host-default
 * snapshot and the conflict resolver. This module turns that core into the two
 * things the dialogs need without importing a renderer:
 *
 * - one row per voice action, with the plugin-owned "Voice setting" and the
 *   host's separately read "OpenCode shortcut (effective)" value;
 * - the exact command values each surface should register, so a stored chord
 *   drives the Desktop `Command` getter and the TUI keymap layer;
 * - a platform-aware keyboard-event reader for the Desktop capture control.
 *
 * The TUI has no DOM: it reads `keymap.shortcuts(id)` and accepts a typed chord
 * in its own dialog, so nothing here requires a browser.
 */
import {
  VOICE_ACTIONS,
  bindPlanFor,
  checkBindable,
  formatChordForDisplay,
  formatKeybindDisplay,
  parseChord,
  platformOf,
  type Platform,
  type VoiceActionId,
  type VoiceBindOverrides,
} from "./keybinds.ts"

/**
 * The W5 spike's limitation, shown beside the tab on both surfaces. A save is
 * live on the surface that made it; the other surface reads the shared file on
 * its next start. A Settings > Shortcuts / cli.json override still wins.
 */
export const KEYBIND_RESTART_LIMITATION =
  "Applies immediately on the surface where you saved it; the other surface picks it up on next start. " +
  "A shortcut you already changed in Settings → Shortcuts / cli.json keeps winning over this tab."

/** The Desktop `Command.bind` value for one action, or null when unbound. */
export function desktopCommandBind(overrides: VoiceBindOverrides | null | undefined,
  action: VoiceActionId, platform: Platform | NodeJS.Platform | string = platformOf()): string | null {
  return bindPlanFor(action, "desktop", overrides ?? {}, platform)[0]?.bind ?? null
}

/**
 * The TUI command values for one action: [primary, legacy alternate]. A custom
 * chord fills the primary command and leaves the legacy alternate unbound, so
 * the old chord is inert instead of staying active beside the new one.
 */
export function tuiCommandBindPair(overrides: VoiceBindOverrides | null | undefined,
  action: VoiceActionId,
  platform: Platform | NodeJS.Platform | string = platformOf()): readonly (string | null)[] {
  return bindPlanFor(action, "tui", overrides ?? {}, platform).map(plan => plan.bind)
}

export type KeybindUiRow = {
  readonly action: VoiceActionId
  readonly label: string
  /** Plugin-owned value: "Default F9 or Ctrl+Alt+V", a custom chord, or Not set. */
  readonly voice: string
  readonly custom: boolean
  /** Host-reported effective value, already formatted for display. */
  readonly effective: string | null
  readonly differs: boolean
  readonly hint: string
  /** False when this surface has no command for the action (voices in the TUI). */
  readonly available: boolean
  readonly desktopCommandIds: readonly string[]
  readonly tuiCommandIds: readonly string[]
}

function baseRow(action: VoiceActionId, input: {
  readonly voice: string
  readonly custom: boolean
  readonly effective: string | null
  readonly differs: boolean
  readonly hint: string
  readonly available: boolean
}): KeybindUiRow {
  const entry = VOICE_ACTIONS.find(item => item.id === action)
  return {
    action,
    label: entry?.label ?? action,
    voice: input.voice,
    custom: input.custom,
    effective: input.effective,
    differs: input.differs,
    hint: input.hint,
    available: input.available,
    desktopCommandIds: entry?.desktop.map(registration => registration.commandId) ?? [],
    tuiCommandIds: entry?.tui.map(registration => registration.commandId) ?? [],
  }
}

/**
 * Desktop rows. `effective` is the host callback, normally
 * `commandId => ctx.keybinds.keybind(commandId)`; its display parts are passed
 * through untouched and never replace the plugin value.
 */
export function keybindRowsDesktop(input: {
  readonly overrides?: VoiceBindOverrides | null
  readonly effective: (commandId: string) => readonly string[] | string | null | undefined
  readonly platform?: Platform | NodeJS.Platform | string
}): readonly KeybindUiRow[] {
  const platform = platformOf(input.platform)
  return VOICE_ACTIONS.map(action => {
    const registration = action.desktop[0]
    const effective = registration ? input.effective(registration.commandId) : null
    const display = formatKeybindDisplay({
      action: action.id,
      overrides: input.overrides,
      surface: "desktop",
      effective: effective ?? null,
      platform,
    })
    return baseRow(action.id, {
      voice: display.voice,
      custom: display.custom,
      effective: display.effective,
      differs: display.differs,
      hint: display.hint,
      available: true,
    })
  })
}

/**
 * TUI rows. `shortcuts` is normally `id => keymap.shortcuts(id)`; every
 * registered command for the action is combined, so the legacy `.alt` command
 * contributes F10/Ctrl+Alt+V until a custom chord unbinds it.
 */
export function keybindRowsTui(input: {
  readonly overrides?: VoiceBindOverrides | null
  readonly shortcuts: (commandId: string) => readonly string[] | null | undefined
  readonly platform?: Platform | NodeJS.Platform | string
}): readonly KeybindUiRow[] {
  const platform = platformOf(input.platform)
  return VOICE_ACTIONS.map(action => {
    if (!action.tui.length) {
      const display = formatKeybindDisplay({
        action: action.id,
        overrides: input.overrides,
        surface: "tui",
        effective: null,
        platform,
      })
      return baseRow(action.id, {
        voice: display.voice,
        custom: display.custom,
        effective: null,
        differs: false,
        hint: "The voice library opens from the Desktop pill; this TUI has no command for it, so its shortcut is shown for reference only.",
        available: false,
      })
    }
    const parts = action.tui.flatMap(registration => [...(input.shortcuts(registration.commandId) ?? [])])
    const display = formatKeybindDisplay({
      action: action.id,
      overrides: input.overrides,
      surface: "tui",
      effective: null,
      effectiveAlternatives: parts,
      platform,
    })
    return baseRow(action.id, {
      voice: display.voice,
      custom: display.custom,
      effective: display.effective,
      differs: display.differs,
      hint: display.hint,
      available: true,
    })
  })
}

/** A short status line for a keybinds.json that could not be used as-is. */
export function keybindStoreNotice(status: string): string {
  if (status === "malformed" || status === "io" || status === "unavailable") {
    return "The saved voice shortcuts could not be read; the defaults are shown."
  }
  if (status === "incompatible") {
    return "The saved voice shortcuts use an unsupported format; the defaults are shown. The file was not changed."
  }
  return ""
}

export type KeyboardChordInput = {
  readonly key: string
  readonly ctrlKey?: boolean
  readonly metaKey?: boolean
  readonly altKey?: boolean
  readonly shiftKey?: boolean
}

export type ChordCaptureResult =
  | { readonly kind: "modifier" }
  | { readonly kind: "invalid"; readonly message: string }
  | { readonly kind: "chord"; readonly value: string; readonly display: string }

const MODIFIER_KEYS = new Set([
  "control", "alt", "shift", "meta", "altgraph", "capslock", "numlock", "scrolllock", "fn",
])

const NAMED_KEYS: Readonly<Record<string, string>> = {
  escape: "escape",
  enter: "return",
  tab: "tab",
  " ": "space",
  spacebar: "space",
  backspace: "backspace",
  delete: "delete",
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  home: "home",
  end: "end",
  pageup: "pageup",
  pagedown: "pagedown",
  insert: "insert",
}

const PUNCTUATION_KEYS: Readonly<Record<string, string>> = {
  ",": "comma",
  "-": "minus",
  "=": "equal",
  "[": "bracketleft",
  "]": "bracketright",
  ";": "semicolon",
  "'": "apostrophe",
  "/": "slash",
  "\\": "backslash",
  ".": "period",
  "`": "backquote",
}

/** Shift changes `event.key` for punctuation; map it back to the physical key. */
const SHIFTED_KEYS: Readonly<Record<string, string>> = {
  "!": "1",
  "@": "2",
  "#": "3",
  "$": "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0",
  _: "minus",
  "+": "equal",
  "{": "bracketleft",
  "}": "bracketright",
  ":": "semicolon",
  "\"": "apostrophe",
  "?": "slash",
  "|": "backslash",
  ">": "period",
  "<": "comma",
  "~": "backquote",
}

function keyToken(key: string): string | null {
  const lower = key.toLowerCase()
  if (/^[a-z]$/.test(lower)) return lower
  if (/^[0-9]$/.test(key)) return key
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(lower)) return lower
  const named = NAMED_KEYS[lower]
  if (named) return named
  const punctuation = PUNCTUATION_KEYS[key] ?? PUNCTUATION_KEYS[lower]
  if (punctuation) return punctuation
  return SHIFTED_KEYS[key] ?? null
}

/**
 * Read a captured chord. The platform's primary modifier is stored as the
 * portable `mod` (Cmd on macOS, Ctrl elsewhere); every other modifier keeps its
 * explicit spelling. A bare letter, digit or named key is rejected because it
 * would steal typing; an F-key is allowed on its own.
 */
export function chordFromKeyboardEvent(event: KeyboardChordInput,
  platform: Platform | NodeJS.Platform | string = platformOf()): ChordCaptureResult {
  const target = platformOf(platform)
  const raw = typeof event.key === "string" ? event.key : ""
  if (MODIFIER_KEYS.has(raw.toLowerCase())) return {kind: "modifier"}
  const key = keyToken(raw)
  if (!key) {
    return {kind: "invalid", message: `"${raw || "?"}" is not a key this tab can use.`}
  }

  const modifiers: string[] = []
  if (target === "macos") {
    if (event.metaKey) modifiers.push("mod")
    if (event.ctrlKey) modifiers.push("ctrl")
  } else {
    if (event.ctrlKey) modifiers.push("mod")
    if (event.metaKey) modifiers.push("meta")
  }
  if (event.altKey) modifiers.push("alt")
  if (event.shiftKey) modifiers.push("shift")

  const parsed = parseChord([...modifiers, key].join("+"))
  if (!parsed.ok) return {kind: "invalid", message: parsed.message}
  const bindable = checkBindable([parsed.chord], target)
  // Reserved chords still reach the resolver so its warning can name the host
  // use; a bare or duplicate-modifier chord is rejected here.
  if (!bindable.ok && bindable.error !== "reserved") {
    return {kind: "invalid", message: bindable.message}
  }
  return {
    kind: "chord",
    value: parsed.chord.canonical,
    display: formatChordForDisplay(parsed.chord, target),
  }
}

export type EditableTargetLike = {
  readonly tagName?: string
  readonly isContentEditable?: boolean
  getAttribute?(name: string): string | null
} | null | undefined

/** True for a text field or editable region that must keep its own keys. */
export function isEditableCaptureTarget(target: EditableTargetLike): boolean {
  if (!target) return false
  const tag = String(target.tagName ?? "").toUpperCase()
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true
  if (target.isContentEditable) return true
  try {
    if (target.getAttribute?.("contenteditable") === "true") return true
    if (target.getAttribute?.("role") === "textbox") return true
  } catch {
    // A host element without attributes is not editable as far as we can tell.
  }
  return false
}

/** Why capture cannot start, or null when the focus is safe to capture in. */
export function captureBlockedReason(target: EditableTargetLike): string | null {
  return isEditableCaptureTarget(target)
    ? "A text field has focus. Click outside it before capturing a shortcut."
    : null
}

/** The one tab that owns the capture listener. */
export const KEYBIND_CAPTURE_TAB = "keybinds" as const

/** Shown when leaving the Keybinds tab cancels an armed capture. */
export const KEYBIND_CAPTURE_TAB_CHANGED_MESSAGE =
  "Capture stopped because you left the Keybinds tab. The shortcut is unchanged."

/**
 * Capture is scoped to the Keybinds tab. A tab change away from it must clear
 * the armed action, which also detaches the window listener, so keys on the new
 * tab reach the dialog untouched. Pure, so the transition is testable without a
 * live dialog.
 */
export function captureStopsOnTabChange(tab: string, armed: VoiceActionId | null | undefined): boolean {
  return tab !== KEYBIND_CAPTURE_TAB && Boolean(armed)
}
