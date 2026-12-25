---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"spoken-tail-and-mic-mute","title":"Spoken tail and mic mute","tags":["voice","read-aloud","live-conversation","defect","windows"],"kind":"lesson","updated":"2026-12-21","verified":"2026-12-21","sources":["voice_helper.py","audio_backend.py","live_mode.ts","gui/init.js","tests/test_spoken_tail.py","tests/live_mode.test.ts"],"claims":[{"id":"clip-tail","type":"tested-lesson","evidence":["voice_helper.py","audio_backend.py","tests/test_spoken_tail.py"]},{"id":"mute-keeps-run","type":"decision","evidence":["live_mode.ts","gui/init.js","tests/live_mode.test.ts"]}],"origin":"user-instruction"}
---

# Pad every spoken clip with silence; Live mic mute reopens with continued turn numbers

**Defect at cause (owner report 2026-12-07):** the last word was cut off and a period got no pause. The voice model trims each clip to its last sound, and native Windows playback starts asynchronously and purges at the nominal length, so the device start delay was taken from the end of the word. Fix: `with_spoken_tail` appends silence before the WAV is written (0.35 s after a sentence end, 0.12 s otherwise) and the announced duration includes it. Leave a truncated or forged WAV untouched: rewriting its header would make damaged audio look whole.

**Owner request (2026-12-07):** a Mic on / Mic muted button next to the Live pill. Mute uses the helper's graceful stop and keeps the Live run, so replies still play; unmute opens a new capture. A new helper numbers its turns from 1 again and the controller ignores numbers it has handled, so the run must keep counting after its highest turn or the first sentence after unmuting is lost.

Proof: `tests/test_spoken_tail.py`, `tests/live_mode.test.ts`. The real device delay was not measured; the tail is a margin, not a measured latency.
