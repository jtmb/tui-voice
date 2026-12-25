---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"cold-speak-serialized","title":"Cold TTS prefetch queues","tags":["voice","read-aloud","tts","concurrency","tested-lesson"],"kind":"tested-lesson","updated":"2026-12-17","verified":"2026-12-17","sources":["voice_helper.py","stack/web_voice.py","tests/test_helper_bugs.py"],"origin":"tested-lesson","claims":[{"id":"prefetch-cold-path-serialized","type":"tested-lesson","status":"active","evidence":["voice_helper.py","tests/test_helper_bugs.py"]},{"id":"cold-engine-refuses-second-caller","type":"observation","status":"active","evidence":["stack/web_voice.py"]}]}
---
# Read-aloud prefetch must queue on the cold engine, never call it in parallel

## Cause (owner report 2026-12-14, card `mxo652fo-3i-tsonr8`)

A long read-aloud showed "Read aloud failed — Local speech failed: Voice is busy; wait for the current turn to finish". `say()` in `voice_helper.py` prefetches the next two phrases in parallel threads. When the warm speech worker is down, both threads fall back to the same cold `WebVoice` engine, whose `speak()` takes its lock with `acquire(blocking=False)` and refuses a second caller (`stack/web_voice.py`). The old `engine_lock` only guarded creating the engine.

## Rule

Any code that can reach the cold engine from more than one thread must hold one lock across the whole `speak()` call. The cold engine's own lock is a refusal, not a queue.

## Evidence

`tests/test_helper_bugs.py::test_cold_fallback_prefetch_never_reports_voice_busy` uses a stand-in engine with the same non-blocking lock; it failed before the fix and speaks all chunks in order after it.
