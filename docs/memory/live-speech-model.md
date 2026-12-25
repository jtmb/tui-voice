---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"live-speech-model","title":"Silero VAD","tags":["voice","live-conversation","vad","decision"],"kind":"decision","updated":"2026-12-17","verified":"2026-12-21","sources":["live_vad.py","live_conversation.py","tests/test_live_conversation.py","docs/ARCHITECTURE.md"],"origin":"user-instruction","claims":[{"id":"live-uses-local-vad","type":"decision","evidence":["live_vad.py","live_conversation.py"]}]}
---
# Live detects speech with the local Silero model

**Owner decision (2026-12-05, question tool): "Use local speech model".** The alternatives were accepting a loudness-only gate's limits or shipping it and adding the model later.

**Why:** four Reviewer rounds showed loudness cannot separate the cases. Speech whose quiet parts sit within about 7 dB of its loud parts looks like noise that varies as much; a fan switching on looks like a voice for its first 100 ms and interrupts a spoken reply.

**What it means:**
- `live_vad.py` runs Silero VAD v6, the 1.2 MB ONNX model faster-whisper already ships. It runs on the CPU, downloads nothing and no audio leaves the machine; `TUI_VOICE_VAD_MODEL` overrides the path.
- `load()` proves the model can score a window before Live reports ready.
- Only a voice the model hears (≥ 0.5 to start, ≥ 0.35 to hold, above the calibrated gate) starts or holds a turn. A loud frame the model has not yet scored defers a turn's end for at most 0.1 s; it never resets the pause.
- Without numpy, onnxruntime or a working model, or if it fails mid-capture, `voice.log` records why and Live uses the level-only rule: a degraded mode, never an error.
- Speech stays local; this does not change which conversation model Live talks to.

**Evidence:** synthetic accuracy runs under `artifacts/temp/desktop-live/` (all 9 cases give the expected 3 turns with the model vs 7 with loudness alone; a fan starts no turn; pulsing noise ends a turn). The cost is that reply interruption is about 60 ms later.
