---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-unsent-on-end","title":"Return known unsent speech","kind":"tested-lesson","updated":"2026-12-19","verified":"2026-12-19","tags":["voice","desktop"],"sources":["live_controller.ts","src/native_draft.ts","src/desktop_channel.ts","gui/init.js","tests/desktop_channel.test.mjs","tests/desktop_overlay.test.mjs","docs/planning/evidence/rust-pwa/unsent-order.log"],"claims":[{"id":"voice-unsent-on-end","type":"tested-lesson","status":"active","evidence":["live_controller.ts","src/native_draft.ts","src/desktop_channel.ts","gui/init.js","tests/desktop_channel.test.mjs","tests/desktop_overlay.test.mjs","docs/planning/evidence/rust-pwa/unsent-order.log"]}]}
---

# Return only known unsent Live speech, once and in speaking order

The native adapter lacked an unsent sink. A naive sink returned newer words before pending cancellation settled, and returned uncertain requests. Defer final capture recovery until withdrawal settles, order recovered words by capture turn across mute, withhold uncertain speech and warn the original window to check the chat. Use its existing draft queue without sending. Four cancellation cases failed before repair; six pass including mute and late refusal.
