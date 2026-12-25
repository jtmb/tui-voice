---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-installed-host","title":"Opt-in native registration","kind":"decision","updated":"2026-12-18","verified":"2026-12-18","tags":["native","voice"],"sources":["native/runtime.ts","tools/install_native.py","native/installed.test.ts"],"claims":[{"id":"voice-installed-host","type":"decision","status":"active","evidence":["native/runtime.ts","tools/install_native.py","native/installed.test.ts"]}]}
---

# Native Voice registration is opt-in and bound to the installed receipt

The server must register Voice without a test factory. Use the native
listener's own loopback address and authentication, not the tunnel
authority, for steering. Pin the installed release receipt in the bundle.
Check a cold location's provider readiness before exercising Live; do
not replay a submission to work around delayed provider discovery.
