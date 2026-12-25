---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-microphone-time","title":"Acknowledged time","kind":"tested-lesson","updated":"2026-12-20","verified":"2026-12-20","tags":["voice","desktop"],"sources":["gui/composer-controls.js","gui/init.js","tests/composer_controls.test.mjs","tests/desktop_overlay.test.mjs","docs/DESKTOP-CONTROLS.md"],"claims":[{"id":"voice-microphone-time","type":"tested-lesson","status":"active","evidence":["gui/composer-controls.js","gui/init.js","tests/composer_controls.test.mjs","tests/desktop_overlay.test.mjs","docs/DESKTOP-CONTROLS.md"]}]}
---

# Microphone time

The service start response precedes the microphone opening. Count only acknowledged capture intervals, excluding the opening delay and muted intervals. Keep the clock in the owning window entry and discard it on End. Show the local speech connection separately from unknown model usage in native Settings.
