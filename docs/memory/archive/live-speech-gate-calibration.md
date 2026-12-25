---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"live-speech-gate-calibration","title":"Live's speech gate: dictation's RMS calibration; a level-only gate has hard limits","tags":["voice","live-conversation","vad","defect"],"kind":"lesson","updated":"2026-12-05","verified":"2026-12-05","sources":["live_conversation.py","live_vad.py","live_dictation.py","tests/test_live_conversation.py","docs/ARCHITECTURE.md"],"origin":"tested-lesson","claims":[{"id":"live-gate-calibrated","type":"tested-lesson","evidence":["live_conversation.py","tests/test_live_conversation.py"]}]}
---
# Live's speech gate: dictation's calibration, and the limits of loudness

**Defect at cause (owner report, 2026-12-05):** right after the restart that
loaded Desktop Live, it "is not picking up what I'm saying, it's missing
words". The chat record shows "Hello." sent alone, then "is alive.".
`live_conversation.py` compared each 20 ms frame's RMS against the raw
speech-threshold setting (−35 dBFS). That setting is calibrated as a peak gate.
Dictation (`LiveTranscriber`) lowers it by 18 dB (−53 dBFS RMS) and keeps a
0.6 s lead; Live did neither. Fixed: `RMS_CALIBRATION_DB = 18`,
`PREROLL_SECONDS = 0.6`.

**What five Reviewer rounds taught:** a lower absolute gate needs a noise floor.
The noise floor is a trade-off between three failures:
- steady noise keeping a turn open;
- the floor learning the speaker's own voice and cutting them off;
- varying noise keeping a turn open, or a fan switching on interrupting a reply.

No loudness margin separates speech that varies by 7.3 dB from noise that
varies by 6.85 dB. The level rule that remains (a 3 s floor, 10 dB to start,
8 dB to hold, a 1 s steady rule) is now only the fallback. The owner chose a
local speech model (note `live-speech-model`).

**Mixing the two signals:** letting loudness also hold an open turn brought
the noise problem straight back (round 5: pulsing noise the model rejected kept
a turn open). Loudness may only cover the model's own scoring delay, bounded to
0.1 s. A model scores 32 ms windows, so its first frame of a word can read "no
voice", and a real 0.78 s gap then measured 0.80 s.

**Proof:** `artifacts/temp/desktop-live/check-live-accuracy.log`, with real
Silero and Whisper on a synthesized 32-word script. The unit tests use a
stand-in model, and every mutation fails a test.

**Lesson:** listeners that share a threshold setting must share its
calibration. When adversarial cases keep moving a single loudness margin, stop
tuning; the signal cannot carry the decision. Give a weaker signal only a
bounded role beside a stronger one. Verify turn boundaries, not only word
accuracy.
