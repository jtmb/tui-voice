---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"live-conversation-pr7","title":"Live Conversation (PR #7) policy","tags":["voice","live-conversation","privacy","desktop","policy"],"kind":"decision","updated":"2026-12-06","verified":"2026-12-06","sources":["rules.md","docs/SETTINGS.md"],"claims":[{"id":"live-conversation-policy","type":"decision","evidence":["rules.md","docs/SETTINGS.md"]},{"id":"pr7-identifiers","type":"observation","evidence":["rules.md"]}]}
---

# Live Conversation (PR #7) policy

Live is optional and starts Off in both the terminal and Desktop. The
original PR #7 scope was terminal-only. Desktop now keeps Live in the chat
where it was started, even when the person looks at another chat in the
same window. A lost original tab, connection or model ends Live. Terminal
Live still stops on a chat switch.

Microphone capture, recognition and playback are local. While Live is on,
only finished text turns go to the selected model. The settings and start
notice explain when the model is remote. Manual dictation never sends.

The Desktop preview is read-only. See the [queue decision](desktop-live-uses-native-queue.md)
for how finished turns proceed without interrupting work.

PR #7: head `8a7ea3ff9c976b52d1c81f3a26478a834bfce1d2`,
base `23522feb1b3561681b1a7cd37b239def65f72ec9`.
