---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-windows-return-observation","title":"Pop-out click returns focus","kind":"observation","updated":"2026-12-19","verified":"2026-12-19","tags":["desktop","voice","windows"],"origin":"observed-result","sources":["gui/init.js","native/desktop-return.patch","docs/DESKTOP-CONTROLS.md","docs/planning/evidence/rust-pwa/windows-return.md","docs/planning/evidence/rust-pwa/windows-return-real-click.log"],"claims":[{"id":"voice-windows-return-observation","type":"tested-lesson","status":"active","evidence":["gui/init.js","native/desktop-return.patch","docs/planning/evidence/rust-pwa/windows-return.md","docs/planning/evidence/rust-pwa/windows-return-real-click.log"]},{"id":"voice-windows-synthetic-click-no-foreground","type":"tested-lesson","status":"active","evidence":["docs/planning/evidence/rust-pwa/windows-return.md","docs/planning/evidence/rust-pwa/windows-return-immediate.log"]}]}
---

# A real click on the Desktop pop-out returns foreground to the original chat

In a disposable Desktop 2.6.4 build with synthetic chat state, the 176×44
`Live voice` pop-out was foreground with the real cursor over its Return
button. A `SendInput` left click entered the guarded `@voice-parent`
handler, called `parent.focus()`, returned OS foreground to the original
1280×800 chat window and hid the pop-out within 31 ms
(`windows-return-real-click.log`). This validates the native parent-focus
call on Windows for the unassisted Return action.

Synthetic posted clicks do not grant equivalent Windows foreground rights:
a posted click with the pop-out tracked focused reached the handler and
called `parent.focus()` but left an unrelated window foreground. A real
left click was required for the verified result. No physical microphone
or shared installation is claimed.
