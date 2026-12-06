/**
 * Pure shortcut rules for the voice settings Keybinds tab.
 *
 * The plugin cannot write OpenCode's shortcut overrides: the host API exposes
 * `keybinds.keybind()` for reading the effective value, but no setter. The
 * surfaces therefore keep their own shared `keybinds.json` (see
 * `src/keybind_store.ts`) and feed the stored chord back into the existing
 * command registrations. A shortcut the user changed in Settings -> Shortcuts
 * or `cli.json` still wins; the dialog must say so and never imply otherwise.
 *
 * This module owns the action map, the chord grammar, the reserved and host
 * default tables, the conflict resolver and the display copy. It has no
 * renderer, filesystem or host imports, so both surfaces and the tests use the
 * exact same rules.
 *
 * Action/command map, read from the current registrations:
 *
 *   dictate     desktop tui-voice.dictate      mod+shift+v
 *               tui     tui.voice.toggle       f9
 *               tui     tui.voice.toggle.alt   ctrl+alt+v
 *   read-last   desktop tui-voice.read-last    mod+alt+shift+u
 *               tui     tui.voice.read-last    (unbound)
 *   read-aloud  desktop tui-voice.read-aloud   mod+shift+m
 *               tui     tui.voice.mute         ctrl+alt+m
 *               tui     tui.voice.mute.alt     f10
 *   voices      desktop tui-voice.voices       (unbound)
 *               tui     (no command)
 *   live        desktop tui-voice.live         ctrl+alt+l
 *               tui     tui.voice.live         ctrl+alt+l
 *
 * One TUI action has two command ids: a palette command and a legacy alternate.
 * A custom stored chord is applied to the first id and the other id is left
 * unbound, so the old chord becomes inert instead of staying active beside the
 * new one. The TUI settings command (`ctrl+alt+s`) is not editable here, but a
 * voice chord that would collide with it is still reported.
 */

import { hostPlatformName } from "./runtime_safe.ts"

export type Platform = "macos" | "windows" | "linux"
export type VoiceSurface = "desktop" | "tui"
export type VoiceActionId = "dictate" | "read-last" | "read-aloud" | "voices" | "live"

export const VOICE_SURFACES: readonly VoiceSurface[] = ["desktop", "tui"]

export const VOICE_ACTION_IDS: readonly VoiceActionId[] = [
  "dictate",
  "read-last",
  "read-aloud",
  "voices",
  "live",
]

export function isVoiceActionId(value: unknown): value is VoiceActionId {
  return typeof value === "string" && (VOICE_ACTION_IDS as readonly string[]).includes(value)
}

export function platformOf(platform?: NodeJS.Platform | Platform | string): Platform {
  const value = platform === undefined ? hostPlatformName() : platform
  if (value === "darwin" || value === "macos") return "macos"
  if (value === "win32" || value === "windows") return "windows"
  return "linux"
}

export type VoiceCommandRegistration = {
  readonly commandId: string
  readonly title: string
  /** The registered default, or null when the command has no bind today. */
  readonly bind: string | null
}

export type VoiceAction = {
  readonly id: VoiceActionId
  readonly label: string
  readonly desktop: readonly VoiceCommandRegistration[]
  readonly tui: readonly VoiceCommandRegistration[]
}

export const VOICE_ACTIONS = [
  {
    id: "dictate",
    label: "Start or stop dictation",
    desktop: [
      {
        commandId: "tui-voice.dictate",
        title: "Voice: start or stop dictation",
        bind: "mod+shift+v",
      },
    ],
    tui: [
      {
        commandId: "tui.voice.toggle",
        title: "Voice: Dictate into message",
        bind: "f9",
      },
      {
        commandId: "tui.voice.toggle.alt",
        title: "Voice: Dictate into message (Ctrl+Alt+V)",
        bind: "ctrl+alt+v",
      },
    ],
  },
  {
    id: "read-last",
    label: "Read the last reply aloud",
    desktop: [
      {
        commandId: "tui-voice.read-last",
        title: "Voice: read the last reply aloud",
        bind: "mod+alt+shift+u",
      },
    ],
    tui: [
      {
        commandId: "tui.voice.read-last",
        title: "Voice: Read last reply aloud",
        bind: null,
      },
    ],
  },
  {
    id: "read-aloud",
    label: "Read replies aloud",
    desktop: [
      {
        commandId: "tui-voice.read-aloud",
        title: "Voice: toggle reading replies aloud",
        bind: "mod+shift+m",
      },
    ],
    tui: [
      {
        commandId: "tui.voice.mute",
        title: "Voice: Toggle reply sound",
        bind: "ctrl+alt+m",
      },
      {
        commandId: "tui.voice.mute.alt",
        title: "Voice: Toggle reply sound (F10)",
        bind: "f10",
      },
    ],
  },
  {
    id: "voices",
    label: "Open the voice library",
    desktop: [
      {
        commandId: "tui-voice.voices",
        title: "Voice: local voices and cloned voices",
        bind: null,
      },
    ],
    tui: [],
  },
  {
    id: "live",
    label: "Start or stop Live conversation",
    desktop: [
      {
        commandId: "tui-voice.live",
        title: "Voice: start or stop Live conversation",
        bind: "ctrl+alt+l",
      },
    ],
    tui: [
      {
        commandId: "tui.voice.live",
        title: "Voice: Live conversation",
        bind: "ctrl+alt+l",
      },
    ],
  },
] as const satisfies readonly VoiceAction[]

/** The Desktop command defaults, plus `none` for the unbound voices command. */
export const DEFAULT_VOICE_BINDS = {
  dictate: "mod+shift+v",
  "read-last": "mod+alt+shift+u",
  "read-aloud": "mod+shift+m",
  voices: "none",
  live: "ctrl+alt+l",
} as const satisfies Record<VoiceActionId, string>

