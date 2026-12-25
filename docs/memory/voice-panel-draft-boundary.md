---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-panel-draft-boundary","title":"Drafts use window channel","kind":"decision","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice"],"sources":["docs/DESKTOP-VOICE-CHANNEL.md"],"claims":[{"id":"desktop-private-run","type":"decision","status":"active","evidence":["docs/DESKTOP-VOICE-CHANNEL.md"]},{"id":"desktop-audio-batching","type":"decision","status":"active","evidence":["docs/DESKTOP-VOICE-CHANNEL.md"]}]}
---

# Desktop Voice drafts use the native window channel

Keep the private run handle in the window half, not the document. The
local Desktop request service authenticates the fixed draft route; phone
cookies cannot authorize it. Use the inline display URL about:srcdoc,
not the underlying browser tab's about:blank.

Paced synthetic input outran the real Desktop bridge at 20 ms per request.
Batch 100 ms in the Desktop encoder, preserve the partial tail and keep
the queue bounded. Web framing stays at 20 ms. The isolated Desktop test
with the real native listener recognized all nine words after batching;
stdin injection would not have exercised that failure.
