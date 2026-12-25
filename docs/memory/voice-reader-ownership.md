---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-reader-ownership","title":"Speech ownership","kind":"decision","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice"],"sources":["docs/DESKTOP-CONTROLS.md","src/desktop_channel.ts"],"claims":[{"id":"reader-ownership","type":"decision","status":"active","evidence":["docs/DESKTOP-CONTROLS.md","src/desktop_channel.ts"]}]}
---

# Claim Desktop speech before local synthesis

Window-local reply tracking allowed two Desktop processes to request the
same speech. The authenticated listener owns a renewable playback claim
and remembers recent reply IDs even after release. Keep capture ownership
separate so manual dictation can overlap playback. The two-profile test
observed one synthesis and immediate reuse after both processes closed.
