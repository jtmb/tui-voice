---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"desktop-live-preview-uses-quiet-cuts","title":"Desktop Live previews use quiet non-overlapping cuts","tags":["voice","live-conversation","desktop","preview","tested-lesson"],"kind":"lesson","updated":"2026-12-06","verified":"2026-12-06","sources":["live_conversation.py","voice_helper.py","tests/test_live_conversation.py","docs/ARCHITECTURE.md"],"claims":[{"id":"fast-preview-quiet-cuts-preserve-repeats","type":"tested-lesson","scope":"Desktop Live fast-preview transcription","evidence":["live_conversation.py","voice_helper.py","tests/test_live_conversation.py","docs/ARCHITECTURE.md"]}]}
---

# Desktop Live previews use quiet non-overlapping cuts

Forcing an early cut and recognizing overlapping audio twice can add
boundary words. Trying to remove such repeats from the decoded text can
also erase words the speaker genuinely repeated. Use a short quiet gap
only when the one bounded local recognizer is free. Early chunks do not
overlap and their results are reused in order. The preview is read-only:
it neither writes to the draft nor sends text. Keep the hard eight-second
cut with its short overlap as the fallback and leave terminal behavior
unchanged.

The regression tests cover repeated words, no extra final recognition,
and deferring a cut while the recognizer is busy. A fixed synthetic test
in an isolated Desktop matched all 21 words in each of five turns after
this change, with no interim send or draft write. Those results do not
establish ordinary-speech recognition accuracy.
