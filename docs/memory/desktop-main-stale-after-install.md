---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"desktop-main-stale-after-install","title":"Reload window only","tags":["voice","desktop","live-conversation","install","defect"],"kind":"lesson","updated":"2026-12-21","verified":"2026-12-21","sources":["gui/init.js","src/desktop_channel.ts","tests/desktop_plugin.test.mjs","tests/desktop_overlay.test.mjs","docs/ARCHITECTURE.md"],"origin":"user-instruction","claims":[{"id":"main-stays-stale","type":"observation","scope":"Desktop 2.6 window and server halves","evidence":["docs/ARCHITECTURE.md"]},{"id":"live-handshake","type":"tested-lesson","scope":"Desktop 2.6 capability check before Live starts capture","evidence":["gui/init.js","src/desktop_channel.ts","tests/desktop_plugin.test.mjs","tests/desktop_overlay.test.mjs"]}]}
---

# Desktop: a plugin installed into a running app reloads the window, not the server half

**Defect at cause (owner report, 2026-12-05, Desktop 2.5):** Live showed "Live · listening" in the shared Desktop but nothing was sent. A bundle had been installed into the running app after its background (main) process had started, so the window ran new code while main kept its startup code, dropped the unknown `conversation` flag and ran plain dictation. That main-process split was removed with the 2.5 bundle on 2026-12-21; the same staleness can still leave the window and the plugin server half at different generations.

**Current Desktop 2.6 contract:**
- Before Live, the window asks the server half for `capabilities` and starts only when it answers `live: true` (`gui/init.js`); the answer comes from whether the plugin context can actually bind Live (`src/desktop_channel.ts`, `src/native_live_ctx.ts`).
- A changed manifest or GUI needs a server location reload plus a Desktop window reload (View → Reload) so the plugin host fetches `/api/plugin` again (`docs/ARCHITECTURE.md`).
- A false or absent capability answer refuses Live before capture; nothing is recorded.

**Evidence:** `tests/desktop_plugin.test.mjs` (withholds Live when the context cannot bind it, and carries the capability answer over the RPC), `tests/desktop_overlay.test.mjs` (the window sends `capabilities` before it starts Live).

**Reusable lesson:** any window-to-server contract needs a read-only capability check before capture, and freshness means asking the running half, never a disk or service artifact. An isolated Desktop starts fresh and cannot establish a final shared install's freshness.
