---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"desktop-26-plugin-rpc","title":"Desktop 2.6 plugin RPC","kind":"tested-lesson","updated":"2026-12-23","verified":"2026-12-23","tags":["voice","desktop","plugin","rpc","psychoscript"],"sources":["src/index.ts","src/desktop_rpc.ts","src/desktop_auth.ts","src/native_live_ctx.ts","src/plugin_runtime.ts","gui/init.js","gui/composer-controls.js","tools/install_desktop_release.py"],"origin":"tested-lesson","claims":[{"id":"desktop-26-plugin-rpc-path","type":"tested-lesson","status":"active","evidence":["src/index.ts","src/desktop_rpc.ts","src/desktop_runtime.ts","src/voice_release.ts","gui/plugin.toml","gui/composer-controls.js","tools/install_desktop_release.py","src/plugin_runtime.ts"]},{"id":"desktop-26-rpc-auth-boundary","type":"decision","status":"active","evidence":["src/desktop_auth.ts","src/desktop_rpc.ts","gui/init.js","tests/desktop_plugin.test.mjs","tests/desktop_gui_transport.test.mjs","docs/NATIVE-INSTALL.md","docs/planning/evidence/rust-pwa/desktop-265-activation.log"]},{"id":"desktop-26-stock-host-limits","type":"observation","status":"active","evidence":["src/native_live_ctx.ts","gui/init.js","tests/desktop_plugin.test.mjs","docs/NATIVE-INSTALL.md","docs/planning/evidence/rust-pwa/desktop-265-activation.log","docs/planning/evidence/rust-pwa/desktop-265-vision.md","package.json","src/plugin_runtime.ts"]}]}
---

OpenCode Desktop 2.6 loads Voice through the Psychoscript window `gui/plugin.toml`, not the legacy Electron `dist/gui-experimental.cjs` GUI bundle, which is removed (2026-12-21). Voice loads as a Psychoscript window plus a server plugin half:
`package.json` exports `"."` -> `src/index.ts` (plugin id `tui-voice`,
registering RPC `tui-voice.desktop` methods `request` and `status`) and
`./gui-experimental` -> `gui/plugin.toml` (contract 1.21, `entry = "init.js"`,
capabilities embeds/network/server-write/windows). `src/desktop_runtime.ts`
keeps one process-wide channel, preview and worker runtime across locations;
the release loads only from `TUI_VOICE_RELEASE` or
`<data home>/tui-voice/release` after `receipt.sha256` pins `release.json` and
every file hash. `tools/install_desktop_release.py` verifies safe receipt
names, hashes, extra files and links/junctions, repeats an identical install,
and copies generated `gui/release.js` beside `init.js`. Psychoscript loads
`.js` files, so the shared selector is `gui/composer-controls.js`.

The stock server exposes registered plugin RPC to any authenticated API
caller, so `request` requires a per-process token issued only by the
loopback-only broker in `src/desktop_auth.ts` (it refuses requests carrying
`Origin` or `Sec-Fetch-Site`); without the token the envelope is 403
`desktop-auth`. `status` has no side effects and reports the broker's
ephemeral `desktopPort`. The window fetches the token with
`Http.FetchAsync`, sends `{body, token}` through
`Server.RpcAsync("tui-voice.desktop", "request", ..., options)` and unwraps
`{status, body}`, refreshing once on a 403. When the RPC route is absent the
window falls back to the native source build's `POST /api/voice-desktop`
route through `Server.RequestAsync` and stays on that transport.

After a package or manifest change, a server location reload alone did not
refresh the already-running Desktop plugin host. Reload the window
(`OpenCode menu -> View -> Reload`) so it refetches `/api/plugin` and loads
the new GUI; the 2026-12-20 activation verified the Voice settings page,
shortcuts, empty clone state and token-authorized RPC in stock 2.6.5 this
way.

Stock Desktop 2.6.5 limits (verified from the loaded plugin and live status):
the inline composer microphone/waveform buttons, reserved Live space and
composer-anchored orb placement depend on `native/desktop-composer.patch`,
which the stock app does not include; commands/shortcuts (`Ctrl+Alt+V`,
`Ctrl+Alt+L`, `Ctrl+Alt+M`, `Ctrl+Alt+S`), message-menu actions, overlay
contribution and Settings load without it. The plugin server context exposes
`session.get/prompt/instructions`, `provider.get`, `model.list` and
`event.subscribe`, but not `session.active`, `session.inbox` or
`session.message`: Live reads whether the chat works from session
`time.busy`/`time.idle` (a working chat is allowed since 2026-12-23, an
unreadable state refuses with a reason; see voice-live-in-a-working-chat),
event delivery drives completion, and
only a genuine missing-message response counts as absent history; pending
cancellation and history confirmation still return `"unknown"` and may warn
"Check the original chat". Live is withheld when required APIs including
`event.subscribe` are unavailable. Physical microphone, speaker,
light-theme/error/narrow vision and end-to-end Live remain unclaimed.
