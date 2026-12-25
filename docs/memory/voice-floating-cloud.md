---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-floating-cloud","title":"Capture stays mounted","kind":"observation","updated":"2026-12-19","verified":"2026-12-19","tags":["desktop","voice"],"sources":["gui/init.js","tools/build_voice.py","tools/panel_smoke.cjs","docs/DESKTOP-CONTROLS.md","tests/desktop_overlay.test.mjs","docs/planning/evidence/rust-pwa/float-stale.log","docs/planning/evidence/rust-pwa/float-fixed.log","docs/planning/evidence/rust-pwa/windows-return.md"],"claims":[{"id":"voice-floating-cloud","type":"observation","status":"active","evidence":["gui/init.js","tools/build_voice.py","tools/panel_smoke.cjs","docs/DESKTOP-CONTROLS.md"]},{"id":"voice-floating-actions-expire","type":"tested-lesson","status":"active","evidence":["gui/init.js","tests/desktop_overlay.test.mjs","docs/DESKTOP-CONTROLS.md","docs/planning/evidence/rust-pwa/float-stale.log","docs/planning/evidence/rust-pwa/float-fixed.log","docs/planning/evidence/rust-pwa/virtual-actions.md","docs/planning/evidence/rust-pwa/virtual-actions.log"]},{"id":"voice-floating-return-real-click","type":"tested-lesson","status":"active","evidence":["docs/planning/evidence/rust-pwa/windows-return.md"]}]}
---

# Keep capture mounted when Live floats

Moving the chat audio embed into the smaller auxiliary window clipped
the orb and coincided with early capture cancellation on return. Leave
the audio document mounted and open a display-only document at compact
size. The compact document must never receive capture credentials or
provide a second audio channel. The isolated Desktop focus regression
verified an intact orb, uninterrupted turn and retained composer draft.

A dismissed pop-out can leave callbacks that still reference the same Live entry after another blur. A throwaway copy with the new guards removed reproduced Return, unmute and sound changes in a simulated host (float-stale.log); the guarded build passes the same test (float-fixed.log). Check the opening generation, live phase and trusted route for every button, and reject a mute action if its displayed state has changed. The virtual desktop renders also show mute, unmute and Enable replies in both themes; they do not establish Windows foreground activation. A separate authorized real left click on the foreground pop-out returned foreground to the original chat and hid the pop-out within 31 ms (windows-return-real-click.log).
