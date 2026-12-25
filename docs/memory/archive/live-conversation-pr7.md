---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"live-conversation-pr7","title":"Live Conversation (PR #7) policy","tags":["voice","live-conversation","pr7","cloud-model","local-speech","policy"],"kind":"decision","updated":"2026-12-06","verified":"2026-12-06","sources":["rules.md","docs/memory/desktop-live-pinned-chat.md"],"origin":"user-instruction","review":{"basis":"user-instruction","reference":"Owner instruction 2026-11-22: cloud conversation model, local speech (W11b); Desktop scope by owner answers 2026-12-04; owner-approved Desktop continuity exception 2026-12-06.","reviewedAt":"2026-12-06"},"claims":[{"id":"live-conversation-policy","type":"decision","evidence":["rules.md","docs/memory/desktop-live-pinned-chat.md"],"review":{"basis":"user-instruction","reference":"Owner instruction 2026-11-22: cloud conversation model, local speech (W11b); owner-approved same-window Desktop continuity exception 2026-12-06.","reviewedAt":"2026-12-06"}},{"id":"pr7-identifiers","type":"observation","evidence":["HANDOFF.md"],"review":{"basis":"user-instruction","reference":"Owner instruction 2026-11-22, binding plan W10/W11; identifiers unchanged in the W11b review","reviewedAt":"2026-11-22"}}]}
---

# Live Conversation (PR #7) policy

This is the canonical detailed note for Live Conversation. It lives in the
`tui-voice-gui` component memory root because the policy belongs to that
plugin. The dated W11b amendment supersedes the earlier local-endpoint-only
claim; this note records the current policy.

## Policy

- Live Conversation is optional and **Off by default**.
- It runs in the **TUI and, since 2026-12-04, the Desktop app** (see
  [`desktop-live-conversation`](desktop-live-conversation.md): open chat, spoken
  summary, barge-in). The 2026-11-22 TUI-only scope is superseded.
- **Speech stays local.** Microphone capture, Whisper recognition and Kokoro
  speech run on this machine. No audio is uploaded, and no cloud speech
  provider or audio dependency is added.
- **The conversation model may be the selected cloud model.** While Live is On,
  finalized spoken turns go to the model already selected in OpenCode, local or
  remote, and its replies come back. The plugin adds no package or network
  client; it uses the host's existing selected model.
- **The UI says so when the model is remote.** The Live settings and the Live
  start notice say that finalized turns and replies leave the machine while
  audio stays local. A local endpoint shows no cloud warning, and a remote
  model is never described as local.
- Live Conversation is the only automatic submission path, and only while it is
  explicitly **On**. Manual dictation never sends: it types into the draft and
  the user sends.
- Turning Live off or changing mode stops stale activity (capture, pending
  responses and playback) and preserves unsubmitted recognized words. The
  2026-11-22 rule that switching chats stops Live remains unchanged for the TUI.
  **Desktop has only the owner-approved 2026-12-06 same-window exception:**
  switching the visible chat may leave Live running only in that same Desktop
  window while its original open tab and original connection remain available
  and the window keeps visible status plus a return-to-chat action. Turns remain
  pinned to the original chat and model; a switch never changes their
  destination. If the window, original tab, connection, chat, model, status or
  return path is lost, Live stops and preserves unsent words. See
  [`desktop-live-conversation`](desktop-live-conversation.md) and
  [`desktop-live-pinned-chat`](desktop-live-pinned-chat.md).
- Cloud-reported evidence stays labeled **cloud**; it is not measured here.

## Dated history — 2026-12-06 clarification

The earlier broad switching-chats stop wording continues to govern the TUI.
Desktop support, added 2026-12-04, has one narrow same-window continuity
exception under the conditions above. It does not allow Live to follow the
currently visible route, another window, another tab or a replacement
connection.

## PR #7 identifiers

- Head `8a7ea3ff9c976b52d1c81f3a26478a834bfce1d2`.
- Base `23522feb1b3561681b1a7cd37b239def65f72ec9`.
