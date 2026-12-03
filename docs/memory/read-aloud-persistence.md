---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"read-aloud-persistence","title":"Read-aloud persistence","tags":["voice","read-aloud","preferences","persistence","sync","migration"],"kind":"decision","updated":"2026-11-22","verified":"2026-11-22","sources":["src/read_aloud_prefs.ts","src/read_aloud_file.ts","src/read_aloud_lifecycle.ts","src/gui.tsx","tui.tsx","tests/read_aloud_prefs.test.ts","tests/read_aloud_lifecycle.test.ts","tests/read_aloud_sync.test.mjs"],"origin":"user-instruction","review":{"basis":"user-instruction","reference":"Owner report 2026-11-22: read-aloud kept re-enabling; W3/W3d","reviewedAt":"2026-11-22"},"claims":[{"id":"one-shared-record","type":"decision","evidence":["src/read_aloud_prefs.ts","src/read_aloud_file.ts","tests/read_aloud_prefs.test.ts"],"review":{"basis":"user-instruction","reference":"Owner report 2026-11-22: read-aloud kept re-enabling; W3/W3d","reviewedAt":"2026-11-22"}},{"id":"legal-writer-origins","type":"decision","evidence":["src/read_aloud_prefs.ts","src/gui.tsx","tui.tsx","tests/read_aloud_sync.test.mjs"],"review":{"basis":"user-instruction","reference":"Owner report 2026-11-22: read-aloud kept re-enabling; W3/W3d","reviewedAt":"2026-11-22"}},{"id":"fail-closed-legacy","type":"tested-lesson","evidence":["src/read_aloud_prefs.ts","tests/read_aloud_prefs.test.ts"],"review":{"basis":"user-instruction","reference":"Owner report 2026-11-22: read-aloud kept re-enabling; W3/W3d","reviewedAt":"2026-11-22"}},{"id":"action-time-ordering","type":"tested-lesson","evidence":["src/read_aloud_file.ts","src/gui.tsx","tui.tsx","tests/read_aloud_prefs.test.ts","tests/read_aloud_sync.test.mjs"],"review":{"basis":"user-instruction","reference":"Owner report 2026-11-22: read-aloud kept re-enabling; W3/W3d","reviewedAt":"2026-11-22"}},{"id":"startup-snapshot-cas","type":"tested-lesson","evidence":["src/read_aloud_lifecycle.ts","tui.tsx","tests/read_aloud_lifecycle.test.ts"],"review":{"basis":"user-instruction","reference":"Owner report 2026-11-22: read-aloud kept re-enabling; W3/W3d","reviewedAt":"2026-11-22"}},{"id":"live-cross-surface-sync","type":"tested-lesson","evidence":["src/gui.tsx","tui.tsx","src/read_aloud_lifecycle.ts","tests/read_aloud_sync.test.mjs","tests/read_aloud_lifecycle.test.ts"],"review":{"basis":"user-instruction","reference":"Owner report 2026-11-22: read-aloud kept re-enabling; W3/W3d","reviewedAt":"2026-11-22"}},{"id":"off-stops-playback","type":"tested-lesson","evidence":["tui.tsx","src/read_aloud_lifecycle.ts","tests/read_aloud_lifecycle.test.ts"],"review":{"basis":"user-instruction","reference":"Owner report 2026-11-22: read-aloud kept re-enabling; W3/W3d","reviewedAt":"2026-11-22"}},{"id":"reset-rule","type":"decision","evidence":["tui.tsx","src/voice_library.tsx","tests/read_aloud_prefs.test.ts"],"review":{"basis":"user-instruction","reference":"Owner report 2026-11-22: read-aloud kept re-enabling; W3/W3d","reviewedAt":"2026-11-22"}}]}
---

# Read-aloud persistence

Read-aloud is one timestamped record shared by Desktop and TUI, never two
independent defaults; the owner report was that it kept re-enabling after Off.

## One shared record

- Source of truth: `<state dir>/read-aloud.json` beside `voice.log`
  (`%LOCALAPPDATA%\tui-voice\state` on Windows, XDG state dir on POSIX,
  `TUI_VOICE_LOG_DIR` override). Host store keys are reactive caches only.
