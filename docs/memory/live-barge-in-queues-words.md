---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"live-barge-in-queues-words","title":"Barge-in queues words","tags":["voice","live-conversation","barge-in","decision","defect"],"kind":"decision","updated":"2026-12-21","verified":"2026-12-17","sources":["live_controller.ts","tests/live_controller.test.ts","tests/live_mode.test.ts","rules.md"],"origin":"user-instruction","claims":[{"id":"barge-in-queues","type":"decision","evidence":["live_controller.ts","tests/live_controller.test.ts","rules.md"]}]}
---
# Speaking during Live silences the voice but never cancels the model's work

**Owner decision (2026-12-05, question tool): "Stop voice, queue words".** It changes the 2026-12-04 "hands-free with interrupt" answer for the model's reply; barge-in still stops the audio at once.

**Defect at cause:** Live "got interrupted" while an agent was working: `speech_start` called `cancelResponse()`, which ends in `deps.interrupt()` for an executing response, aborting real work (a shell command was cancelled mid-run).

**What it means now:**
- `speech_start` calls `silenceResponse()`: playback and queued phrases stop and the reply is marked `silenced`. Nothing is cancelled.
- In the TUI, finished turns are held while a reply executes; `executionEnded` (including the chat's own Stop, an `interrupted` outcome) drains them as one message. Desktop early-admits a normally finalized turn as `steer` at the next safe step instead.
- Turning Live off restores held words to the draft. Only the `user` reason (the chat's Stop) sends held words; `shutdown`, `superseded` and `inactivity` restore them.
- "Busy" is the chat's own state, not only Live's reply. The TUI sends every spoken turn with `delivery: "queue"`, Desktop finalized turns with `steer`; an unreadable status never counts as idle.
- Speech-side failures (queue full at 32, reply too long, speech backlog) stop Live, keep words and run the same id-only cleanup without cancelling work.
- Live never interrupts the chat (see `live-never-interrupts-the-chat`). Closing a turn cancels only Live's own still-pending message, by an id it minted, and returns its words to the draft once. Running work is stopped with the chat's Stop.

**Evidence:** `tests/live_controller.test.ts` (barge-in, held words, restore on OFF), `tests/live_mode.test.ts`.

**Lesson:** an agent chat's "reply" is work, not just speech. A voice interruption must stop the audio only, and the stop action stays an explicit control.
