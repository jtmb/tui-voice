---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"lost-admission","title":"Lost Live reply","tags":["voice"],"kind":"tested-lesson","updated":"2026-12-27","verified":"2026-12-27","origin":"tested-lesson","sources":["src/native_live_ctx.ts","tests/desktop_plugin.test.mjs"],"claims":[{"id":"lost-admission","type":"tested-lesson","status":"active","evidence":["tests/desktop_plugin.test.mjs"]}]}
---

# Lost Live reply

Receipt-only ownership prevented even a read after a lost answer. Track
dispatch separately for original-chat reads. Only a confirmed pending
entry grants withdrawal after a lost reply. Never retry unknown speech.
A malformed history response cannot prove absence after withdrawal.
