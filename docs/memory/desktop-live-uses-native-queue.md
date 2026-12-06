---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"desktop-live-uses-native-queue","title":"Desktop Live uses OpenCode's native queue","tags":["voice","live-conversation","desktop","queue","decision"],"kind":"decision","updated":"2026-12-06","verified":"2026-12-06","sources":["rules.md","src/gui_renderer.tsx","live_controller.ts","opencode_live.ts","tests/live_desktop.test.ts"],"claims":[{"id":"desktop-live-send-timing","type":"decision","scope":"Desktop Live submission timing only","evidence":["rules.md","src/gui_renderer.tsx","live_controller.ts","opencode_live.ts","tests/live_desktop.test.ts"]}]}
---

# Desktop Live uses OpenCode's native queue

While Live is on, show the preview in the existing Voice control beside the
original message box. Do not focus or edit that box. After a normal pause,
send the finished turn to the original chat's queue without waiting for the
running reply. This is not an instruction to interrupt or redirect that
reply, and it does not start two replies at once.

Use the same message ID for submission, confirmation and pending withdrawal.
A busy or unknown state never requests a wake. Lost receipts are checked by
exact ID, not retried. Off can withdraw only its own confirmed pending turns
and must leave delivered work alone. Terminal send timing does not change.
