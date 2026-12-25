---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"live-recorder-before-speech-model","title":"Live opens the recorder before the speech model; mic pill must read signals","tags":["voice","live-conversation","defect","desktop","testing"],"kind":"lesson","updated":"2026-12-09","verified":"2026-12-09","sources":["voice_helper.py","live_conversation.py","src/gui_renderer.tsx","src/live_desktop.ts","tests/test_live_conversation.py","tests/test_spoken_text.py","tests/gui_harness.mjs","tests/gui_harness.test.mjs"],"claims":[{"id":"recorder-first","type":"tested-lesson","evidence":["voice_helper.py","tests/test_live_conversation.py"]},{"id":"handover-between-turns","type":"tested-lesson","evidence":["voice_helper.py","live_conversation.py","tests/test_live_conversation.py"]},{"id":"pill-reads-signals","type":"tested-lesson","evidence":["src/gui_renderer.tsx","src/live_desktop.ts","tests/gui_harness.test.mjs"]},{"id":"harness-bundle-env","type":"observation","evidence":["tests/gui_harness.mjs"]}]}
---

# Live opens the recorder before the speech model; mic pill must read signals

**Defect at cause: lost first turn (owner report, 2026-12-09).** `_dictate`
loaded the local speech model (Silero) before it opened the recorder. On a
cold start that took about 9 s while the window already said "Live · hearing
you", so the first words were never recorded. Fix: the model loads on a
thread, the recorder opens at once, and every sample goes straight to the
level gate until the model is ready. Do not hold audio and replay it: a
replay on the recorder thread can trip the 10 s device watchdog and delays
barge-in. Hand the model over only between turns (`not live.active and not
live.candidate_bytes`). Its first frame has no score, so a mid-onset handover
reset the level gate's count and lost a 0.14 s word. Measured in a private
Desktop, Live start → recorder fell from 13.4 s to 1.8–4.7 s, and start →
first spoken reply from 57 s to 12.5–22.5 s.

**Defect at cause: no Mic button (owner report, 2026-12-09).** A ComposerPill
`show` is re-run by the host only when a signal it read changes. The
`live-mic` pill depended on Live's run, which is not reactive, so it was
decided once while Live was starting and stayed hidden. It now reads
`liveRunning` (set by `onRunning`) as well as `livePhase`, `liveTarget` and
`liveOn`.

**Testing lessons.** `gui_harness.mjs` loads `TUI_VOICE_GUI_BUNDLE` and
ignores `TUI_VOICE_BUILD_DIR` (the check script sets both). Running the
harness with only the build directory silently tests the installed bundle.
Test pills through `trackedPill`, which tracks them the way the host does,
not through a fresh `show()` call. Private Desktops run the staged plugin
copy, so stage a helper change before a window run.

Proof: `tests/test_live_conversation.py` (recorder first, model takes over,
short word kept) and the `gui_harness.test.mjs` Mic pill test each fail on
the old code. Real-window evidence:
`docs/planning/operations/ws-voice-live-mute-realapp-20261209.md`.
