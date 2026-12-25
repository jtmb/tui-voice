---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"desktop-live-pinned-chat","title":"Live pins chat and model","tags":["voice","live-conversation","desktop","routing","decision"],"kind":"decision","updated":"2026-12-21","verified":"2026-12-21","sources":["rules.md","src/native_live_ctx.ts","src/desktop_channel.ts","opencode_live.ts","live_controller.ts","live_mode.ts","tests/desktop_plugin.test.mjs","tests/desktop_channel.test.mjs"],"origin":"user-instruction","claims":[{"id":"desktop-live-origin-pin","type":"decision","evidence":["rules.md","src/native_live_ctx.ts","opencode_live.ts","tests/desktop_plugin.test.mjs"]},{"id":"live-off-never-interrupts-model","type":"decision","evidence":["rules.md","live_controller.ts","live_mode.ts","src/desktop_channel.ts"]}]}
---
# Desktop Live stays pinned to its original chat, tab, connection and model

**Owner decision (2026-12-06, card mxb1ygi8-g-dklo5g):** keep Live in the same Desktop window, bound to the exact chat where it was turned on, its server, original tab, original connection and selected model as readable in that chat. A session ID alone does not identify a chat across servers, and a same-ID server replacement is not the original connection. A caption or speech turn must never follow the current route into another chat.

While the original tab remains available, Live may continue in the background; the window offers status and a return-to-chat action. Live keeps using the original chat's model and does not write a model change to force a match; before a background send it must read and verify the original chat's committed model and configuration. A route, connection, tab, model or provider/configuration change can stop Live; speech that was not admitted stays in the original chat's draft. These checks do not eliminate every concurrent host-side race.

Turning Live Off closes its capture and playback, restores unsent words to the draft, and may cancel only Live's own still-pending message. It never interrupts the chat's model execution; use the chat's Stop control for that.

Evidence: `src/native_live_ctx.ts`, `src/desktop_channel.ts`, `opencode_live.ts`, `live_controller.ts`, `live_mode.ts`, `tests/desktop_plugin.test.mjs`, `tests/desktop_channel.test.mjs`. Owner decision and source-level behavior, not proof of the final shared install.