/** The TUI defaults that differ from the Desktop ones. */
export const TUI_VOICE_BINDS = {
  dictate: ["f9", "ctrl+alt+v"],
  "read-last": [],
  "read-aloud": ["ctrl+alt+m", "f10"],
  voices: [],
  live: ["ctrl+alt+l"],
} as const satisfies Record<VoiceActionId, readonly string[]>

/**
 * TUI commands that are not editable in the Keybinds tab but still occupy a
 * chord. A voice bind that matches one of them is reported as a collision.
 */
export type VoiceSupportCommand = {
  readonly commandId: string
  readonly label: string
  readonly surface: VoiceSurface
  readonly bind: string
}

export const VOICE_SUPPORT_COMMANDS: readonly VoiceSupportCommand[] = [
  {
    commandId: "tui.voice.settings",
    label: "Open voice settings",
    surface: "tui",
    bind: "ctrl+alt+s",
  },
]

export function voiceAction(id: string): VoiceAction | undefined {
  return (VOICE_ACTIONS as readonly VoiceAction[]).find(action => action.id === id)
}

/** Every registered default for an action on one surface. */
export function defaultBindsFor(action: VoiceActionId, surface: VoiceSurface): readonly string[] {
  const entry = voiceAction(action)
  if (!entry) return []
  return entry[surface].flatMap(registration => registration.bind ? [registration.bind] : [])
}

export type VoiceBindOverrides = Partial<Record<VoiceActionId, string>>

/**
 * The command values one action should register on a surface. With no stored
 * override every registration keeps its current default. With an override the
 * first (palette) command takes the chord and any legacy alternate is unbound.
 */
export type CommandBindPlan = {
  readonly commandId: string
  readonly title: string
  readonly bind: string | null
  readonly custom: boolean
}

export function bindPlanFor(action: VoiceActionId, surface: VoiceSurface,
  overrides: VoiceBindOverrides = {}, platform: Platform | NodeJS.Platform | string = platformOf()): readonly CommandBindPlan[] {
  const entry = voiceAction(action)
  if (!entry) return []
  const custom = validOverride(overrides[action], platform)
  // `none` is an explicit disable: the palette command becomes unbound rather
  // than registering the literal string "none" as a chord.
  const customBind = custom === undefined || custom === "none" ? null : custom
  return entry[surface].map((registration, index) => ({
    commandId: registration.commandId,
    title: registration.title,
    bind: custom === undefined ? registration.bind : index === 0 ? customBind : null,
    custom: custom !== undefined,
  }))
}

/**
 * Keep only known actions with a legal chord (including an explicit `none`).
 * Unknown keys and invalid values are ignored so a stale cache cannot break
 * the dialog; the file store is stricter and falls back to defaults.
 */
export function normalizeVoiceBindOverrides(input: unknown,
  platform: Platform | NodeJS.Platform | string = platformOf()): VoiceBindOverrides {
  if (!input || typeof input !== "object" || Array.isArray(input)) return {}
  const target = platformOf(platform)
  const source = input as Record<string, unknown>
  const result: VoiceBindOverrides = {}
  for (const action of VOICE_ACTION_IDS) {
    if (!Object.prototype.hasOwnProperty.call(source, action)) continue
    const parsed = parseBind(source[action], target)
    if (parsed.ok) result[action] = parsed.canonical
  }
  return result
}

function validOverride(value: unknown,
  platform: Platform | NodeJS.Platform | string = platformOf()): string | undefined {
  if (value === undefined) return undefined
  const parsed = parseBind(value, platformOf(platform))
  return parsed.ok ? parsed.canonical : undefined
}

export type ChordModifier = "mod" | "ctrl" | "alt" | "shift" | "meta"

export type NormalizedChord = {
  readonly modifiers: readonly ChordModifier[]
  readonly key: string
  readonly canonical: string
}

export type ChordSyntaxError =
  | "invalid-type"
  | "empty"
  | "empty-token"
  | "unknown-token"
  | "duplicate-modifier"
  | "missing-key"
  | "multiple-keys"

export type ChordParseResult =
  | { readonly ok: true; readonly chord: NormalizedChord }
  | {
    readonly ok: false
    readonly error: ChordSyntaxError
    readonly message: string
    readonly token?: string
  }

export type BindErrorCode = ChordSyntaxError | "too-many-alternatives" | "bare-key" | "reserved"

export type BindParseResult =
  | {
    readonly ok: true
    readonly disabled: boolean
    readonly canonical: string
    readonly chords: readonly NormalizedChord[]
  }
  | {
    readonly ok: false
    readonly error: BindErrorCode
    readonly message: string
    readonly chord?: NormalizedChord
    readonly reserved?: ReservedBind
  }

export const MAX_BIND_ALTERNATIVES = 4

const MODIFIER_ORDER: readonly ChordModifier[] = ["mod", "ctrl", "alt", "shift", "meta"]

const MODIFIER_ALIASES: Readonly<Record<string, ChordModifier>> = {
  mod: "mod",
  ctrl: "ctrl",
  control: "ctrl",
  alt: "alt",
  option: "alt",
  opt: "alt",
  shift: "shift",
  meta: "meta",
  cmd: "meta",
  command: "meta",
  super: "meta",
  win: "meta",
}

