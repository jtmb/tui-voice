---
{"version":1,"owner":"opencode-memory","scope":"repo","kind":"tested-lesson","updated":"2026-12-30","verified":"2026-12-30","origin":"tested-lesson","id":"voice-button-states","title":"Voice buttons show every phase","tags":["voice","desktop","ui"],"sources":["gui/init.js","rules.md","tests/button-press.mjs","tests/desktop_helper_capture.test.mjs","docs/DESKTOP-CONTROLS.md","docs/ARCHITECTURE.md"],"claims":[{"id":"one-phase-drives-both-buttons","type":"decision","status":"active","scope":"Voice window half","evidence":["gui/init.js","tests/desktop_helper_capture.test.mjs"]},{"id":"waveform-send-stop-share-one-place","type":"decision","status":"active","scope":"Look of the microphone and Live buttons","evidence":["rules.md","gui/init.js","tests/button-press.mjs"]},{"id":"codex-is-the-example-for-states","type":"decision","status":"active","scope":"Look of the microphone and Live buttons","evidence":["docs/DESKTOP-CONTROLS.md"]},{"id":"orb-stands-above-the-tabs","type":"tested-lesson","status":"active","scope":"Live overlay in the stock Desktop","evidence":["gui/init.js","tests/button-press.mjs"]}]}
---

# The Voice buttons show every phase, and the orb leaves the tabs alone

Owner request 2026-12-23: change states, spinners, and OpenAI's Codex app as the example. The table of looks is in `docs/DESKTOP-CONTROLS.md`.

One phase from `composerState` in `gui/init.js` drives both buttons, drawn by the plugin itself since 2026-12-30 (before that a patched Desktop drew them from a hidden command).

The blue waveform, Send and Stop share one place (`rules.md`, owner correction 2026-12-19), in a call too. The waveform has it only while the message box is empty and the agent idle, and then covers the greyed-out Send. A build that put it beside Stop while the agent works was taken back. While it is hidden the microphone stays, and Live starts and ends with Ctrl+Alt+L; Settings can only end it.

Both buttons also belong in a new chat that has no session ID yet: requiring one once hid them there. Check again that the box is empty when the waveform is pressed.

Keep the blue at 3:1 contrast or better against the white bars and the dark message box; an earlier blue reached only 2.76:1 against the box.

The orb stands 160 points above the window's lower edge, clear of a one-line message box and the tabs on it. The stock app gives a plugin no measure of the message box, so a taller draft can meet the orb.

With the separate Hex app installed, the waveform covers OpenCode's own microphone and a greyed-out Send stays in view: a stated limit.

`tests/button-press.mjs` clicks the buttons in the real Desktop off-screen. It fails when a waiting button holds still, two pointer states look the same, or the orb covers the tabs.
