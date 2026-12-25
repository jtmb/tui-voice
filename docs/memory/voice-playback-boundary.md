---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-playback-boundary","title":"Playback boundary in Rust","kind":"decision","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice"],"sources":["rust/bridge/src/playback.rs","src/playback_boundary.ts","src/desktop_channel.ts","gui/init.js","tools/playback_regression.mjs"],"claims":[{"id":"voice-playback-boundary","type":"decision","status":"active","evidence":["rust/bridge/src/playback.rs","src/playback_boundary.ts","tools/playback_regression.mjs"]}]}
---

# Playback selection

Keep selection in the server-only Rust module verified by the release receipt, not in the view. Its UTF-16 length must preserve the previous greedy whitespace rule and 60-code-point fallback. A 120-unit lookahead covers 60 surrogate pairs. Require the current reader key and discard late results before synthesis. Build-time comparisons check the old selector and interrupted Desktop requests without a speaker.
