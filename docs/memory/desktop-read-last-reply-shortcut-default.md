---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"desktop-read-last-reply-shortcut-default","title":"Desktop Read the last reply aloud default","tags":["voice","desktop","shortcuts","keybind"],"kind":"decision","updated":"2026-11-27","verified":"2026-11-27","sources":["src/keybinds.ts","docs/memory/keybind-shared-contract.md"],"origin":"user-instruction","review":{"basis":"user-instruction","reference":"Relayed owner choice Approve source change, 2026-11-27; Swarm dispatch swarm-w6-voice-default-approved-20261127, host message msg_21dbba33d001OhKvIvHOztxENu","reviewedAt":"2026-11-27"},"claims":[{"id":"desktop-read-last-fallback","type":"decision","evidence":["src/keybinds.ts"],"review":{"basis":"user-instruction","reference":"Relayed owner choice Approve source change, 2026-11-27; Swarm dispatch swarm-w6-voice-default-approved-20261127, host message msg_21dbba33d001OhKvIvHOztxENu","reviewedAt":"2026-11-27"}},{"id":"read-last-preserves-overrides-and-command-contract","type":"decision","evidence":["src/keybinds.ts","docs/memory/keybind-shared-contract.md"],"review":{"basis":"user-instruction","reference":"Relayed owner choice Approve source change, 2026-11-27; Swarm dispatch swarm-w6-voice-default-approved-20261127, host message msg_21dbba33d001OhKvIvHOztxENu","reviewedAt":"2026-11-27"}},{"id":"read-last-defaults-remain-independent","type":"decision","evidence":["src/keybinds.ts","docs/memory/keybind-shared-contract.md"],"review":{"basis":"user-instruction","reference":"Relayed owner choice Approve source change, 2026-11-27; Swarm dispatch swarm-w6-voice-default-approved-20261127, host message msg_21dbba33d001OhKvIvHOztxENu","reviewedAt":"2026-11-27"}}]}
---

# Desktop Read the last reply aloud default

- Desktop defaults to `mod+alt+shift+u`: **Ctrl+Alt+Shift+U** on Windows
  and Linux, **Cmd+Option+Shift+U** on macOS. Swarm keeps `mod+shift+u`.
  TUI read-last stays unbound by default. Neither plugin depends on the other.
- Action IDs, slash routes, and other Voice defaults are unchanged. Explicitly
  saved chords, including the former default and `none`, stay as saved. The
  host's effective shortcut override still wins. No settings are migrated.

This records the owner's question-tool choice **Approve source change**,
relayed on 2026-11-27 by Swarm in dispatch
`swarm-w6-voice-default-approved-20261127`, host message
`msg_21dbba33d001OhKvIvHOztxENu`. See the monorepo receipt
`docs/planning/operations/ws-w05-keybinds-spike-20261122.md`. This is the
approved source decision only; behavior in the loaded app remains unverified.
