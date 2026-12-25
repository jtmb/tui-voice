---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-desktop-reader","title":"Pause, not re-synth","kind":"decision","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice"],"sources":["docs/DESKTOP-CONTROLS.md"],"claims":[{"id":"desktop-reader","type":"decision","status":"active","evidence":["docs/DESKTOP-CONTROLS.md"]}]}
---

# Desktop pauses the current local clip rather than synthesizing it again

Use the existing Kokoro helper and Desktop player. A short phrase may
produce several WAV files; each last block ends one clip. Read the
current shared switch directly and give paused state priority over
muted preview stop. Otherwise the next footer click discards the clip.
The isolated Desktop test paused and resumed Velvet with one synthesis
response and kept the selected voice and switch across restart.