const NAMED_KEYS: Readonly<Record<string, string>> = {
  esc: "escape",
  escape: "escape",
  enter: "return",
  return: "return",
  tab: "tab",
  space: "space",
  spacebar: "space",
  backspace: "backspace",
  delete: "delete",
  del: "delete",
  up: "up",
  down: "down",
  left: "left",
  right: "right",
  home: "home",
  end: "end",
  pageup: "pageup",
  "page-up": "pageup",
  pgup: "pageup",
  pagedown: "pagedown",
  "page-down": "pagedown",
  pgdn: "pagedown",
  insert: "insert",
  ins: "insert",
  comma: "comma",
  period: "period",
  dot: "period",
  slash: "slash",
  backslash: "backslash",
  semicolon: "semicolon",
  apostrophe: "apostrophe",
  quote: "apostrophe",
  minus: "minus",
  dash: "minus",
  equal: "equal",
  equals: "equal",
  backquote: "backquote",
  grave: "backquote",
  tilde: "backquote",
  "[": "bracketleft",
  bracketleft: "bracketleft",
  "]": "bracketright",
  bracketright: "bracketright",
  "-": "minus",
  "=": "equal",
  ";": "semicolon",
  "'": "apostrophe",
  "/": "slash",
  "\\": "backslash",
  ".": "period",
  "`": "backquote",
}

const DISABLED_BIND_VALUES = new Set(["none", "false", "off", "disabled", "unbound"])

/** `none`, `false`, an empty value or an explicit "not set" spell a disabled bind. */
export function isDisabledBindValue(input: unknown): boolean {
  if (input === null || input === undefined || input === false) return true
  if (typeof input !== "string") return false
  const value = input.trim().toLowerCase()
  return value.length === 0 || DISABLED_BIND_VALUES.has(value)
}

function normalizeKey(token: string): string | undefined {
  if (/^[a-z]$/.test(token)) return token
  if (/^[0-9]$/.test(token)) return token
  if (isFunctionKey(token)) return token
  return NAMED_KEYS[token]
}

function isFunctionKey(key: string): boolean {
  return /^f([1-9]|1[0-9]|2[0-4])$/.test(key)
}

const PRINTABLE_NAMED_KEYS = new Set([
  "space", "comma", "period", "slash", "backslash", "semicolon",
  "apostrophe", "minus", "equal", "backquote", "bracketleft", "bracketright",
])

/** Letters, digits, punctuation and space type text; Shift alone must not take them. */
export function isPrintableKey(key: string): boolean {
  return /^[a-z0-9]$/.test(key) || PRINTABLE_NAMED_KEYS.has(key)
}

/**
 * A chord that would steal ordinary typing: no modifier at all, or Shift as
 * the only modifier over a printable key. F-keys are always bindable.
 */
export function isBareChord(chord: NormalizedChord): boolean {
  if (isFunctionKey(chord.key)) return false
  if (chord.modifiers.length === 0) return true
  return chord.modifiers.every(modifier => modifier === "shift") && isPrintableKey(chord.key)
}

/**
 * `mod` is Cmd on macOS and Ctrl elsewhere, so pairing it with the same
 * physical modifier twice is one chord, not a chord with two modifiers:
 * `mod+ctrl` on Windows/Linux and `mod+meta` on macOS. The stored spelling
 * would otherwise display as "Ctrl+Ctrl+V" and miss collisions.
 */
export function hasDuplicatePhysicalModifier(chord: NormalizedChord,
  platform: Platform = platformOf()): boolean {
  if (platform === "macos") return chord.modifiers.includes("mod") && chord.modifiers.includes("meta")
  return chord.modifiers.includes("mod") && chord.modifiers.includes("ctrl")
}

function sortModifiers(modifiers: readonly ChordModifier[]): readonly ChordModifier[] {
  const present = new Set(modifiers)
  return MODIFIER_ORDER.filter(modifier => present.has(modifier))
}

/**
 * The same chord with `mod` resolved to the platform's primary modifier, so two
 * spellings of one physical chord compare equal: `mod+p` and `ctrl+p` on
 * Windows/Linux, `mod+p` and `meta+p` on macOS. Storage keeps the portable
 * `mod` spelling; this form is for conflict checks only.
 */
export function canonicalChordForPlatform(input: string | NormalizedChord,
  platform: Platform = platformOf()): string | null {
  let chord: NormalizedChord
  if (typeof input === "string") {
    const parsed = parseChord(input)
    if (!parsed.ok) return null
    chord = parsed.chord
  } else {
    chord = input
  }
  const expanded = chord.modifiers.flatMap(modifier =>
    modifier === "mod" ? [platform === "macos" ? "meta" : "ctrl"] : [modifier])
  const modifiers = [...new Set(expanded)].sort()
  return modifiers.length === 0 ? chord.key : [...modifiers, chord.key].join("+")
}

/** Parse one chord. This is syntax only: bare keys and reserved chords parse here. */
export function parseChord(input: unknown): ChordParseResult {
  if (typeof input !== "string") {
    return {ok: false, error: "invalid-type", message: "A shortcut must be a string."}
  }
  const value = input.trim().toLowerCase()
  if (value.length === 0) {
    return {ok: false, error: "empty", message: "A shortcut cannot be empty."}
  }
  const tokens = value.split("+")
  if (tokens.some(token => token.trim().length === 0)) {
    return {ok: false, error: "empty-token", message: `A shortcut has an empty key name: "${input}".`}
  }

  const modifiers: ChordModifier[] = []
  let key: string | undefined
  for (const raw of tokens) {
    const token = raw.trim()
    const modifier = MODIFIER_ALIASES[token]
    if (modifier) {
      if (modifiers.includes(modifier)) {
        return {
          ok: false,
          error: "duplicate-modifier",
          message: `${capitalize(modifier)} is repeated in "${input}".`,
          token,
        }
      }
      modifiers.push(modifier)
      continue
    }
    if (key !== undefined) {
      return {
        ok: false,
        error: "multiple-keys",
        message: `A shortcut can have only one key, but "${input}" has more.`,
        token,
      }
    }
    const normalized = normalizeKey(token)
    if (!normalized) {
      return {
        ok: false,
        error: "unknown-token",
        message: `Unknown key "${token}" in "${input}".`,
        token,
      }
    }
    key = normalized
  }

  if (key === undefined) {
    return {ok: false, error: "missing-key", message: `A shortcut needs a key: "${input}".`}
  }

  const ordered = sortModifiers(modifiers)
  return {
    ok: true,
    chord: {
      modifiers: ordered,
      key,
      canonical: [...ordered, key].join("+"),
    },
  }
}

