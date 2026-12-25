---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"live-never-interrupts-the-chat","title":"No chat interrupt","tags":["voice","live-conversation","inbox","ownership","defect"],"kind":"lesson","updated":"2026-12-17","verified":"2026-12-17","sources":["live_controller.ts","opencode_live.ts","live_mode.ts","tests/live_controller.test.ts","tests/live_mode.test.ts"],"origin":"tested-lesson","claims":[{"id":"live-no-interrupt","type":"tested-lesson","evidence":["live_controller.ts","opencode_live.ts","tests/live_controller.test.ts"]}]}
---
# Live never interrupts the chat

**Defect at cause (owner report, then three Reviewer rounds, 2026-12-05):** Live stopped a running reply with a chat-wide `session.interrupt` when it was turned off or failed, cancelling work it did not own. Ownership proofs built from weaker facts all failed: leaving the inbox only means it entered history; matching by text can select a typed message with the same words; execution events from dispatch can mark a typed reply as Live's.

**Facts from the V2 session contract:** `session.interrupt` stops locally owned execution and does not delete pending input; nothing stops one specific execution. `queue` delivers at an idle boundary, `steer` at the next model call. A prompt may carry its own `msg_` id, and `session.inbox.list/cancel` act by id with `session.inbox.delivered`/`cancelled` events.

**What Live does:** every spoken turn carries an id Live minted before sending (`queue` in the TUI, `steer` on Desktop), pinned by that id; an acknowledgement for another id is refused and never adopted. OFF and failures silence the voice and cancel only that id, only while pending (words return to the draft once). Execution events are Live's only after the delivery event for that id. A cancellation not known to have happened is reported, and a cleanup problem after a failure is reported on its own channel. Two idle readings close an undelivered reply only when the inbox no longer lists it, rechecked when the slow read returns. Stopping running work is the chat's own Stop button.

**Proof:** the four Live test files cover this; mutations each fail a test. A test must assert an effect the guard alone produces, not one a neighbouring line also produces.

**Lesson:** when a host offers no call scoped to what you own, do not build an ownership proof from weaker facts. Stop doing the unscoped thing, leave the stop control with the user, and mint your own identifiers before you send.