- The record has exactly `readAloud`, `updatedAt`, `origin`, `surface`;
  decisions, `writeLocal`/`writeShared`, `reason` and logs are not persisted,
  and missing/extra/malformed fields are rejected.
- Writes are compare-and-swap under a short cooperative cross-process lock:
  read on disk, compare the request's user-action time, write that same time,
  re-read. The time is never re-stamped forward (no `max(now, onDisk+1)`):
  older intents get `stale-intent` even with the same value; an exact tie
  keeps the disk record (same value idempotent applied:false, different value
  `stale`). A newer intent persists its own time; same value at a strictly
  newer time is a legal `confirm` that advances it. `seq` is only a per-window
  duplicate guard; main keeps a bounded per-token map so a second window or
  reload starts fresh.
- Lock waits are async, retry transient contention and never block either
  thread; contention and real I/O are structured `busy`/`io` (the TUI sync
  form never waits). A writer token is re-checked before the atomic rename and
  on release; a reclaimed lock aborts `busy`. A non-cooperating writer can
  still replace it in the residual check-to-rename window; the post-write
  re-read reports a lost update instead of hiding it.

## Legal writer origins

Only explicit user actions change the value: `pill-row`, `desktop-tab`,
`tui-row`, `tui-footer`, `command`. `planReadAloudWrite` rejects `auto-read`,
`mute-resume`, `load`, `reset-defaults`, `render`, `migrate-legacy`, unknown
origins and writes without a real time. Same value with no supplied current
time (TUI calls) or at an equal time is `unchanged`, a no-op. With a supplied
action time (`currentUpdatedAt`, Ipc `fromUpdatedAt`), the same value at a
strictly newer time is a legal `confirm` user write (logged `read-aloud
confirm`, `change: false`), not a no-op; an older same-value intent is still
submitted so the CAS refuses it `stale-intent` with the winner. Main uses the
same gate; the silent migration has its own method. Live has its own mute and
never writes read-aloud.

## Fail-closed legacy migration

A value is a user choice only with a legal origin and a positive timestamp;
legacy values have neither. An unmarked `true` (old TUI default and old
reset-defaults value) resolves to **Off**, origin `migrate-legacy`, time 0,
even if the shared file or main read is missing/malformed. Migration never
overwrites a real choice. Speech and the Desktop reply effect stay gated until
startup reconciliation completes, so an unreconciled snapshot cannot speak.

## Live cross-surface sync

Desktop main watches the shared file and pushes newer marked records to
windows as Ipc `changed`; the TUI polls while open. Each adopts only a newer
marked choice (an exact tie follows the shared file), never rewinds a newer
local choice and never writes the pushed value back. The user-action time is
the only order authority; `seq` is only a duplicate guard. The poll marker is
`mtime:size:sha1-prefix`, so same-size rewrites inside the timestamp
granularity are seen.

The TUI captures the shared record and file version before its first startup
await, re-reads at commit and starts its poll from that version, so a Desktop
choice during startup is adopted, not overwritten or missed. An adoption
captures a token before the wait and re-decides inside the write queue,
immediately before the store write: a later user toggle gives `stale-token`,
a reply older than the store gives `newer-local`, only a still-newer marked
record is applied. The poll advances its baseline only after an applied
adoption (superseded reads are retried); an in-flight guard prevents overlap.
Desktop keeps speech gated by `readAloudReady` until a startup mirror is
confirmed (`busy`/`io` leaves it false; first retry 250 ms, then 1 s; a
matching poll/event or successful write opens it).

Off stops ordinary playback even while Live is busy (the pending resume is
cancelled first). Live has its own mute/speech path, never driven by this
toggle. On while Live is busy or preparing only defers the resume:
`DeferredReadAloudResume` arms once, only for an interrupted ordinary reply in
a session chat/model/variant context. Live's real `onIdle` edge settles it
once; it resumes only if read-aloud is still On with the same reply, context
and no active speech. Off, a new Live run or its start reset, a
chat/model/variant change and dispose cancel it; home/plugin routes are never
armed and Live's own speech is never touched.

## Reset rule

"Reset to defaults" never touches read-aloud. Off is the default, and only the
user turns it on. A failed persist is visible: callers get `{ok:false}`/`false`,
Desktop retries once and shows an error, TUI logs and toasts; it never reports
success or enables speech as a fallback.
