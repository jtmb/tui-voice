---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-footer-panel","title":"Footer shares panel session","kind":"decision","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice"],"sources":["docs/DESKTOP-CONTROLS.md"],"claims":[{"id":"footer-panel","type":"decision","status":"active","evidence":["docs/DESKTOP-CONTROLS.md"]}]}
---

# Desktop footer shares the panel dictation session

Use the native window.bottom slot and Settings page. The footer sends
start or finish to the selected trusted panel instead of opening a second
capture stream. Opening the panel alone must not activate the microphone.
Show the host's effective keybinding; the shared preference only changes
the hint. Isolated Desktop 2.6.3 accepted both footer and switch clicks.
