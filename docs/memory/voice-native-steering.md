---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-native-steering","title":"Check idle before dispatch","kind":"decision","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice"],"sources":["src/native_live.ts","opencode_live.ts","tests/desktop_channel.test.mjs"],"claims":[{"id":"native-steering","type":"decision","status":"active","evidence":["src/native_live.ts","opencode_live.ts","tests/desktop_channel.test.mjs"]}]}
---

# Native Live checks idle before dispatch, not after admission starts

Use the existing steering adapter with a host-owned local transport.
Verify the committed model without switching it. Refresh native active
sessions before dispatch: checking inside the prompt call misclassified
a busy refusal as uncertain admission. End aborts preflight, not an
already dispatched request. Separate checks are not atomic admission.
