---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-pending-cleanup","title":"Pending cleanup","kind":"decision","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice"],"sources":["src/native_live.ts","tests/desktop_channel.test.mjs","native/voice-host.test.ts"],"claims":[{"id":"voice-pending-cleanup","type":"decision","status":"active","evidence":["src/native_live.ts","tests/desktop_channel.test.mjs","native/voice-host.test.ts"]}]}
---

# Live End reconciles only its acknowledged pending message

The native binding lacked the controller's pending cleanup hook. End now
uses a separate bounded cleanup signal because capture is already aborted.
Only the pinned session's acknowledged user item can be withdrawn. A 204
can also mean delivery won the race, so check both inbox and exact history
before reporting cancellation. Never repeat uncertain speech or stop the
model. The isolated routing fixture parks an unrelated item alongside Live's.
