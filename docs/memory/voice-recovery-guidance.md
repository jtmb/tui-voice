---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-recovery-guidance","title":"Fixed recovery category","kind":"tested-lesson","updated":"2026-12-19","verified":"2026-12-19","tags":["voice","desktop"],"sources":["gui/init.js","rust/web/install/capture.mjs","rust/web/install/draft.mjs","tools/build_voice.py","tests/browser_conversation.test.mjs","tests/desktop_overlay.test.mjs","docs/planning/evidence/rust-pwa/voice-issues.log"],"claims":[{"id":"voice-recovery-guidance","type":"tested-lesson","status":"active","evidence":["gui/init.js","rust/web/install/capture.mjs","rust/web/install/draft.mjs","tools/build_voice.py","tests/browser_conversation.test.mjs","tests/desktop_overlay.test.mjs","docs/planning/evidence/rust-pwa/voice-issues.log"]}]}
---

# Capture recovery

Capture cancellation discarded why a device stopped. Map microphone permission, device interruption, offline events and service failures to fixed categories. Keep raw errors out of chat and out of embed messages. Dismiss must not reopen capture. The synthetic tests cover all four paths plus unknown input.
