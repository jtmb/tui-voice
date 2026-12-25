---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"live-reply-sound-is-its-own","title":"A Live call in Desktop has its own reply sound: on at every start, never tied to read-aloud","tags":["voice","live","read-aloud","desktop","test-stand-ins"],"kind":"tested-lesson","updated":"2026-12-24","verified":"2026-12-24","sources":["gui/init.js","tests/desktop_overlay.test.mjs","rules.md","docs/DESKTOP-CONTROLS.md"],"origin":"tested-lesson","claims":[{"id":"live-sound-separate-from-read-aloud","type":"tested-lesson","status":"active","evidence":["gui/init.js","tests/desktop_overlay.test.mjs","rules.md"]}]}
---

# Live answered without a voice while read-aloud was off

- **Symptom.** On Desktop 2.6 a Live call listened, sent and got its answer, but said nothing. Read-aloud is off by default, so this was everyone's first call.
- **Cause.** The 2.6 window used one switch, `readAloud`, for ordinary replies and for Live. `rules.md` says Live must not start muted because read-aloud is off, and that muting Live must not write that preference. One test had even fixed the wrong label ("Enable replies").
- **Fix.** `soundOn()` in `gui/init.js`: during a call `liveSound` decides (on at every start), otherwise read-aloud does. The speaker button and `Ctrl+Alt+M` change only the call. Ordinary read-aloud never reads a reply that belongs to a call.
- **Why it was missed.** Live's speech tests switched read-aloud on first. The test now runs with it off and on.
- **How to prove Live by hand.** Point `ffmpeg` in Voice's `config.json` at a stand-in recorder that plays a spoken file, press the real buttons, and read the sound level of OpenCode's own audio session.
