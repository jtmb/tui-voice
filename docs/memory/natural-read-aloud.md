---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"natural-read-aloud","title":"Natural read-aloud shaping","tags":["voice","read-aloud","live-conversation","latency","owner-decision"],"kind":"decision","updated":"2026-12-17","verified":"2026-12-17","sources":["live_controller.ts","voice_helper.py","opencode_live.ts","live_mode.ts","tests/test_spoken_text.py","rules.md"],"claims":[{"id":"keep-kokoro-tune-text","type":"decision","evidence":["rules.md"]},{"id":"live-spoken-style-attachment","type":"decision","evidence":["opencode_live.ts","live_mode.ts"]},{"id":"block-endings-and-short-first-chunk","type":"tested-lesson","evidence":["live_controller.ts","voice_helper.py","tests/test_spoken_text.py"]}],"origin":"user-instruction"}
---

# Read-aloud sounds natural through text shape and reply style, not a new voice

**Owner decisions (2026-12-07, question tool)** after reporting read-aloud as slow and emotionless: keep the fast local Kokoro voice rather than a heavier expressive model, and while Live is on ask the agent for a conversational spoken reply style. Typed messages and normal chats are unchanged.

**Causes (tested).** Local synthesis runs about 4.5 times faster than playback here, so it was not the delay: ordinary read-aloud prepared up to 420 characters before the first word (its first sentence takes 0.47 s). Both paths joined lines with spaces, so headings and lists ran together and were read as one flat sentence.

**Rules.** Keep one spoken entry per Markdown block; join a wrapped paragraph and end every finished block that lacks a mark with a period. Never alter an unfinished trailing block: streamed speech text must only grow. With a measured `speech_limits` rate, start a whole reply with a first chunk filled to its ~6 s bound (`opening_limit`, latest sentence or clause mark within it), merging short sentences; without a measurement keep the earliest-sentence start. Later chunks are prepared while earlier ones play. Shape only whole replies: a settled Live phrase may start with a minus sign or end mid-sentence, so it is never reshaped. Hold an unfinished `===` line in Live (it may become a Setext underline). Keep the Live style in the chat's session instructions (one keyed entry, put on start and removed on stop), never in a message: the owner rejected a file on every spoken turn. Kokoro has no emotion control; wording and punctuation are the levers.

Unverified: listening quality and the agent's actual reply style.
