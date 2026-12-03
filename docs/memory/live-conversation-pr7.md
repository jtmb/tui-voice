---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"live-conversation-pr7","title":"Live Conversation (PR #7) policy","tags":["voice","live-conversation","pr7","cloud-model","local-speech","policy"],"kind":"decision","updated":"2026-11-22","verified":"2026-11-22","sources":["rules.md","AGENTS.md","HANDOFF.md"],"origin":"user-instruction","review":{"basis":"user-instruction","reference":"Owner instruction 2026-11-22: cloud conversation model, local speech (W11b)","reviewedAt":"2026-11-22"},"claims":[{"id":"live-conversation-policy","type":"decision","evidence":["rules.md","AGENTS.md","HANDOFF.md"],"review":{"basis":"user-instruction","reference":"Owner instruction 2026-11-22: cloud conversation model, local speech (W11b)","reviewedAt":"2026-11-22"}},{"id":"pr7-identifiers","type":"observation","evidence":["HANDOFF.md"],"review":{"basis":"user-instruction","reference":"Owner instruction 2026-11-22, binding plan W10/W11; identifiers unchanged in the W11b review","reviewedAt":"2026-11-22"}}]}
---

# Live Conversation (PR #7) policy

This is the canonical detailed note for Live Conversation. It lives in the
`tui-voice-gui` component memory root because the policy belongs to that
plugin. The dated W11b amendment supersedes the earlier local-endpoint-only
claim; this note records the current policy.

## Policy

- Live Conversation is optional and **Off by default**.
- It is **TUI-only today**; no Live code exists in the Desktop bundle.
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
- Turning Live off, changing mode or switching chats stops stale activity
  (capture, pending responses, playback) and preserves unsubmitted recognized
  words.
- Cloud-reported evidence stays labeled **cloud**; it is not measured here.

## PR #7 identifiers

- Head `8a7ea3ff9c976b52d1c81f3a26478a834bfce1d2`.
- Base `23522feb1b3561681b1a7cd37b239def65f72ec9`.
