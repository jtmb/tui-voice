---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-live-command","title":"No implicit mic","kind":"decision","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice"],"sources":["gui/init.js"],"claims":[{"id":"live-command","type":"decision","status":"active","evidence":["gui/init.js"]}]}
---

# Live shortcuts never queue microphone activation

Opening the panel must not implicitly start capture later. Require an
explicit command with a ready trusted panel, Live capability and current
composer model. Keep End Live separate from manual draft cancellation.
