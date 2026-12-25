---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-silent-startup","title":"Late attach","kind":"tested-lesson","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice","startup","embed","bridge","tested-lesson"],"sources":["gui/init.js","tools/build_voice.py","native/voice-host.test.ts","docs/planning/evidence/rust-pwa/silent-before.log","docs/planning/evidence/rust-pwa/silent-dictate.log","docs/planning/evidence/rust-pwa/silent-home.log","docs/planning/evidence/rust-pwa/silent-new.log"],"origin":"tested-lesson","review":{"basis":"tested-lesson","reference":"Native synthetic silent-first and delayed-bridge runs: silent-before.log 10 pass 1 fail; silent-dictate.log, silent-home.log and silent-new.log 11 pass 0 fail with one replacement each; the historical intermittent trigger remains unproven.","reviewedAt":"2026-12-18"},"claims":[{"id":"readiness-is-not-attachment","type":"observation","status":"active","scope":"Desktop embedded Voice document startup","evidence":["gui/init.js","native/voice-host.test.ts","docs/planning/evidence/rust-pwa/silent-before.log"]},{"id":"late-attach-bounded","type":"tested-lesson","scope":"Desktop embedded Voice document when the host bridge arrives late","evidence":["tools/build_voice.py","native/voice-host.test.ts","docs/planning/evidence/rust-pwa/silent-dictate.log","docs/planning/evidence/rust-pwa/silent-new.log"]},{"id":"one-unanswered-replacement","type":"tested-lesson","scope":"Desktop Voice window startup before capture only","evidence":["gui/init.js","native/voice-host.test.ts","docs/planning/evidence/rust-pwa/silent-before.log","docs/planning/evidence/rust-pwa/silent-home.log"]},{"id":"historical-intermittent-trigger-unproven","type":"hypothesis","status":"unresolved","scope":"Historical intermittent Desktop Voice silence","evidence":[]}]}
---

# Navigation ready is not module attached: bounded late attach and one unanswered replacement

Routing a Voice embed's chat and showing its tab does not prove the embedded
module ran and bound to the host bridge: the host can be ready while the
document's module is not.

**Defect at cause.** `tools/build_voice.py` attaches the panel from a module
init that checked `window.opencode.postMessage` once. A missing bridge returned
permanently, so that document never bound; later readiness probes and every
message went unanswered with no error, and dictation or Live looked silent even
though navigation had succeeded.

**Fix.** `attachVoice(left)` retries every 50 ms while the bridge is missing,
for at most 120 attempts (6 s), then binds as soon as it appears - a bounded
late attach, not an open-ended poll. Separately, `gui/init.js` `ready()`
replaces at most one document per activation that has answered nothing (no
phase, no last id, not busy, no handle, not requested, not live) after four
unanswered readiness probes; a `restarted` guard makes it once, and it runs only
before capture, so a started capture is never retried or duplicated.

**Evidence.** `native/voice-host.test.ts` with `VOICE_TEST_SILENT_FIRST=1`
serves a silent first document and forces the bridge to look absent for the
first ~200 ms, then runs the normal matrix. `silent-before.log` recorded the old
failure (10 pass, 1 fail; the dictated text never reached the composer -
`draft:true:false` twice - and no replacement happened). `silent-dictate.log`,
`silent-home.log` and `silent-new.log` record 11 pass, 0 fail, with exactly one
`silent replacement` per document and the entry later reaching `idle`.

**Limit.** The exact trigger of the historical intermittent silence is not
proven. The synthetic silent-first plus delayed-bridge runs prove the recovery
paths and their guards, not the original timing that produced the silence.
