---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"desktop-live-uses-native-queue","title":"Desktop Live uses OpenCode's native queue","tags":["voice","live-conversation","desktop","queue","decision"],"kind":"decision","updated":"2026-12-14","verified":"2026-12-14","sources":["rules.md","src/gui_renderer.tsx","live_controller.ts","opencode_live.ts","tests/live_desktop.test.ts"],"origin":"user-instruction","review":{"basis":"user-instruction","reference":"Owner instruction in active contract ~/.opencode/plan/desktop-live-in-chat.md lines 11–24 and 36–49 (card mxbyq0og-21-orxuoz); owner wording: “shouldn't have to wait for the reply to send”.","reviewedAt":"2026-12-06"},"claims":[{"id":"desktop-live-send-timing","type":"decision","scope":"Desktop Live submission timing only","evidence":["rules.md","src/gui_renderer.tsx","live_controller.ts","opencode_live.ts","tests/live_desktop.test.ts"],"review":{"basis":"user-instruction","reference":"Owner instruction in active contract ~/.opencode/plan/desktop-live-in-chat.md lines 11–24 and 36–49 (card mxbyq0og-21-orxuoz); owner wording: “shouldn't have to wait for the reply to send”.","reviewedAt":"2026-12-06"},"supersedes":["live-barge-in-queues-words#desktop-send-timing"]},{"id":"desktop-live-queue-baseline-243","type":"observation","scope":"Isolated Desktop 2.4.3 / SDK 2.3.2 baseline only; not final candidate acceptance","evidence":["opencode_live.ts","tests/live_desktop.test.ts"],"review":{"basis":"observed-result","reference":"Monorepo-root artifacts/checks/desktop-live-in-chat-l1.log, L1 isolated host baseline; read and checked against the component queue tests and adapter.","reviewedAt":"2026-12-06"}}]}
---

# Desktop Live uses OpenCode's native queue

**Superseded for send timing:** Desktop now uses `delivery: "steer"`; see
[`desktop-live-uses-native-steer`](desktop-live-uses-native-steer.md). The L1
native-queue baseline below is history only.

## Owner decision — Desktop send timing only

While Desktop Live is On, show its read-only preview beside the message box in
the original chat's existing Voice label; do not type into or focus the editor.
When the normal pause finalizes a turn, submit it automatically to that same
chat with `delivery: "steer"` and its own immutable message ID, even if an older
reply is still working; the active runner reads it at the next safe model step.
Admission means the native inbox has accepted the message; Live must not wait
for the reply to finish, call Stop, interrupt a tool, or keep a second
permanent copy after acceptance. This does not mean the old reply is interrupted
or a new reply starts concurrently. (This replaces the 2026-12-06 native-queue
timing below, including its “must not use `steer`” wording; that queue baseline
is kept only as history.)

This is a scoped supersedes pointer to only the Desktop send-timing facet of
[`live-barge-in-queues-words`](live-barge-in-queues-words.md):
`live-barge-in-queues-words#desktop-send-timing`. The earlier aggregate claim
is deliberately not superseded wholesale. Preserve its no-interruption rule:
speaking silences local playback but never cancels or redirects running model
work. Preserve the TUI/old timing too: TUI Live continues to hold finished
turns until the reply ends. The microphone audio, recognition, and speech
remain local; only finalized text and remote-model replies may leave the
machine as already allowed by `rules.md`.

## Separate baseline observation — not candidate sign-off

The isolated L1 receipt
`artifacts/checks/desktop-live-in-chat-l1.log` (relative to the monorepo root,
not this component) records a Desktop 2.4.3 / SDK 2.3.2 baseline with no Voice
plugin loaded. With the old reply held, `delivery: "queue", resume: false`
was admitted in 76 ms and its real native pending row appeared above the
original message box. After the prior reply's step boundary, the matching ID
was delivered and appeared once in history. A busy-to-idle-before-admission
submission with `resume: false` stayed parked rather than waking the chat;
after confirmed Stop, `false` also stayed parked, while `true` or omitted
`resume` woke execution. This proves baseline feasibility only. It does not
sign off the exact candidate or its final acceptance.

## Existing implementation safeguards

The cited component source snapshot keeps the preview in the existing Voice
composer lane and binds it to the original chat/connection. Desktop sends
immutable per-turn IDs with `steer`; an uncertain receipt is checked by that
same ID, never resent or guessed. Off can cancel only a still-pending ID Live
minted on the original connection. The cited tests cover no interruption,
busy steering, late-idle/Stop behavior, and pending/delivered/unknown receipt
outcomes. These references describe the current source and test files whose
hashes the reviewed helper records; they are not a claim that an exact
candidate build has passed.