function capitalize(value: string): string {
  return value.length > 0 ? value[0].toUpperCase() + value.slice(1) : value
}

/**
 * Split comma alternatives and normalize each chord, without rejecting bare or
 * reserved chords. `parseBind` adds the bindability gate; the resolver uses
 * this form so it can still name a reserved use in its collision list.
 */
function parseBindSyntax(input: unknown): BindParseResult {
  if (input === true) {
    return {ok: false, error: "invalid-type", message: "A shortcut must be a string, false or none."}
  }
  if (isDisabledBindValue(input)) {
    return {ok: true, disabled: true, canonical: "none", chords: []}
  }
  if (typeof input !== "string") {
    return {ok: false, error: "invalid-type", message: "A shortcut must be a string, false or none."}
  }

  const pieces = input.split(",").map(piece => piece.trim())
  if (pieces.length > MAX_BIND_ALTERNATIVES) {
    return {
      ok: false,
      error: "too-many-alternatives",
      message: `Use at most ${MAX_BIND_ALTERNATIVES} shortcut alternatives.`,
    }
  }
  if (pieces.some(piece => piece.length === 0)) {
    return {ok: false, error: "empty-token", message: "A shortcut has an empty alternative."}
  }

  const chords: NormalizedChord[] = []
  const seen = new Set<string>()
  for (const piece of pieces) {
    const parsed = parseChord(piece)
    if (!parsed.ok) {
      return {ok: false, error: parsed.error, message: parsed.message}
    }
    if (seen.has(parsed.chord.canonical)) continue
    seen.add(parsed.chord.canonical)
    chords.push(parsed.chord)
  }

  return {
    ok: true,
    disabled: false,
    canonical: chords.map(chord => chord.canonical).join(","),
    chords,
  }
}

export type BindableCheck =
  | { readonly ok: true }
  | {
    readonly ok: false
    readonly error: "bare-key" | "reserved" | "duplicate-modifier"
    readonly chord: NormalizedChord
    readonly reserved?: ReservedBind
    readonly message: string
  }

/**
 * A shortcut is bindable when every chord has a real modifier (Shift alone does
 * not count for printable keys) or is an F-key, no chord repeats the platform's
 * physical modifier, and none is reserved. Reserved is checked first so
 * `escape` names its host use even in `a,escape`; a duplicate physical modifier
 * is reported before the generic bare-key reason.
 */
export function checkBindable(chords: readonly NormalizedChord[], platform = platformOf()): BindableCheck {
  let duplicate: { chord: NormalizedChord; message: string } | null = null
  let bare: { chord: NormalizedChord; message: string } | null = null
  for (const chord of chords) {
    const reserved = reservedBindFor(chord, platform)
    if (reserved) {
      return {
        ok: false,
        error: "reserved",
        chord,
        reserved,
        message: `${formatChordForDisplay(chord, platform)} is reserved by OpenCode: ${reserved.use}.`,
      }
    }
    if (!duplicate && hasDuplicatePhysicalModifier(chord, platform)) {
      duplicate = {
        chord,
        message: "This shortcut uses the platform's main modifier twice; remove the duplicate.",
      }
      continue
    }
    if (isBareChord(chord)) {
      if (!bare) {
        const shiftOnly = chord.modifiers.length > 0
        bare = {
          chord,
          message: shiftOnly
            ? `${formatChordForDisplay(chord, platform)} needs a modifier other than Shift or an F-key; Shift alone would steal typing.`
            : `${formatChordForDisplay(chord, platform)} needs a modifier or an F-key; a bare key would steal typing.`,
        }
      }
    }
  }
  if (duplicate) {
    return {ok: false, error: "duplicate-modifier", chord: duplicate.chord, message: duplicate.message}
  }
  if (bare) {
    return {ok: false, error: "bare-key", chord: bare.chord, message: bare.message}
  }
  return {ok: true}
}

/** Parse, normalize and validate a stored or captured bind. */
export function parseBind(input: unknown, platform: Platform = platformOf()): BindParseResult {
  const syntax = parseBindSyntax(input)
  if (!syntax.ok) return syntax
  const check = checkBindable(syntax.chords, platform)
  if (check.ok) return syntax
  return check.reserved
    ? {
      ok: false,
      error: check.error,
      message: check.message,
      chord: check.chord,
      reserved: check.reserved,
    }
    : {
      ok: false,
      error: check.error,
      message: check.message,
      chord: check.chord,
    }
}

export type ReservedBind = {
  readonly bind: string
  readonly action: string
  readonly use: string
}

