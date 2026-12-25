---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-speaker-assets","title":"Speaker glyphs in receipt","kind":"decision","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice"],"sources":["docs/DESKTOP-CONTROLS.md"],"claims":[{"id":"speaker-assets","type":"decision","status":"active","evidence":["docs/DESKTOP-CONTROLS.md"]}]}
---

# Ship footer speaker glyphs in the GUI receipt

The native footer uses plugin-local volume and volume-off SVGs. Keep their
relative icons directory in both the release hashes and isolated test copy.
The fixed width keeps the Settings target still when Mute becomes Resume.
