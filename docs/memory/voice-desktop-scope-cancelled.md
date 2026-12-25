---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-desktop-scope-cancelled","title":"Scope cancelled","kind":"decision","updated":"2026-12-19","verified":"2026-12-19","tags":["desktop","voice","scope"],"origin":"user-instruction","sources":["rules.md","docs/VOICE-PWA.md"],"claims":[{"id":"voice-desktop-scope-cancelled","type":"decision","status":"active","evidence":["rules.md","docs/VOICE-PWA.md"],"supersedes":["voice-rust-pwa-owner-decisions#pc-backend-iphone-client","voice-rust-pwa-owner-decisions#paired-phone-audio-exception","voice-rust-pwa-owner-decisions#home-and-away-pc-awake","voice-rust-pwa-owner-decisions#desktop-voice-side-panel","voice-rust-pwa-owner-decisions#existing-opencode-tunnel-only"]}]}
---

# Mobile, pairing, tunnel and side panel are cancelled for Desktop Live

Owner scope change 2026-12-18 (card `mxs8y363-0-vmnf48`): Desktop only.
Mobile and iPhone installation, phone pairing, tunnel rollout, home-and-away
checks and the earlier Voice side panel are cancelled, not passed or shipped.
The existing OpenCode Desktop chat is the app; while Live is on, only the
animated orb appears above the composer, with compact always-on-top controls
when Desktop loses focus. `rules.md` and `docs/VOICE-PWA.md` carry the
current correction. The narrow paired-phone audio exception, the PC awake /
reachable requirement and tunnel-only remote access no longer apply; all
remaining speech stays local to this PC and the selected chat model receives
only finalized text turns.