/** Host uses that a voice shortcut must never take over. */
export const RESERVED_BINDS: readonly ReservedBind[] = [
  {bind: "escape", action: "session.interrupt", use: "Interrupt the current session"},
  {bind: "return", action: "input.submit", use: "Submit the prompt or choose a dialog item"},
  {bind: "ctrl+c", action: "app.exit", use: "Exit the app or clear the prompt"},
  {bind: "ctrl+d", action: "app.exit", use: "Exit the app or delete forward"},
  {bind: "tab", action: "focus.next", use: "Move focus or complete autocomplete"},
  {bind: "shift+tab", action: "agent.cycle", use: "Switch agent or move focus backward"},
  {bind: "ctrl+tab", action: "session.tab.next", use: "Switch to the next session tab"},
  {bind: "ctrl+shift+tab", action: "session.tab.previous", use: "Switch to the previous session tab"},
  {bind: "alt+up", action: "session.tab.previous", use: "Switch session tabs or move between files"},
  {bind: "alt+down", action: "session.tab.next", use: "Switch session tabs or move between files"},
  {bind: "alt+left", action: "input.word.backward", use: "Move by word or between which-key groups"},
  {bind: "alt+right", action: "input.word.forward", use: "Move by word or between which-key groups"},
]

function buildReservedLookup(platform: Platform): Map<string, ReservedBind> {
  const lookup = new Map<string, ReservedBind>()
  for (const entry of RESERVED_BINDS) {
    const parsed = parseChord(entry.bind)
    if (!parsed.ok) continue
    const key = canonicalChordForPlatform(parsed.chord, platform)
    if (key) lookup.set(key, entry)
  }
  return lookup
}

const RESERVED_LOOKUPS: Record<Platform, Map<string, ReservedBind>> = {
  macos: buildReservedLookup("macos"),
  windows: buildReservedLookup("windows"),
  linux: buildReservedLookup("linux"),
}

export function reservedBindFor(input: string | NormalizedChord,
  platform: Platform = platformOf()): ReservedBind | undefined {
  let chord: NormalizedChord
  if (typeof input === "string") {
    const parsed = parseChord(input)
    if (!parsed.ok) return undefined
    chord = parsed.chord
  } else {
    chord = input
  }
  const key = canonicalChordForPlatform(chord, platform)
  return key ? RESERVED_LOOKUPS[platform].get(key) : undefined
}

export type OpenCodeDefaultBind = {
  readonly id: string
  readonly label: string
  readonly binds: readonly string[]
}

export const OPENCODE_DEFAULT_BINDS_SOURCE_URL = "https://opencode.ai/docs/keybinds/"
export const OPENCODE_DEFAULT_BINDS_READ_AT = "2026-11-22"

/**
 * A snapshot of common defaults from the V2 keybind reference at
 * https://opencode.ai/docs/keybinds/ (read 2026-11-22). The plugin API does not
 * enumerate live host binds, so this table is advisory: it catches the common
 * collisions and can lag a host release. A shortcut the user changed in
 * Settings -> Shortcuts or cli.json is not visible here either. It is not a
 * complete list of every host bind.
 */
export const OPENCODE_DEFAULT_BINDS: readonly OpenCodeDefaultBind[] = [
  {id: "app.exit", label: "Exit the application", binds: ["ctrl+c", "ctrl+d"]},
  {id: "command.palette.show", label: "Open the command palette", binds: ["ctrl+p"]},
  {id: "open.menu", label: "Open recent sessions and projects", binds: ["ctrl+o"]},
  {id: "session.rename", label: "Rename the session", binds: ["ctrl+r"]},
  {id: "session.interrupt", label: "Interrupt the current session", binds: ["escape"]},
  {id: "session.tab.next", label: "Switch to the next session tab", binds: ["ctrl+tab", "alt+down"]},
  {id: "session.tab.previous", label: "Switch to the previous session tab", binds: ["ctrl+shift+tab", "alt+up"]},
  {id: "session.tab.reopen", label: "Reopen the last closed session tab", binds: ["ctrl+shift+t"]},
  {id: "agent.cycle", label: "Switch to the next agent", binds: ["shift+tab"]},
  {id: "input.submit", label: "Submit the prompt", binds: ["return"]},
  {id: "input.newline", label: "Insert a newline in the prompt", binds: ["shift+return", "ctrl+return", "alt+return", "ctrl+j"]},
  {id: "input.select.all", label: "Select all in the prompt", binds: ["meta+a"]},
  {id: "input.undo", label: "Undo in the prompt", binds: ["ctrl+minus", "meta+z"]},
  {id: "input.redo", label: "Redo in the prompt", binds: ["ctrl+period", "shift+meta+z"]},
  {id: "input.delete.line", label: "Delete the current input line", binds: ["ctrl+shift+d"]},
  {id: "input.word.forward", label: "Move forward by word", binds: ["alt+f", "alt+right", "ctrl+right"]},
  {id: "input.word.backward", label: "Move backward by word", binds: ["alt+b", "alt+left", "ctrl+left"]},
  {id: "model.cycle_recent", label: "Switch to the next recent model", binds: ["f2"]},
  {id: "model.cycle_recent_reverse", label: "Switch to the previous recent model", binds: ["shift+f2"]},
  {id: "variant.cycle", label: "Cycle model variants", binds: ["ctrl+t"]},
  {id: "session.page.up", label: "Scroll messages up a page", binds: ["pageup", "ctrl+alt+b"]},
  {id: "session.page.down", label: "Scroll messages down a page", binds: ["pagedown", "ctrl+alt+f"]},
  {id: "session.line.up", label: "Scroll messages up a line", binds: ["ctrl+alt+y"]},
  {id: "session.line.down", label: "Scroll messages down a line", binds: ["ctrl+alt+e"]},
  {id: "session.half.page.up", label: "Scroll messages up half a page", binds: ["ctrl+alt+u"]},
  {id: "session.half.page.down", label: "Scroll messages down half a page", binds: ["ctrl+alt+d"]},
  {id: "session.first", label: "Go to the first message", binds: ["ctrl+g", "home", "alt+home"]},
  {id: "session.last", label: "Go to the last message", binds: ["ctrl+alt+g", "end"]},
  {id: "which-key.toggle", label: "Toggle the which-key panel", binds: ["ctrl+alt+k"]},
  {id: "which-key.layout.toggle", label: "Switch the which-key layout", binds: ["ctrl+alt+shift+k"]},
  {id: "which-key.group.previous", label: "Go to the previous which-key group", binds: ["ctrl+alt+left", "ctrl+alt+bracketleft"]},
  {id: "which-key.group.next", label: "Go to the next which-key group", binds: ["ctrl+alt+right", "ctrl+alt+bracketright"]},
  {id: "which-key.scroll.up", label: "Scroll which-key up", binds: ["ctrl+alt+up", "ctrl+alt+p"]},
  {id: "which-key.scroll.down", label: "Scroll which-key down", binds: ["ctrl+alt+down", "ctrl+alt+n"]},
  {id: "terminal.suspend", label: "Suspend the terminal", binds: ["ctrl+z"]},
]

