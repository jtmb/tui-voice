---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-rust-check","title":"Both WASM checks","kind":"decision","updated":"2026-12-18","verified":"2026-12-18","tags":["rust","voice"],"sources":["tools/check.mjs","tools/check_rust.py","tools/build_voice.py"],"claims":[{"id":"voice-rust-check","type":"decision","status":"active","evidence":["tools/check.mjs","tools/check_rust.py","tools/build_voice.py"]}]}
---

# Rust check coverage

The ordinary Node orb suite uses the historical comparator when the generated module is absent. Run both real module builders and their regressions in npm run check alongside the existing Node and Python suites. Fail on a missing toolchain rather than counting the comparator as Rust proof. Keep the offline target disposable and separate from the release target.
