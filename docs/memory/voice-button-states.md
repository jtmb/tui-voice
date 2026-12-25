---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-button-states","title":"Voice buttons show every phase","kind":"tested-lesson","updated":"2026-12-23","verified":"2026-12-23","tags":["voice","desktop","ui","motion","patch"],"sources":["native/desktop-composer.patch","gui/init.js","tests/button-press.mjs","tests/desktop_helper_capture.test.mjs","docs/DESKTOP-CONTROLS.md","docs/ARCHITECTURE.md"],"origin":"tested-lesson","claims":[{"id":"state-goes-through-one-hidden-command","type":"decision","status":"active","scope":"Voice window half to the patched Desktop","evidence":["gui/init.js","native/desktop-composer.patch","tests/desktop_helper_capture.test.mjs"]},{"id":"codex-is-the-example-for-states","type":"decision","status":"active","scope":"Look of the microphone and Live buttons","evidence":["docs/DESKTOP-CONTROLS.md","native/desktop-composer.patch"]},{"id":"orb-room-stands-above-the-tabs","type":"tested-lesson","status":"active","scope":"Patched Desktop composer layout","evidence":["native/desktop-composer.patch","tests/button-press.mjs"]}]}
---

# The Voice buttons show every phase, and the orb leaves the tabs alone

Owner request 2026-12-23: hover and change states, spinners, and OpenAI's Codex app as the example. The table of looks is in `docs/DESKTOP-CONTROLS.md`.

The window half says what it is doing through one hidden command, `tui-voice.toolbar-state`, whose title is the phase. The patched Desktop only draws it. A plugin cannot change a registered command's title, so the command is withdrawn and added again.

The blue button, Send and Stop share one place (`rules.md`): a build that put the blue button beside Stop while the agent works was taken back. There Live starts and ends with Ctrl+Alt+L; Settings can only end it. OpenCode's dotted spinner is too faint at this size, so waits use its ring; under reduced motion that ring stands still and the words above the box tell.

The orb's room used to sit between the message box and the tabs above it, which pushed Goal and Subagents up. It now opens above everything that stands on the message box: the dock holds the room first, the pills are moved down by the same amount, and the overlay is measured from the pills.

`tests/button-press.mjs` draws the real Desktop off-screen. It fails when a waiting button holds still, a looping one moves under reduced motion, two states look the same, or the tabs change their distance to the message box.