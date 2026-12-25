---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"desktop-live-preview-uses-quiet-cuts","title":"Quiet preview cuts","tags":["voice","live-conversation","desktop","preview","tested-lesson"],"kind":"lesson","updated":"2026-12-24","verified":"2026-12-24","sources":["live_conversation.py","voice_helper.py","tests/test_live_conversation.py","docs/ARCHITECTURE.md"],"origin":"tested-lesson","review":{"basis":"tested-lesson","reference":"Isolated synthetic receipts at monorepo-root artifacts/checks/desktop-live-in-chat-r2/r3/r4-isolated.log; no installed acceptance.","reviewedAt":"2026-12-06"},"claims":[{"id":"fast-preview-quiet-cuts-preserve-repeats","type":"tested-lesson","scope":"Desktop Live fast-preview transcription","evidence":["live_conversation.py","voice_helper.py","tests/test_live_conversation.py","docs/ARCHITECTURE.md"],"review":{"basis":"tested-lesson","reference":"R2/R3/R4 isolated receipts: repeated-word loss from forced overlap, then the quiet-cut fix at the same recognizer SHA.","reviewedAt":"2026-12-06"}}]}
---

# Desktop Live previews use quiet non-overlapping cuts

## Defect and cause

Forced preview cuts at roughly two-second intervals with overlapping audio made the same boundary audio get recognized twice; merging chunks by matching text can erase words the speaker genuinely repeated. The exact R2 synthetic fixture produced 23 normalized words instead of its expected 21. Preview emissions already painted in 6–10 ms, so renderer paint was not the cause.

## Fix and invariant

Use one bounded local recognizer. Desktop may create an early preview cut only after enough fresh audio and a reliable short acoustic quiet gap, and only when the recognizer has no queued or in-flight audio. Preview chunks never overlap. Reuse their recognized text in the final turn by appending it in order; do not remove a repeated word merely because adjacent non-overlapping chunks returned the same text.

If the recognizer is busy or no reliable gap occurs, keep capturing rather than queueing preview work. Preserve the 8-second hard chunk fallback and its short overlap. Fast cuts remain partials, not turn endings: the configured silence endpoint or explicit Stop/finish still terminates the turn. The TUI does not opt into this Desktop fast-preview route.

## Early reading of the open phrase (2026-12-24)

Quiet cuts alone are not enough: a gap must fall below -58 dBFS, which a normal room rarely reaches, so with room noise the first words took 7.7 s. Desktop now also reads the phrase that is still open (`_glimpse_ready`). It is for the screen only and never becomes part of the final text. It runs only while a voice is heard, when nothing else waits for the recognizer, and while one reading takes at most 0.6 s; a slower computer falls back to quiet cuts. First words: 0.8 s in room noise. Typical final timing did not change (16 runs each, alternating). The recognizer sometimes stalls one to two seconds with and without this.

Evidence: `live_conversation.py`, `voice_helper.py`, `tests/test_live_conversation.py`, `docs/ARCHITECTURE.md`.
