---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-composer-pin","title":"Pin the committed model","kind":"decision","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice"],"sources":["src/native_live.ts","gui/init.js","native/voice-host.test.ts"],"claims":[{"id":"voice-composer-pin","type":"decision","status":"active","evidence":["src/native_live.ts","gui/init.js","native/voice-host.test.ts"]}]}
---

# Live checks the window selection against the native committed model

Desktop's composer selection can differ from the stored model. Read
providerId, modelId and variant from Composer.Model in the window,
not the document. Reject mismatched starts and cancel on a changed pin.
Feed the controller the acknowledged user ID and subsequent idle boundary
so a completed response does not hold the next spoken turn indefinitely.
