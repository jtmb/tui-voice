---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"keybind-shared-contract","title":"Shared voice keybind contract","tags":["voice","keybind","keybinds.json","shortcuts","contract"],"kind":"decision","updated":"2026-11-22","verified":"2026-11-22","sources":["src/keybinds.ts","src/keybind_ui.ts","src/keybind_store.ts","AGENTS.md","rules.md"],"origin":"user-instruction","review":{"basis":"user-instruction","reference":"Owner instruction 2026-11-22: user-configurable voice keybinds (W5)","reviewedAt":"2026-11-22"},"claims":[{"id":"keybind-source-of-truth","type":"decision","evidence":["src/keybind_store.ts","src/keybinds.ts"],"review":{"basis":"user-instruction","reference":"Owner instruction 2026-11-22: user-configurable voice keybinds (W5)","reviewedAt":"2026-11-22"}},{"id":"keybind-surface-mapping","type":"decision","evidence":["src/keybind_ui.ts","src/keybinds.ts"],"review":{"basis":"user-instruction","reference":"Owner instruction 2026-11-22: user-configurable voice keybinds (W5)","reviewedAt":"2026-11-22"}},{"id":"keybind-host-effective-separate","type":"decision","evidence":["src/keybinds.ts","src/keybind_ui.ts"],"review":{"basis":"user-instruction","reference":"Owner instruction 2026-11-22: user-configurable voice keybinds (W5)","reviewedAt":"2026-11-22"}},{"id":"keybind-capture-rules","type":"decision","evidence":["src/keybind_ui.ts"],"review":{"basis":"user-instruction","reference":"Owner instruction 2026-11-22: user-configurable voice keybinds (W5)","reviewedAt":"2026-11-22"}},{"id":"keybind-conflict-gate","type":"decision","evidence":["src/keybinds.ts"],"review":{"basis":"user-instruction","reference":"Owner instruction 2026-11-22: user-configurable voice keybinds (W5)","reviewedAt":"2026-11-22"}},{"id":"keybind-no-plugin-dependency","type":"decision","evidence":["AGENTS.md","rules.md"],"review":{"basis":"user-instruction","reference":"Owner instruction 2026-11-22: user-configurable voice keybinds (W5)","reviewedAt":"2026-11-22"}}]}
---

# Shared voice keybind contract

The user can change the voice shortcuts from the plugin's own Keybinds tab on
both surfaces, without editing host configuration.

## Source of truth

- `keybinds.json` is the plugin-owned shared source: one file, schema version 1,
  only explicit overrides (`{"dictate":"ctrl+alt+shift+v"}`), an explicit
  `none` for a disabled action, atomic writes, and a portable state directory
  (`TUI_VOICE_LOG_DIR` overrides it). An unreadable file reads as defaults, never
  as a partial record.
- The file holds one chord per voice action; the two TUI command ids for the
  same action are not stored separately.

## How each surface reads it

- Desktop registers each voice `Command` with `Command.bind` from
  `desktopCommandBind(overrides, action)`; the getter reads the shared store, so
  a save applies on the next host bind refresh.
- The TUI maps the same record to its primary and legacy `.alt` commands with
  `tuiCommandBindPair(overrides, action)`. A custom chord fills the primary and
  leaves `.alt` unbound, so the old chord goes inert instead of staying live.

## Host shortcut versus voice setting

- The tab always shows the "Voice setting" (plugin value) and the host's
  separately read "OpenCode shortcut (effective)" value. The host value is never
  presented as the plugin value, and alternatives stay alternatives
  (`F9 or Ctrl+Alt+V`).
- The tab states, in the dialog and its hint, that Settings → Shortcuts /
  `cli.json` wins over the plugin record and that a save is live on the surface
  that made it while the other surface reads it on next start.

## Capture rules

- A shortcut must have a modifier or be an F-key; bare letters, digits, named
  keys and Shift-only printable keys are refused.
- Capture refuses to start while an editable field has focus, and stops if one
  gains focus, so typing is never swallowed.
- Capture is scoped to the Keybinds tab: switching tabs clears the armed action
  and removes the window listener, and the voice command getters decline while a
  capture is pending.

## Conflicts

- Reserved host keys and bare/duplicate-modifier chords are blocked with no
  "use anyway" path.
- Duplicate voice actions and snapshotted host defaults require an explicit
  confirmation that names the collision; a confirmed chord is stored as-is.
- The host-default table is an advisory snapshot because the plugin API exposes
  no live enumeration of host binds or a user's Settings → Shortcuts overrides.

## Independence

- The contract is implemented inside this plugin: core in `src/keybinds.ts`,
  store in `src/keybind_store.ts`, UI mapping and capture rules in
  `src/keybind_ui.ts`. It requires no other plugin, skill or package, and a
  missing sibling cannot disable it.
