---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-background-turn-read","title":"Read retained tab locally","kind":"tested-lesson","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice","live-conversation","timeline"],"sources":["gui/init.js","tests/desktop_overlay.test.mjs","docs/planning/evidence/rust-pwa/nav-live.log"],"origin":"tested-lesson","claims":[{"id":"no-timeline-changed","type":"tested-lesson","evidence":["gui/init.js","tests/desktop_overlay.test.mjs"]},{"id":"single-pending-read","type":"tested-lesson","evidence":["gui/init.js","tests/desktop_overlay.test.mjs"]},{"id":"isolated-synthetic-proof","type":"observation","evidence":["tests/desktop_overlay.test.mjs","docs/planning/evidence/rust-pwa/nav-live.log"]}]}
---

# Live reads its retained tab locally because Desktop updates it without Timeline.Changed

When Live's owning tab is retained but another chat is routed, native Desktop
appends to the background transcript without firing `Timeline.Changed`. A
subscriber that listens only to `Changed` misses completed sentences in that
chat.

`followRetained()` in `gui/init.js` keeps at most one local read pending:
`pendingTurnRead` blocks overlap, and `task.delay(0.3, ...)` re-reads
`turns(false)` only while the same owner is still the live owner and still
retained, then schedules the next read. A route change starts it for a live
owner, and it reads even while the microphone is muted; speaking still follows
the read-aloud setting. `turns` reads the owner's session rather than the routed
one, so the poll never speaks the chat that is on screen instead.

Evidence is the synthetic Desktop host test `tests/desktop_overlay.test.mjs`,
which updates the retained turn text without firing `Changed` and observes the
next phrase spoken once, and the isolated Desktop run recorded in
`docs/planning/evidence/rust-pwa/nav-live.log` (navigation away, lead and back
with synthetic playback; 11 pass, 0 fail). This is synthetic host coverage, not
proof from a rebuilt Desktop with real audio hardware.
