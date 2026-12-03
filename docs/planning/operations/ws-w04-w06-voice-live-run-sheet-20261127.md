# W2, W4, W5 — live run sheet (2026-11-27)

## 1. Status and scope

Status: **not an acceptance result.** The owner runs this sheet once, by hand, in
the foreground Desktop window. Nothing here is claimed as passing.

In scope: W2 live dictation; W4 the five Voice tabs, keyboard movement, Escape and
store readback; W5 the live `Read the last reply aloud` shortcut, its neighbour
chords, both conflict warnings and restart persistence; loaded-build identity from
the `Desktop build` line.

Out of scope, pending: the terminal interface (TUI) tabs and dialog; the scheduled
panel and header button (W6); the read-aloud restart and idle watch (W3); Unix.
This sheet is native Windows only.

## 2. The artifact being installed

| Field | Value |
| --- | --- |
| Stamp | `W2-W5-20261127-130747-reproduced` |
| Bytes | 117,986 |
| SHA-256 | `63388e2e7e9e2a282a4523a2aa5d8861bcbcb368d6de1eeb4264852394cc2e2d` |
| Source | the guard-routed build folder, `build/gui-experimental.cjs` |

The expected currently installed file is SHA-256
`01ff6fb1ad02cc77ecd3308f27ec2fadf5a1ba16d022ee1a15e650b31108c6f6`
(`plugins/tui-voice-gui/dist/gui-experimental.cjs`); those bytes are the rollback
point. Install this candidate, not `2bc1d6e4…`.

Build evidence on these exact bytes: 393 passed, 0 failed, 1 deliberate skip that
passed separately in source mode (21 passed).

## 3. Admission, fail closed

All three are required before anything is written; if one is missing, stop and
report it.

1. The owner states in this chat that this chat's window is the window in front.
2. The live session measures `GetLastInputInfo` and reports **at least 30,000 ms**
   of continuous idle immediately before the copy in step 4.
3. Exactly **one** visible OpenCode window exists in the interactive session.

The most recent attempt was refused at **11,359 ms**. A sample is not a reusable
permit; a later attempt needs its own fresh measurement.

Never: debugger attachment, a speech service restart, a second Desktop instance, the
terminal interface, or Unix.

## 4. Install

1. Record the installed file's SHA-256 with `Get-FileHash`; it must be `01ff6fb1…`.
   Any other hash means different bytes: record it, stop and report.
2. Copy the verified build over the installed file; nothing else is installed or
   staged.
3. Record the hash again; it must read `63388e2e…`.
4. Expect the app to remount the plugin by itself. If it does not, the plugin needs
   an app reload; a service restart is out of scope, so stop there.

## 5. Loaded identity

Open Voice settings and photograph the `Desktop build …` line. It must read
`W2-W5-20261127-130747-reproduced`. Only the line drawn in the running app counts;
a repository fingerprint or a server-served response does not. Pass: the photo
shows that stamp. Fail: any other stamp, or no line.

## 6. W2 — dictation

1. Type a short prefix by hand, for example `check this:`.
2. Start dictation; speak one take with real speech plus keyboard or room noise.
3. Press the microphone again to stop, and wait for the draft.
4. Paste the draft text verbatim into the evidence.

Pass: no bracketed or parenthetical noise of any wording, the prefix exactly as
typed, nothing sent. Fail: an annotation, a changed prefix, or a sent message.

Some asides are removed by design: a short bracketed or parenthetical aside such as
`(version two)` is dropped so noise never shows. That loss is accepted.

## 7. W4 — settings tabs

1. Open Voice settings: **Voices**, **Dictation**, **Read-aloud**, **Live**,
   **Keybinds**.
2. Photograph each tab in the current theme, then in the other theme.
3. Move between tabs with the arrow keys, and with Home and End.
4. Press Escape: it closes the page, or cancels an armed capture without saving.
5. Change one setting, for example input gain. Close and reopen the page; the
   value reads back. Restore the old value.

Pass: five tabs with their controls in both themes, every move works, Escape
behaves, the value reads back. Fail: a missing tab, a dead move, or a lost value.

## 8. W5 — shortcut

1. In **Keybinds**, `Read the last reply aloud` shows `Default Ctrl+Alt+Shift+U`.
2. Press `Ctrl+Alt+Shift+U`; the last reply is read aloud.
3. Press `Ctrl+Shift+U`; Voice does not start and Swarm keeps that chord.
4. Capture the chord OpenCode already uses for the command palette; the warning
   names that action.
5. Duplicate another voice chord; the warning names that action.
6. Save a distinctive custom chord, restart the app, confirm it persisted, then
   restore the default. Restart the app only, not the speech service.

Pass: every numbered expectation happens. Fail: a missing warning, a wrong action
named, an inert new chord, or a chord lost across the restart.

A chord saved explicitly in an earlier run is not migrated, so an old
`Ctrl+Shift+U` for read-last stays in use until changed; read its stored value.

## 9. Evidence table

| Item | Step | What proves it | Where the artifact goes |
| --- | --- | --- | --- |
| Admission | 3 | Idle in ms (≥ 30,000) and the one-window count | Run sheet citation |
| Install hashes | 4 | `Get-FileHash` before `01ff6fb1…`, after `63388e2e…` | `artifacts/voice-live-20261127/install-hashes.txt` |
| Loaded identity | 5 | Photo of `Desktop build W2-W5-20261127-130747-reproduced` | `artifacts/voice-live-20261127/build-stamp.png` |
| W2 draft | 6.4 | Verbatim draft, prefix intact, no annotation | `artifacts/voice-live-20261127/w2-draft.txt` |
| W4 tabs | 7.2 | Ten photos, five tabs in each theme | `artifacts/voice-live-20261127/w4-<tab>-<theme>.png` |
| W4 keys and store | 7.3–7.5 | Moves, Escape and readback results | Run sheet citation |
| W5 chords | 8.1–8.3 | Row text, reply spoken, old chord inert | `artifacts/voice-live-20261127/w5-chords.png` |
| W5 warnings | 8.4–8.5 | Two warnings, each naming its action | `artifacts/voice-live-20261127/w5-warning-*.png` |
| W5 persistence | 8.6 | Chord before and after restart, default restored | `artifacts/voice-live-20261127/w5-persist.png` |

## 10. What does not count

- A repository or build-folder fingerprint in place of the loaded stamp.
- Bytes the server served, or a `/api/plugin/gui` response.
- Harness, unit, typecheck or Node suite output. Those are not live.
- Any other session's window, screenshot or measurement.
