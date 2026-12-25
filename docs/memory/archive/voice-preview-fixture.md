---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-preview-fixture","title":"Voice preview fixture: pin the full Settings window and allow the slow clone preview","tags":["voice","desktop","settings","clone","fixture","testing"],"kind":"lesson","updated":"2026-12-18","verified":"2026-12-18","sources":["tools/desktop_capture.ps1","native/voice-host.test.ts","docs/planning/evidence/rust-pwa/slow-preview-light.log"],"origin":"tested-lesson","review":{"basis":"tested-lesson","reference":"docs/planning/evidence/rust-pwa/slow-preview-light.log: response 36000 ms, release 41760 ms, 11 pass 0 fail","reviewedAt":"2026-12-18"},"claims":[{"id":"settings-window-pinned","type":"tested-lesson","status":"active","scope":"Desktop Settings capture fixture","evidence":["tools/desktop_capture.ps1"]},{"id":"clone-slow-preview-timings","type":"tested-lesson","status":"active","scope":"native clone preview fixture","evidence":["native/voice-host.test.ts","docs/planning/evidence/rust-pwa/slow-preview-light.log"]},{"id":"stop-is-not-wav-proof","type":"observation","status":"unresolved","evidence":["native/voice-host.test.ts","docs/planning/evidence/rust-pwa/slow-preview-light.log"]}]}
---

# Voice preview fixture: pin the full Settings window and allow the slow clone preview

Opening the speaker picker can change the app's main window handle to a small
transient window (160x28 was captured previously). `tools/desktop_capture.ps1`
therefore requires exactly one isolated Settings window, pins that full-size
window for its clicks and captures, and resizes it before acting.

The clone fixture in `native/voice-host.test.ts` allows 54 s for the first
launch where the other fixtures keep 34 s, holds the speak response until 36 s
when `VOICE_TEST_SLOW_PREVIEW=1`, and requires a successful release after the WAV
response (`previewReleased > previewReturned`).

`docs/planning/evidence/rust-pwa/slow-preview-light.log` records the response at
36000 ms, the release at 41760 ms and 11 pass / 0 fail. A Stop is not proof that
a WAV was produced; the actual cause of the historical missing response remains
unknown.
