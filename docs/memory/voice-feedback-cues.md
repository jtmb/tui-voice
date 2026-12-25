---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-feedback-cues","title":"Disconnect Live cues first","kind":"tested-lesson","updated":"2026-12-19","verified":"2026-12-19","tags":["voice","desktop"],"sources":["gui/document.mjs","tests/desktop_feedback.test.mjs","docs/DESKTOP-CONTROLS.md","gui/init.js","tests/desktop_overlay.test.mjs"],"claims":[{"id":"voice-feedback-cues","type":"tested-lesson","status":"active","evidence":["gui/document.mjs","tests/desktop_feedback.test.mjs","docs/DESKTOP-CONTROLS.md","gui/init.js","tests/desktop_overlay.test.mjs"]}]}
---

# Live cues

Awaiting audio context shutdown after disconnecting the gain could strand Live indefinitely. Disconnect synchronously, request closure without waiting, and handle closure failure. Ignore duplicate End messages until the next Live start so a single call has one closing cue. Keep the microphone closed until the opening cue has disconnected.

The opening tone precedes the server acknowledgement. Forward reply sound changes to the trusted requested document, not just an acknowledged call, or switching sound off during startup cannot silence the tone. Send no playback data while opening.
