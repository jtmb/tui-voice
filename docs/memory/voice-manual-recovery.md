---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-manual-recovery","title":"Recovery advice and focus","kind":"tested-lesson","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice","recovery","focus","keyboard"],"sources":["gui/init.js","native/voice-host.test.ts","docs/planning/evidence/rust-pwa/manual-dark.log","docs/planning/evidence/rust-pwa/manual-focus.log","docs/planning/evidence/rust-pwa/manual-light.log"],"origin":"tested-lesson","claims":[{"id":"recovery-advice-covers-error-and-live-stopped","type":"decision","status":"active","scope":"Desktop Voice recovery advice","evidence":["gui/init.js","native/voice-host.test.ts","docs/planning/evidence/rust-pwa/manual-focus.log"]},{"id":"dismiss-returns-composer-focus","type":"tested-lesson","scope":"Desktop Voice keyboard recovery","evidence":["gui/init.js","docs/planning/evidence/rust-pwa/manual-dark.log","docs/planning/evidence/rust-pwa/manual-focus.log","docs/planning/evidence/rust-pwa/manual-light.log"]},{"id":"manual-recovery-proof-is-synthetic","type":"observation","scope":"Native keyboard fixture","evidence":["native/voice-host.test.ts","docs/planning/evidence/rust-pwa/manual-focus.log"]}]}
---

# Recovery advice covers error and live-stopped, and Dismiss returns composer focus

`gui/init.js` used to show recovery advice only after a `live-stopped` phase.
`showRecovery` is now recomputed only when the phase changes, and it is set for
`live-stopped` and `error` alike, so an unexpected dictation or Live stop both
get an explanation; any other phase clears it. Dismiss hides the advice and
calls `Composer.Focus()` when the entry is the routed chat and the composer is
active.

The focus return is not cosmetic. In the synthetic keyboard runs,
`manual-dark.log` - recorded without it - reported 10 pass and 1 fail, and its
`restored` probe read `restored:true:false:true` (the draft text was not back in
the composer). `manual-focus.log` and `manual-light.log`, recorded with the
focus return, read `restored:true:true:true` and reported 11 pass and 0 fail.

**Limit.** These are native host fixture runs with an injected Desktop frame,
not OS-level keyboard input. Real window-manager focus behavior remains
unproven.
