---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-live-mic-release","title":"Mute releases","kind":"tested-lesson","updated":"2026-12-19","verified":"2026-12-19","tags":["desktop","voice"],"sources":["src/desktop_channel.ts","src/native_draft.ts","src/voice_grants.ts","rust/web/install/draft.mjs","rust/web/install/capture.mjs","tests/browser_conversation.test.mjs","tests/desktop_channel.test.mjs","docs/planning/evidence/rust-pwa/live-mute-native.log"],"claims":[{"id":"voice-live-mic-release","type":"tested-lesson","status":"active","evidence":["src/desktop_channel.ts","src/native_draft.ts","src/voice_grants.ts","rust/web/install/draft.mjs","rust/web/install/capture.mjs","tests/browser_conversation.test.mjs","tests/desktop_channel.test.mjs","docs/planning/evidence/rust-pwa/live-mute-native.log"]}]}
---

# Release the Live track and worker on mute, not the conversation

Disabling a track left capture and recognition running. Stop the track immediately and discard queued frames. Detach callbacks, close the worker and keep the original conversation for replies. A muted heartbeat keeps only the call alive, never extends the grant. Unmute advances the input turn and requires fresh capture. A late unmute must not reopen after End.
