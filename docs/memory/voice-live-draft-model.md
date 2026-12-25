---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-live-draft-model","title":"Pin before create","kind":"tested-lesson","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice","live","model","home"],"sources":["gui/init.js","gui/document.mjs","tests/desktop_overlay.test.mjs","native/voice-host.test.ts","docs/planning/evidence/rust-pwa/live-entry-home.log","docs/planning/evidence/rust-pwa/live-entry-new.log"],"origin":"tested-lesson","claims":[{"id":"live-pins-selection-before-create","type":"tested-lesson","scope":"Desktop Live from Home or a new local draft","evidence":["gui/init.js","tests/desktop_overlay.test.mjs"]},{"id":"live-verifies-pin-before-capture","type":"tested-lesson","scope":"Desktop Live startup","evidence":["gui/init.js","tests/desktop_overlay.test.mjs"]},{"id":"live-probes-missing-capabilities","type":"tested-lesson","scope":"Desktop embedded audio document","evidence":["gui/init.js","gui/document.mjs"]},{"id":"native-single-turn-live-entry-passes","type":"observation","scope":"Native Desktop Live entry","evidence":["native/voice-host.test.ts","docs/planning/evidence/rust-pwa/live-entry-home.log","docs/planning/evidence/rust-pwa/live-entry-new.log"]},{"id":"intermittent-document-startup-unresolved","type":"observation","status":"unresolved","scope":"Desktop embedded audio document","evidence":[]}]}
---

# Sessionless Live pins the selected provider, model and variant before creating its chat

Starting Live from Home or a fresh New tab has no routed session, so
`activateDraft(live)` first reads `Composer.Model()` and refuses Live when no
selection exists. The selected `{providerID, id, variant}` is sent as the
`model` of the `POST /api/session` that creates the chat, so the new session
starts on exactly that selection. The `new-draft Live pins the selected
variant` case in `tests/desktop_overlay.test.mjs` asserts the creation body.

The same selection is verified twice before capture. After creation the
resolved session is dropped if the composer reports a different model, and the
ready loop (80 tries, 100 ms apart) accepts only the exact tab it opened, the
same directory, delivering (not composing) composer text, phase `idle`,
`canLive`, and a committed selection equal to the pin. A changed selection
during startup prevents capture instead of starting on the wrong model.

`canLive` comes from the document's `capabilities` answer. While it is still
unknown, every fifth ready try posts a `ready` control with `probeLive`, and
`gui/document.mjs` answers by sending `capabilities`, so a missing or late
answer is retried rather than capturing blind.

The native single-turn synthetic Live entry runs recorded in
`docs/planning/evidence/rust-pwa/live-entry-home.log` and
`live-entry-new.log` pass: both record the pin
`{"id":"chat","providerID":"voicefixture","variant":"default"}`, lifecycle
`live/claim/release/cancel`, `providerModels:["chat","chat"]`,
`lateFrames:0`, 11 pass, 0 fail and typecheck exit 0.

Earlier intermittent missing-document startup is unresolved: when the embedded
audio document does not start, entry cannot reach a trusted, ready, idle
document that reports `canLive`. The passing runs do not prove that failure is
fixed; the component's Desktop controls notes still record it as under
investigation.
