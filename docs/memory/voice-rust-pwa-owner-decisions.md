---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-rust-pwa-owner-decisions","title":"Rust PWA owner decisions","tags":["voice","pwa","iphone","rust","tunnel","desktop","audio"],"kind":"decision","updated":"2026-12-19","verified":"2026-12-19","sources":["docs/VOICE-PWA.md"],"origin":"user-instruction","claims":[{"id":"pc-backend-iphone-client","type":"decision","status":"superseded","evidence":["docs/VOICE-PWA.md"],"supersededBy":"voice-desktop-scope-cancelled#voice-desktop-scope-cancelled"},{"id":"paired-phone-audio-exception","type":"decision","status":"superseded","evidence":["docs/VOICE-PWA.md"],"supersededBy":"voice-desktop-scope-cancelled#voice-desktop-scope-cancelled"},{"id":"rust-ui-and-bridge-boundary","type":"decision","status":"active","evidence":["docs/VOICE-PWA.md"]},{"id":"honest-parity-original-visuals","type":"decision","status":"active","evidence":["docs/VOICE-PWA.md"]},{"id":"home-and-away-pc-awake","type":"decision","status":"superseded","evidence":["docs/VOICE-PWA.md"],"supersededBy":"voice-desktop-scope-cancelled#voice-desktop-scope-cancelled"},{"id":"desktop-voice-side-panel","type":"decision","status":"superseded","evidence":["docs/VOICE-PWA.md"],"supersededBy":"voice-desktop-scope-cancelled#voice-desktop-scope-cancelled"},{"id":"existing-opencode-tunnel-only","type":"decision","status":"superseded","evidence":["docs/VOICE-PWA.md"],"supersededBy":"voice-desktop-scope-cancelled#voice-desktop-scope-cancelled"},{"id":"conditional-native-hosting-extension","type":"decision","status":"active","evidence":["docs/VOICE-PWA.md"]}]}
---

> **Superseded in part (2026-12-18 owner scope correction).**
> Mobile/iPhone installation, phone pairing, home-and-away checks,
> tunnel rollout and the Voice side panel are cancelled.
> See [Mobile, pairing, tunnel and side panel are cancelled for Desktop Live](voice-desktop-scope-cancelled.md)
> and `rules.md`. The remaining decisions (Rust boundary, honest
> original parity visuals, conditional native extension) still apply.

# Voice Rust PWA owner decisions

Design contract: `docs/VOICE-PWA.md`, for card `mxs8y363-0-vmnf48`. Binding plan: `~/.opencode/plan/tui-voice-rust-pwa.md`. These are the owner's eight question-tool choices in session `ses_<redacted>` (2026-12-18 UTC), recorded as decisions, not as implementation or product acceptance.

1. **PC backend.** Native OpenCode and the existing speech engines run on this PC. The iPhone is a browser client, not the native-server host.
2. **Narrow audio exception.** Encrypted audio between the paired iPhone and this PC is explicitly allowed. No cloud speech service, and no microphone audio sent to the conversation model. Existing local Desktop/TUI behavior stays local. Explain where audio is processed instead of claiming nothing leaves the phone.
3. **Rust boundary.** The new browser interface and native bridge are Rust. Existing Python speech engines and necessary JavaScript/TypeScript adapters remain, including reused conversation logic. Do not rewrite the native OpenCode server or claim the whole stack is Rust.
4. **Honest screenshot parity.** Same main controls and flows with custom visuals. No saved voice recordings; elapsed time and real usage/connection facts replace invented "minutes left". Use existing voices and OpenCode instructions, with no copied branding, voice names, artwork or marketing claims.
5. **Home and away.** Both are required, so this PC must stay awake and reachable.
6. **Desktop panel.** The same Rust web app is embedded in a Voice side panel. Existing Voice controls and native Settings remain available.
7. **Existing OpenCode tunnel.** Reuse it for away access. The proposed Tailscale route was declined: do not install a VPN, create a new tunnel account, open firewall/router ports, or silently choose another remote-access system.
8. **Conditional native extension.** If the target host lacks supported PWA hosting, Build may extend native OpenCode source with narrowly scoped authenticated Voice-app hosting. Preserve artifact isolation and existing security protections. This is not permission to install or restart the shared app, publish code, clone a repository, or change another card contrary to existing controls.

Later implementation lessons belong in separate notes; these decisions stay the authority until an owner decision supersedes them.
