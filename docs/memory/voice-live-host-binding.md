---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-live-host-binding","title":"Live chat binding","kind":"decision","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice"],"sources":["docs/DESKTOP-CONTROLS.md","src/desktop_channel.ts"],"claims":[{"id":"live-host-binding","type":"decision","status":"active","evidence":["docs/DESKTOP-CONTROLS.md","src/desktop_channel.ts"]}]}
---

# Live needs a native chat binding separate from manual dictation

Only a host supplying a trusted session binding advertises Live. The
window derives the chat and directory from its own route. Keep the
existing controller and one shared capture reservation; manual input
never receives a prompt callback. A fixture binding proves transport
and interruption, not production steering or safe model selection.