function buildHostDefaultLookup(platform: Platform): Map<string, OpenCodeDefaultBind[]> {
  const lookup = new Map<string, OpenCodeDefaultBind[]>()
  for (const entry of OPENCODE_DEFAULT_BINDS) {
    for (const bind of entry.binds) {
      // Look up the normalized, platform-expanded chord so `mod+p` and
      // `ctrl+p` are one physical chord on Windows/Linux, and `mod+p` and
      // `meta+p` are one on macOS.
      const parsed = parseChord(bind)
      const key = parsed.ok ? canonicalChordForPlatform(parsed.chord, platform) : bind
      if (!key) continue
      const existing = lookup.get(key)
      if (existing) existing.push(entry)
      else lookup.set(key, [entry])
    }
  }
  return lookup
}

const HOST_DEFAULT_LOOKUPS: Record<Platform, Map<string, OpenCodeDefaultBind[]>> = {
  macos: buildHostDefaultLookup("macos"),
  windows: buildHostDefaultLookup("windows"),
  linux: buildHostDefaultLookup("linux"),
}

export type KeybindCollision =
  | {
    readonly kind: "voice"
    readonly chord: string
    readonly action: string
    readonly label: string
    readonly commandId: string
    readonly surface: VoiceSurface
    readonly message: string
  }
  | {
    readonly kind: "host"
    readonly chord: string
    readonly action: string
    readonly label: string
    readonly message: string
  }
  | {
    readonly kind: "reserved"
    readonly chord: string
    readonly action: string
    readonly use: string
    readonly message: string
  }

export type KeybindCheck = {
  /** Safe to save without asking again. */
  readonly ok: boolean
  /** Invalid or reserved: no confirmation can save it. */
  readonly blocked: boolean
  /** A duplicate voice or host default the user may explicitly accept. */
  readonly requiresConfirmation: boolean
  readonly collisions: readonly KeybindCollision[]
  /** The canonical value, or null when the input could not be parsed. */
  readonly bind: string | null
  /** Dialog-ready explanation; empty only when `ok` is true. */
  readonly message: string
}

type EffectiveVoiceCommand = {
  readonly action: VoiceActionId | string
  readonly label: string
  readonly commandId: string
  readonly surface: VoiceSurface
  readonly chords: readonly string[]
}

function effectiveVoiceCommands(overrides: VoiceBindOverrides,
  platform: Platform): readonly EffectiveVoiceCommand[] {
  const commands: EffectiveVoiceCommand[] = []
  const push = (action: VoiceActionId | string, label: string, commandId: string,
    surface: VoiceSurface, bind: string | null) => {
    if (!bind || isDisabledBindValue(bind)) return
    const syntax = parseBindSyntax(bind)
    if (!syntax.ok || syntax.disabled) return
    commands.push({
      action,
      label,
      commandId,
      surface,
      chords: syntax.chords.map(chord => canonicalChordForPlatform(chord, platform) ?? chord.canonical),
    })
  }

  for (const action of VOICE_ACTIONS) {
    for (const surface of VOICE_SURFACES) {
      for (const plan of bindPlanFor(action.id, surface, overrides, platform)) {
        push(action.id, action.label, plan.commandId, surface, plan.bind)
      }
    }
  }
  for (const support of VOICE_SUPPORT_COMMANDS) {
    push(support.commandId, support.label, support.commandId, support.surface, support.bind)
  }
  return commands
}

function hostDefaultsForChord(chord: string, platform: Platform): readonly OpenCodeDefaultBind[] {
  const key = canonicalChordForPlatform(chord, platform)
  return key ? HOST_DEFAULT_LOOKUPS[platform].get(key) ?? [] : []
}

function chordDisplay(chord: NormalizedChord, platform: Platform): string {
  return formatChordForDisplay(chord, platform)
}

/**
 * Resolve a candidate chord against the plugin's own actions, the snapshot of
 * host defaults and the reserved set.
 *
 * - `ok`: save without asking.
 * - `requiresConfirmation`: a voice duplicate or host default; save only after
 *   the dialog names the collision and the user chooses "Use anyway".
 * - `blocked`: syntax, bare key or reserved; there is no override.
 */
