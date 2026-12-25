---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"read-aloud-persistence","title":"Read-aloud persistence","tags":["voice","read-aloud","preferences","persistence","sync","migration"],"kind":"decision","updated":"2026-12-21","verified":"2026-12-21","sources":["src/read_aloud_prefs.ts","src/read_aloud_file.ts","src/read_aloud_lifecycle.ts","gui/init.js","tui.tsx","tests/read_aloud_prefs.test.ts","tests/read_aloud_lifecycle.test.ts"],"origin":"user-instruction","review":{"basis":"user-instruction","reference":"Owner report 2026-11-22: read-aloud kept re-enabling; W3/W3d","reviewedAt":"2026-11-22"},"claims":[{"id":"one-shared-record","type":"decision","evidence":["src/read_aloud_prefs.ts","src/read_aloud_file.ts","tests/read_aloud_prefs.test.ts"]},{"id":"fail-closed-legacy","type":"tested-lesson","evidence":["src/read_aloud_prefs.ts","tests/read_aloud_prefs.test.ts"]},{"id":"live-cross-surface-sync","type":"tested-lesson","evidence":["src/read_aloud_lifecycle.ts","tests/read_aloud_lifecycle.test.ts"]}]}
---

# Read-aloud persistence

Read-aloud is one timestamped record shared by Desktop and TUI, never two independent defaults; the owner reported it kept re-enabling after Off.

## One shared record

Source of truth: `<state dir>/read-aloud.json` beside `voice.log` (`TUI_VOICE_LOG_DIR` override); host store keys are caches only. Exactly `readAloud`, `updatedAt`, `origin`, `surface`; missing, extra or malformed fields are rejected. Writes are compare-and-swap under a short cross-process lock: read, compare the request's user-action time, write that same time, re-read. The time is never re-stamped forward: an older intent gets `stale-intent` even with the same value, an exact tie keeps the disk record, and a same value at a strictly newer time is a legal confirm.

## Legal writer origins

Only explicit user actions change it: `pill-row`, `desktop-tab`, `tui-row`, `tui-footer`, `command`. `auto-read`, `mute-resume`, `load`, `reset-defaults`, `render`, `migrate-legacy`, unknown origins and writes without a real time are rejected. Live has its own mute and never writes read-aloud.

## Fail-closed legacy migration

A value is a user choice only with a legal origin and a positive timestamp. An unmarked legacy `true` resolves to Off (`migrate-legacy`, time 0) even if the file or main read is missing or malformed, never overwriting a real choice; speech stays gated until startup reconciliation completes.

## Cross-surface sync

Desktop main watches the file and pushes newer marked records; the TUI polls. Each adopts only a newer marked choice (an exact tie follows the file) and never writes a pushed value back; the user-action time is the only order authority. Off stops ordinary playback even while Live is busy; a deferred resume settles only on Live's real idle edge for the same reply and context.

## Reset rule

"Reset to defaults" never touches read-aloud; Off is the default. A failed persist is visible (`{ok:false}`), never reported as success, and never enables speech as a fallback.
