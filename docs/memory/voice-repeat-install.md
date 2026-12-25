---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-repeat-install","title":"Repeat install verifies","kind":"observation","updated":"2026-12-18","verified":"2026-12-18","tags":["native","voice"],"sources":["tools/install_native.py","tools/native_check.py","docs/planning/evidence/rust-pwa/repeat-final.log"],"claims":[{"id":"voice-repeat-install","type":"observation","status":"active","evidence":["tools/install_native.py","tools/native_check.py","docs/planning/evidence/rust-pwa/repeat-final.log"]}]}
---

# Repeat installation

The original overwrite guard refused even an identical second check. Verify the recorded server and runtime hashes, requested release and freshly bundled runtime before accepting a no-op. A changed receipt requires rollback, never overwrite. The isolated repeat probe compares contents and modification times and checks rollback against the original server files.
