---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-f05-native-adaptation","title":"F05 menu adapts to native","kind":"decision","updated":"2026-12-19","verified":"2026-12-19","tags":["desktop","voice","parity"],"origin":"user-instruction","sources":["docs/VOICE-PWA.md","docs/DESKTOP-CONTROLS.md"],"claims":[{"id":"voice-f05-native-adaptation","type":"decision","status":"active","evidence":["docs/VOICE-PWA.md","docs/DESKTOP-CONTROLS.md","docs/planning/evidence/rust-pwa/parity-coverage.md"]}]}
---

# F05 more menu is adapted to native chat menus on Desktop

Owner answer 2026-12-19 to the whole-card review question on F05: approve the
Desktop adaptation. The existing OpenCode Desktop chat is the app; there is no
separate Voice panel or Voice "more" menu. Named actions are exposed through
native chat and per-message reply menus plus Voice Settings, with no dead
Voice controls. The reference's call menu is not reproduced as a new surface.

The native `Windows.Focus("@voice-parent")` Return path from the same host
extension was separately verified on disposable Desktop 2.6.4 with a real
left click on the foreground pop-out
(`docs/planning/evidence/rust-pwa/windows-return.md`). It adds no new Voice
surface or menu.
