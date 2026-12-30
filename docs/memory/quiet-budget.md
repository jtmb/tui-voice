---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"quiet-budget","title":"Preview margin","tags":["voice"],"kind":"tested-lesson","updated":"2026-12-27","verified":"2026-12-27","origin":"tested-lesson","sources":["live_conversation.py","tests/test_live_conversation.py"],"claims":[{"id":"quiet-budget","type":"tested-lesson","status":"active","evidence":["tests/test_live_conversation.py"]}]}
---

# Remaining silence

The preview budget used the whole pause even after silence began.
Subtract elapsed quiet before reserving the 200 ms margin. This changes
only the preview decision, not the final transcript.
