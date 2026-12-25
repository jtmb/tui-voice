---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-cloud-rate","title":"Live cloud drift rate","kind":"decision","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice"],"sources":["rust/web/src/cloud.rs","gui/orb.mjs","tools/build_voice.py","tests/desktop_orb.test.mjs","docs/planning/evidence/rust-pwa/orb-reference.md"],"claims":[{"id":"voice-cloud-rate","type":"decision","status":"active","evidence":["rust/web/src/cloud.rs","gui/orb.mjs","tools/build_voice.py","tests/desktop_orb.test.mjs","docs/planning/evidence/rust-pwa/orb-reference.md"]}]}
---

# Live cloud drift is slower than the recorded reference

The owner found the original motion too fast. Advance the texture at
72% of the original pace, not the microphone, speech or breathing clock.
The rendered coverage test compares both rates; the audio timing test
guards against delaying the reply swell when the drift changes.

The main and floating canvases use separate Rust WASM instances for motion and pixel rendering. Keep the browser adapter limited to canvas, timing and level input. Only the build-time tests against the generated module prove Rust behavior; default Node tests exercise the historical comparator.
