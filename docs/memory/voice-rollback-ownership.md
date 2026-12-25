---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-rollback-ownership","title":"Rollback ownership check","kind":"decision","updated":"2026-12-19","verified":"2026-12-19","tags":["native","voice"],"sources":["tools/install_native.py","tools/native_check.py","tests/test_native_rollback.py"],"claims":[{"id":"voice-rollback-ownership","type":"decision","status":"active","evidence":["tools/install_native.py","tools/native_check.py","tests/test_native_rollback.py"]}]}
---

# Native rollback ownership

File hashes alone missed unowned empty directories that recursive removal would delete. Only parents of recorded runtime files belong to the installation. Reject extra entries and links before reversing the server patch. The native rehearsal compares hashes and modification times across repeat installation and refused rollback.
