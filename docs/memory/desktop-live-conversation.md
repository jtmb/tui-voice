---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"desktop-live-conversation","title":"Live conversation policy","tags":["voice","live-conversation","desktop","policy"],"kind":"decision","updated":"2026-12-21","verified":"2026-12-17","sources":["rules.md","src/native_live_ctx.ts","src/desktop_channel.ts","live_controller.ts","gui/init.js","docs/memory/desktop-live-pinned-chat.md"],"origin":"user-instruction","review":{"basis":"user-instruction","reference":"Owner answers 2026-12-04 (question tool); amended 2026-12-05 (Stop voice, queue words); same-window continuity approved 2026-12-06.","reviewedAt":"2026-12-06"},"claims":[{"id":"desktop-live-policy","type":"decision","evidence":["rules.md","docs/memory/desktop-live-pinned-chat.md"],"review":{"basis":"user-instruction","reference":"Owner answers 2026-12-04; same-window Desktop continuity exception 2026-12-06.","reviewedAt":"2026-12-06"}},{"id":"desktop-live-design","type":"observation","evidence":["src/native_live_ctx.ts","src/desktop_channel.ts","gui/init.js","live_controller.ts"]}]}
---

# Desktop Live conversation: open chat, spoken summary, barge-in

Owner decision 2026-12-04, superseding the 2026-11-22 A11 verdict that Live is TUI-only; the Live policy still holds: Off by default, local speech, cloud model allowed with a visible notice, manual dictation never sends.

## Decision

- Live runs in the **Desktop app** as well as the TUI.
- Spoken turns go to **the chat open when Live was turned on** (its agent and model), appearing like typed messages. A same-window view switch never changes the destination; continuity is allowed only in that window while the original tab and connection remain, with visible status and a way back. If any of that is lost, Live stops and unsent words stay with the original draft.
- Replies are a **spoken summary**: prose is read; code blocks, tables and bare file lists become one cue each ("Code skipped."); tool output is never spoken. Ordinary read-aloud is unchanged and never re-reads a Live reply.
- **Hands-free with barge-in**: continuous listening while On; speaking over a reply silences its spoken answer but never interrupts the model's work (owner, 2026-12-05: "Stop voice, queue words"). Desktop steers a normally finalized turn at the next safe step; the TUI holds words until the reply ends. See `live-barge-in-queues-words`.
- Live acceptance with a real microphone runs only in an **isolated Desktop window**, never the owner's shared app.

## Evidence and design

Routing is recorded in `desktop-live-pinned-chat`; the implementation (`LiveConversationMode`/controller, the `opencode_live.ts` adapter, the `src/native_live_ctx.ts` binding, the `src/desktop_channel.ts` single microphone reservation, and the `gui/init.js` window overlay) is described in `rules.md` and the source. `live` is a rebindable action on both surfaces (default Ctrl+Alt+L).
