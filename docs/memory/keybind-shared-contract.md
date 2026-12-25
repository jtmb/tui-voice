---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"keybind-shared-contract","title":"Shared keybind contract","tags":["voice","keybind","keybinds.json","shortcuts","contract"],"kind":"decision","updated":"2026-12-17","verified":"2026-12-17","sources":["src/keybinds.ts","src/keybind_ui.ts","src/keybind_store.ts","rules.md"],"origin":"user-instruction","review":{"basis":"user-instruction","reference":"Owner instruction 2026-11-22: user-configurable voice keybinds (W5)","reviewedAt":"2026-11-22"},"claims":[{"id":"keybind-source-of-truth","type":"decision","evidence":["src/keybind_store.ts","src/keybinds.ts"],"review":{"basis":"user-instruction","reference":"Owner instruction 2026-11-22 (W5)","reviewedAt":"2026-11-22"}},{"id":"keybind-host-effective-separate","type":"decision","evidence":["src/keybinds.ts","src/keybind_ui.ts"]},{"id":"keybind-capture-rules","type":"decision","evidence":["src/keybind_ui.ts"]},{"id":"keybind-conflict-gate","type":"decision","evidence":["src/keybinds.ts"]}]}
---

# Shared voice keybind contract

The user can change the voice shortcuts from the plugin's own Keybinds tab on both surfaces, without editing host configuration.

## Source of truth

- `keybinds.json` is the plugin-owned shared source: schema version 1, only explicit overrides (`{"dictate":"ctrl+alt+shift+v"}`), `none` for a disabled action, atomic writes, portable state directory (`TUI_VOICE_LOG_DIR` overrides). An unreadable file reads as defaults, never a partial record.
- Desktop registers each voice `Command` with `Command.bind` from `desktopCommandBind(overrides, action)`; the TUI uses `tuiCommandBindPair(overrides, action)`, where a custom chord fills the primary and leaves `.alt` unbound.

## Host shortcut versus voice setting

- The tab always shows the "Voice setting" and the separately read host "OpenCode shortcut (effective)"; the host value is never presented as the plugin value.
- Settings → Shortcuts / `cli.json` wins over the plugin record; a save is live on the surface that made it, the other surface reads it on next start.

## Capture and conflicts

- A shortcut needs a modifier or must be an F-key; bare letters, digits, named keys and Shift-only printable keys are refused.
- Capture refuses to start while an editable field has focus, stops if one gains focus, and is scoped to the Keybinds tab.
- Reserved host keys and bare/duplicate-modifier chords are blocked with no "use anyway" path; duplicate voice actions and snapshotted host defaults need an explicit confirmation that names the collision. The host-default table is advisory because the plugin API exposes no live enumeration.

## Independence

Core in `src/keybinds.ts`, store in `src/keybind_store.ts`, UI mapping and capture in `src/keybind_ui.ts`; no other plugin, skill or package is required.
