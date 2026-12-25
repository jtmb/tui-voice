---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-history-cursor","title":"Cursor order","tags":["voice","desktop","live-conversation","history","pagination","cursor","protocol"],"kind":"lesson","updated":"2026-12-18","verified":"2026-12-18","sources":["src/native_live.ts","tests/desktop_channel.test.mjs","native/voice-host.test.ts","docs/planning/evidence/rust-pwa/history-before.log","docs/planning/evidence/rust-pwa/brpstfv1-history.log"],"origin":"tested-lesson","claims":[{"id":"order-only-on-first-page","type":"tested-lesson","status":"active","evidence":["src/native_live.ts","tests/desktop_channel.test.mjs","native/voice-host.test.ts","docs/planning/evidence/rust-pwa/history-before.log","docs/planning/evidence/rust-pwa/brpstfv1-history.log"]}]}
---

# v2 message history carries the order in its cursor

The official OpenCode v2.6.3 message protocol forbids `order` together with a
`cursor`: a cursor already carries the order it was created with. In `follow()`
(`src/native_live.ts`) request the first page as `order=desc&limit=32`, then
follow `cursor.next` with `limit=32&cursor=...` only.

The exact-ID Live delivery check needs the newest-first scan to cross pages.
Before the fix a 33-record history read only 32 records and failed to
acknowledge the exact turn (`history-before.log`:
`Voice Desktop Live long history 33 32 false undefined`, 1 fail). With order on
the first page only, the pages were `32,1`, all 33 records were seen, and the
exact ID was acknowledged with `succeeded` (`brpstfv1-history.log`:
`33 32,1 true succeeded`, 11 pass, exit 0).