export function resolveVoiceBind(input: {
  readonly action: VoiceActionId | string
  readonly value: unknown
  readonly current?: VoiceBindOverrides | null
  readonly platform?: Platform | NodeJS.Platform | string
}): KeybindCheck {
  const platform = platformOf(input.platform)
  if (!isVoiceActionId(input.action)) {
    return {
      ok: false,
      blocked: true,
      requiresConfirmation: false,
      collisions: [],
      bind: null,
      message: `Unknown voice action "${String(input.action)}".`,
    }
  }

  // Parse syntax only: reserved and bare chords must still become typed
  // collisions instead of a generic parse failure.
  const parsed = parseBindSyntax(input.value)
  if (!parsed.ok) {
    return {
      ok: false,
      blocked: true,
      requiresConfirmation: false,
      collisions: [],
      bind: null,
      message: parsed.message,
    }
  }

  if (parsed.disabled) {
    return {
      ok: true,
      blocked: false,
      requiresConfirmation: false,
      collisions: [],
      bind: parsed.canonical,
      message: "",
    }
  }

  const current = normalizeVoiceBindOverrides(input.current, platform)
  const commands = effectiveVoiceCommands(current, platform)
  const collisions: KeybindCollision[] = []
  const seenVoice = new Set<string>()
  const seenHost = new Set<string>()
  let bare: NormalizedChord | null = null
  let duplicate: NormalizedChord | null = null

  for (const chord of parsed.chords) {
    const reserved = reservedBindFor(chord, platform)
    if (reserved) {
      collisions.push({
        kind: "reserved",
        chord: chord.canonical,
        action: reserved.action,
        use: reserved.use,
        message: `${chordDisplay(chord, platform)} is reserved by OpenCode: ${reserved.use}.`,
      })
      continue
    }

    if (hasDuplicatePhysicalModifier(chord, platform)) {
      if (!duplicate) duplicate = chord
      continue
    }

    if (isBareChord(chord)) {
      if (!bare) bare = chord
      continue
    }

    for (const command of commands) {
      if (command.action === input.action) continue
      const canonical = canonicalChordForPlatform(chord, platform) ?? chord.canonical
      if (!command.chords.includes(canonical)) continue
      const key = `${command.commandId}\u0000${chord.canonical}`
      if (seenVoice.has(key)) continue
      seenVoice.add(key)
      collisions.push({
        kind: "voice",
        chord: chord.canonical,
        action: String(command.action),
        label: command.label,
        commandId: command.commandId,
        surface: command.surface,
        message: `${chordDisplay(chord, platform)} is already used by ${command.label} (${command.commandId}, ${command.surface}).`,
      })
    }

    for (const host of hostDefaultsForChord(chord.canonical, platform)) {
      const key = `${host.id}\u0000${chord.canonical}`
      if (seenHost.has(key)) continue
      seenHost.add(key)
      collisions.push({
        kind: "host",
        chord: chord.canonical,
        action: host.id,
        label: host.label,
        message: `${chordDisplay(chord, platform)} is an OpenCode default for ${host.label} (${host.id}).`,
      })
    }
  }

  if (collisions.some(collision => collision.kind === "reserved")) {
    return {
      ok: false,
      blocked: true,
      requiresConfirmation: false,
      collisions,
      bind: parsed.canonical,
      message: collisions
        .filter((collision): collision is Extract<KeybindCollision, {kind: "reserved"}> =>
          collision.kind === "reserved")
        .map(collision => collision.message)
        .join(" "),
    }
  }

  if (duplicate) {
    return {
      ok: false,
      blocked: true,
      requiresConfirmation: false,
      collisions,
      bind: parsed.canonical,
      message: "This shortcut uses the platform's main modifier twice; remove the duplicate.",
    }
  }

  if (bare) {
    return {
      ok: false,
      blocked: true,
      requiresConfirmation: false,
      collisions,
      bind: parsed.canonical,
      message: bare.modifiers.length > 0
        ? `${chordDisplay(bare, platform)} needs a modifier other than Shift or an F-key; Shift alone would steal typing.`
        : `${chordDisplay(bare, platform)} needs a modifier or an F-key; a bare key would steal typing.`,
    }
  }

  if (collisions.length > 0) {
    return {
      ok: false,
      blocked: false,
      requiresConfirmation: true,
      collisions,
      bind: parsed.canonical,
      message: `${collisions.map(collision => collision.message).join(" ")} Choose a different shortcut, or confirm to use it anyway.`,
    }
  }

  return {
    ok: true,
    blocked: false,
    requiresConfirmation: false,
    collisions: [],
    bind: parsed.canonical,
    message: "",
  }
}

export const KEYBIND_DIALOG_VOICE_LABEL = "Voice setting"
export const KEYBIND_DIALOG_EFFECTIVE_LABEL = "OpenCode shortcut (effective)"
export const KEYBIND_HOST_SETTINGS_NOTICE =
  "If you changed this command in OpenCode's Settings → Shortcuts or cli.json, that choice wins; this tab does not override it."

const KEY_DISPLAY: Readonly<Record<string, string>> = {
  escape: "Escape",
  return: "Enter",
  tab: "Tab",
  space: "Space",
  backspace: "Backspace",
  delete: "Delete",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  home: "Home",
  end: "End",
  pageup: "Page Up",
  pagedown: "Page Down",
  insert: "Insert",
  comma: "Comma",
  period: "Period",
  slash: "Slash",
  backslash: "Backslash",
  semicolon: "Semicolon",
  apostrophe: "Apostrophe",
  minus: "Minus",
  equal: "Equal",
  backquote: "Backquote",
  bracketleft: "[",
  bracketright: "]",
}

function modifierDisplay(modifier: ChordModifier, platform: Platform): string {
  switch (modifier) {
    case "mod":
      return platform === "macos" ? "Cmd" : "Ctrl"
    case "ctrl":
      return "Ctrl"
    case "alt":
      return platform === "macos" ? "Option" : "Alt"
    case "shift":
      return "Shift"
    case "meta":
      return platform === "macos" ? "Cmd" : "Super"
  }
}

function keyDisplay(key: string): string {
  if (isFunctionKey(key)) return key.toUpperCase()
  if (/^[a-z]$/.test(key)) return key.toUpperCase()
  if (/^[0-9]$/.test(key)) return key
  return KEY_DISPLAY[key] ?? key
}

