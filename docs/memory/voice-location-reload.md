---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-location-reload","title":"Reload drains Voice first","kind":"decision","updated":"2026-12-19","verified":"2026-12-19","tags":["native","voice"],"sources":["native/server.patch","src/desktop_channel.ts","src/native_live.ts","native/installed.test.ts","src/native_draft.ts","src/voice_grants.ts","tests/desktop_channel.test.mjs","tests/voice_grants.test.ts"],"claims":[{"id":"voice-location-reload","type":"decision","status":"active","evidence":["native/server.patch","src/desktop_channel.ts","src/native_live.ts","native/installed.test.ts","src/native_draft.ts","src/voice_grants.ts","tests/desktop_channel.test.mjs","tests/voice_grants.test.ts"]}]}
---

# Location reload

Server disposal alone cannot revoke a call when the listener survives a location reload. Suspend Desktop requests and drain capture and playback around the authenticated handler, including overlapping reloads. An immediate new Live bind returned 409 with parallel provider and model reads. Resolve the provider first on initial bind; retry only its missing catalog GET, never a prompt. The installed fixture checks worker exit and re-entry without warming the catalog after reload.

Expired or disposed grants used to make cancellation fail authorization, and the channel cached a rejected drain forever. Keep a private close handle tied to the original run, join ongoing closes and wait for both workers. Retry failed cleanup on a later reload without admitting new requests or reusing stale keys. A genuine failed pipe close keeps its reservation.
