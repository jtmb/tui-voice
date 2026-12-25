---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-settings-guide","title":"Settings stay inside native","kind":"tested-lesson","updated":"2026-12-19","verified":"2026-12-19","tags":["voice","desktop"],"sources":["gui/init.js","tools/build_voice.py","tests/desktop_overlay.test.mjs","docs/DESKTOP-CONTROLS.md","docs/planning/evidence/rust-pwa/settings-focused.log","docs/planning/evidence/rust-pwa/preview-close.log"],"claims":[{"id":"voice-settings-guide","type":"tested-lesson","status":"active","evidence":["gui/init.js","tools/build_voice.py","tests/desktop_overlay.test.mjs","docs/DESKTOP-CONTROLS.md","docs/planning/evidence/rust-pwa/settings-focused.log"]},{"id":"voice-settings-preview-close","type":"tested-lesson","status":"active","evidence":["gui/init.js","tests/desktop_overlay.test.mjs","docs/DESKTOP-CONTROLS.md","docs/planning/evidence/rust-pwa/preview-close.log"]}]}
---

# Guide and picker

Continue stores guide dismissal independently of capture. Help reopens the instructions without requesting audio. Derive the position and language from the packaged catalog plus local clones; persist the stable ID instead of a list index. Done stops only the preview and releases the reader. The synthetic Settings test checks this across window recreation.

Done alone missed navigation away. Desktop has no Settings close event. For previews started on the page only, request another render and stop the same job when no render arrives in 400 ms. Stalls may end playback early. A fake-clock regression reproduced the missing Stop and release before the change; it does not establish native render timing.