/**
 * Human-readable chord. `mod` follows the platform: Cmd on macOS, Ctrl
 * elsewhere. Storage always keeps the portable `mod` spelling.
 */
export function formatChordForDisplay(input: string | NormalizedChord, platform = platformOf()): string {
  let chord: NormalizedChord
  if (typeof input === "string") {
    const parsed = parseChord(input)
    if (!parsed.ok) return input.trim()
    chord = parsed.chord
  } else {
    chord = input
  }
  const labels = chord.modifiers.map(modifier => modifierDisplay(modifier, platform))
  return [...new Set(labels), keyDisplay(chord.key)].join("+")
}

/** Human-readable bind for a row, with alternatives joined by "or". */
export function formatBindForDisplay(input: unknown, platform = platformOf()): string {
  if (isDisabledBindValue(input)) return "Not set"
  if (typeof input !== "string") return "Not set"
  const parsed = parseBindSyntax(input)
  if (!parsed.ok || parsed.disabled) return input.trim()
  return parsed.chords.map(chord => formatChordForDisplay(chord, platform)).join(" or ")
}

/** The same chords with `mod` expanded for the current platform, for comparison. */
function platformCanonical(input: string | null | undefined, platform: Platform): string {
  if (input === null || input === undefined) return ""
  const parsed = parseBindSyntax(input)
  if (!parsed.ok) return ""
  if (parsed.disabled) return "none"
  return parsed.chords
    .map(chord => canonicalChordForPlatform(chord, platform) ?? chord.canonical)
    .join(",")
}

/** Every alternative as one platform-canonical chord, sorted for set equality. */
function canonicalSet(input: string | null | undefined, platform: Platform): readonly string[] {
  if (input === null || input === undefined || input.trim().length === 0) return []
  const parsed = parseBindSyntax(input)
  if (!parsed.ok || parsed.disabled) return []
  return parsed.chords
    .map(chord => canonicalChordForPlatform(chord, platform) ?? chord.canonical)
    .sort()
}

function sameChordSet(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

export type KeybindRowDisplay = {
  readonly action: VoiceActionId
  readonly label: string
  readonly voice: string
  readonly custom: boolean
  readonly effective: string | null
  readonly differs: boolean
  readonly hint: string
}

/**
 * One Keybinds row for either surface. `effective` is whatever
 * `ctx.keybinds.keybind()` reported (display parts). `effectiveAlternatives`
 * is for `keymap.shortcuts()`: every returned shortcut is one alternative, not
 * a key part, so `["F9", "Ctrl+Alt+V"]` becomes "F9 or Ctrl+Alt+V" instead of
 * the invalid "F9+Ctrl+Alt+V". The host value is always shown separately and
 * never replaces the plugin value.
 */
export function formatKeybindDisplay(input: {
  readonly action: VoiceActionId
  readonly overrides?: VoiceBindOverrides | null
  readonly surface?: VoiceSurface
  readonly effective?: string | readonly string[] | null
  readonly effectiveAlternatives?: readonly string[] | null
  readonly platform?: Platform | NodeJS.Platform | string
}): KeybindRowDisplay {
  const platform = platformOf(input.platform)
  const entry = voiceAction(input.action)
  const label = entry?.label ?? input.action
  const surface = input.surface ?? "desktop"
  const overrides = normalizeVoiceBindOverrides(input.overrides, platform)
  const customValue = overrides[input.action]
  const defaults = defaultBindsFor(input.action, surface)
  const custom = customValue !== undefined
  const voice = custom
    ? formatBindForDisplay(customValue, platform)
    : defaults.length > 0
      ? `Default ${defaults.map(bind => formatChordForDisplay(bind, platform)).join(" or ")}`
      : "Not set"

  const hasAlternatives = input.effectiveAlternatives !== undefined && input.effectiveAlternatives !== null
  const alternatives = input.effectiveAlternatives
    ?.map(value => value.trim())
    .filter(value => value.length > 0) ?? []
  const effective = input.effective === null || input.effective === undefined
    ? null
    : typeof input.effective === "string"
      ? input.effective
      : input.effective.join("+")
  const effectiveText = hasAlternatives
    ? alternatives.length > 0
      ? alternatives.map(value => formatBindForDisplay(value, platform)).join(" or ")
      : "Not set"
    : effective === null
      ? null
      : effective.trim().length === 0
        ? "Not set"
        : formatBindForDisplay(effective, platform)

  const voiceSet = custom
    ? canonicalSet(customValue, platform)
    : defaults.flatMap(bind => canonicalSet(bind, platform)).sort()
  const effectiveSet = hasAlternatives
    ? alternatives.flatMap(value => canonicalSet(value, platform)).sort()
    : canonicalSet(effectiveText, platform)
  const voiceOff = custom ? platformCanonical(customValue, platform) === "none" : defaults.length === 0
  const differs = effectiveSet.length > 0 && (voiceOff || !sameChordSet(voiceSet, effectiveSet))

  const hint = effectiveText === null
    ? KEYBIND_HOST_SETTINGS_NOTICE
    : effectiveText === "Not set"
      ? "OpenCode reports no shortcut for this command."
      : differs
        ? voiceOff
          ? `This tab has the shortcut off, but OpenCode is using ${effectiveText}. ${KEYBIND_HOST_SETTINGS_NOTICE}`
          : `OpenCode is using ${effectiveText}. ${KEYBIND_HOST_SETTINGS_NOTICE}`
        : "OpenCode is using this shortcut."

  return {
    action: input.action,
    label,
    voice,
    custom,
    effective: effectiveText,
    differs,
    hint,
  }
}
