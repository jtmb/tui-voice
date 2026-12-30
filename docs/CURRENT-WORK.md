# Desktop Live Voice — current work

## 2026-12-30 — Buttons in the stock app, so OpenCode can update (card `my9mvele-2-hm8lg5`)

The patched Desktop of 2026-12-21 is not signed by OpenCode's makers, and OpenCode turns updates off for such a build
("Updates unavailable"). Voice now draws both buttons through OpenCode's own `composer.toolbar` slot, so the signed app
is enough. The waveform still shares one place with Send and Stop, and its bars still move during a call.
Lost with the patches: the orb follows the message box. `tools/install_desktop_build.ps1 -Restore` puts the signed stock app back; `-Install` refuses unless `-WithoutUpdates` is given.
Evidence: `docs/planning/evidence/stock-buttons-20261230/`. Not proved: a real spoken call; no microphone was used.

## 2026-12-21 — Buttons back in the message box on Desktop 2.6.6 (card `mxy5d7st-v-fakd80`)

The microphone and blue Live buttons come from `native/desktop-*.patch`, which had only ever been in disposable 2.6.4
test builds. The patches now fit 2.6.6, and a build with them is installed on the owner's PC in place of the stock app
(stock backup in `%LOCALAPPDATA%\tui-voice\desktop-stock`). `tools/build_desktop.ps1` and
`tools/install_desktop_build.ps1` repeat it after an OpenCode update, which installs stock files again. The Voice design
is unchanged. Evidence: repository-root `docs/planning/evidence/vf-voice-desktop-266-20261221/`.
Not proved: a real spoken Live call; the owner's microphone was not used.

## 2026-12-20 — Desktop 2.6.5 stock-app activation (card `mxvqfw3d-k-d9p6d1`)

Voice now loads in the running stock OpenCode Desktop 2.6.5 app. The package
`"."` entry is `src/index.ts`, a server plugin id `tui-voice` registering RPC
`tui-voice.desktop` (`request`, `status`); `./gui-experimental` points to the
Psychoscript manifest `gui/plugin.toml` (contract 1.21, entry `init.js`).
The window calls `Server.RpcAsync("tui-voice.desktop", "request", ...)` and
unwraps `{status, body}`; the legacy `dist/gui-experimental.cjs` Vite/Solid
bundle and its build have been removed (2026-12-21, card 12.5 DoD 1;
evidence at repository-root
`docs/planning/evidence/vf-12-5-remaining-2-6-20261218/dod1-tui-voice-gui.log`).
Channel requests require a per-process token from
the loopback-only broker in `src/desktop_auth.ts` (`status` reports the
ephemeral `desktopPort`); the window fetches it with `Http.FetchAsync` and
falls back to the native `/api/voice-desktop` route when the RPC route is
absent. The shared runtime is process-wide (`src/desktop_runtime.ts`), Live
uses the plugin context in `src/native_live_ctx.ts` (confirming idle from
session `time.busy`/`time.idle` when `session.active` is absent), and the
release is loaded only after `receipt.sha256` pins `release.json` and every
file hash (`src/voice_release.ts`). `tools/install_desktop_release.py`
verifies safe names/links and installs the release idempotently to
`%LOCALAPPDATA%\tui-voice\release`, copying generated `gui/release.js`.

Activation evidence (2026-12-20):
[desktop-265-activation.log](planning/evidence/rust-pwa/desktop-265-activation.log)
and [vision review](planning/evidence/rust-pwa/desktop-265-vision.md). The
live service (opencode-cli PID 23364) listed `tui-voice` as active with
`server`, `tui` and `gui` features; RPC `status` returned `ready:true`,
`releaseReady:true`, `pythonReady:true`, `helperReady:true`, `live:true` and
`desktopPort`; a request without the loopback token returned 403
`desktop-auth`; the broker refused `Origin` and `Sec-Fetch-Site` requests and
with the loopback token `request` returned `capabilities` `{live:true}` and
`clones` `{"clones":[]}`. After **View → Reload**, the Settings sidebar showed
the **Voice** page with local voice, read-aloud, clones (empty state loaded
through the token-authorized RPC), **Unload voice models when idle**,
**Unload now**, Live rows and the four shortcuts. The clean release built
from commit `585aa3f8` is `voice-release-wjggiird` (`working_tree_modified:
false`, receipt `59ce4144a48c129debde4a484cd2c101e9a0401529e3cff08ef35add5f98e730`);
the installed `gui/init.js` and `gui/release.js` match the plugin source.

Stated limits on stock Desktop 2.6.5: the inline composer microphone and
waveform buttons, reserved Live space and composer-anchored orb placement
come from `native/desktop-composer.patch`, which the stock app does not
include; shortcuts, message-menu actions, overlay contribution, commands
and Settings load without them. The plugin server context exposes
`session.get/prompt/instructions`, `provider.get`, `model.list` and
`event.subscribe`, but not `session.active`, `session.inbox` or
`session.message`; Live confirms idle from the session's own
`time.busy`/`time.idle` markers (busy or unreadable refuses dispatch),
event delivery drives completion, and pending cancellation/history
confirmation return `"unknown"` (the window can warn "Check the original
chat"). Light-theme, error/loading, narrow-width, live message-menu and
active-Live overlay vision were not captured in the owner's window; physical
microphone, speaker and end-to-end Live use were not exercised.

**2026-12-19.** Desktop Voice Settings (`gui/init.js`) now offers an
auto-unload setting after 5, 10, 15, 30 or 60 minutes, or Off (never
auto-unload), and an **Unload now** button. Both go through the local
`/api/voice-desktop` channel (`src/desktop_channel.ts`, `src/voice_workers.ts`)
to the Python helper's warm ASR and TTS workers; active capture, playback
or preview refuses an unload instead of breaking speech. The TUI settings
dialog has the same choices and an immediate unload row. Card
`mxv444f8-8-gnp5o5`; automated evidence is in
[voice model unloading](planning/evidence/rust-pwa/voice-model-unloading.log).
The updated Settings rows were reviewed in the isolated Desktop 2.6.4
renders ([checklist](planning/evidence/rust-pwa/settings-review.md)).
Physical audio and shared installation remain unclaimed.

**2026-12-19.** Desktop only. The [current contract](VOICE-PWA.md)
replaces the earlier panel and mobile work below. The development build
uses the existing composer, a private audio document, the Live overlay
and native Voice Settings. [Installation](NATIVE-INSTALL.md) is isolated;
no shared server or Desktop installation is claimed. See the
[scrolling checks](planning/evidence/rust-pwa/scroll-review.md),
[shortcut checks](planning/evidence/rust-pwa/shortcut-review.md) and
[server history](planning/evidence/rust-pwa/history-server.md).
The authorized visible real-click test on disposable Desktop 2.6.4
verified unassisted Windows foreground return and pop-out dismissal
([evidence](planning/evidence/rust-pwa/windows-return.md)); earlier virtual
and synthetic-input attempts did not. Physical devices and shared
installation are still not claimed.

## Earlier development notes (not installation instructions)

`tools/build_voice.py` also produces a staged `gui/` Psychoscript panel
with the same WASM, generated JavaScript and styles as the web app.
`gui/init.js` is the source, not a standalone installation. The 2026-12-20
activation entry above supersedes the earlier pending-host note: the
Psychoscript GUI and server RPC are loaded in stock Desktop 2.6.5 with the
limits recorded there. The staged [Desktop channel](DESKTOP-VOICE-CHANNEL.md)
has been tested through simulated Desktop services and the isolated native
listener.

The paired HTTPS voice picker now requests a fixed sample through the
existing `say --browser-audio` helper. The preview is bounded to one
active synthesis and 1 MiB of helper output. Stop cancels client playback;
server work ends on completion, grant revocation or the 60-second limit.
This picker is separate from streamed Live reply playback. The isolated
Live test consumed speech chunks while capture continued; see
`planning/evidence/rust-pwa/stream-final.log`. It did not measure physical
speaker output.

Latest development build: see [Rust and browser evidence](planning/evidence/rust-pwa/development.md).
The storage shortfall and missing source checkout described in early notes
are superseded. The isolated native checkout is for testing only; remove it
after integration. No shared install, tunnel or phone result is claimed.

2026-12-18 UTC: owner allowed **one** isolated clone of official OpenCode
v2.6.3 (commit `af61279cc079a90a911258eea4d20790a4ad2ac7`) after storage
admission, inside accounted scratch. Remove after testing. No shared
installation or restart. This is not general cloning permission.
Owner also authorized the main session to clear only verified npm, Bun
package and Node compile caches after checking for active installs, not
user files, packages, configuration or active jobs. Dispatch
`voice-cache-consent-20261218` sent to `ses_<redacted>`.

Epic `mxs8y363-0-vmnf48`; binding plan `~/.opencode/plan/tui-voice-rust-pwa.md`.
See [owner decisions](VOICE-PWA.md) and [target host inspection](planning/evidence/rust-pwa/3-backend/host-contract.md).

The browser adapter uses private pipes only. The Rust protocol validates
version, run/turn, owner, sequence and size before passing the final two
length bytes and signed 16-bit little-endian mono samples to the helper.
`dictate` and `listen` accept `--browser-pcm` at 16 kHz: unsigned big-endian
two-byte length, 2–3200 even bytes, zero for an intentional drain. Unexpected
EOF cancels rather than finalizing. The bridge must close the helper on loss
of ownership and discard outstanding responses. No PC microphone fallback.

`say --browser-audio` returns ordered JSON audio events on a private pipe.
Each carries at most 24 KiB decoded WAV bytes, a byte offset, chunk and
optional phrase index, duration and last-block flag. Never forward this pipe
to logs or a shared event channel. The helper reports `played: false`; only
the originating player can acknowledge actual playback.

This is an internal adapter contract, not a published web endpoint. Rust
compilation, actual model and device integration, installation and final
acceptance are outstanding. Do not infer runtime support from fixture tests.

The Rust bridge filter takes supervisor-assigned decimal run and turn as
arguments. Its private stdin carries a two-byte big-endian packet length,
then protocol v1 (one byte), run, turn and sequence (three big-endian u64s),
then the helper frame described above. A zero outer length is exclusively
a supervisor drain command, not an accepted browser packet. The supervisor
must authenticate before creating the pipe and never multiplex clients.
The web capture encoder integrates mono Float32 input to 16 kHz, producing
20 ms frames and preserving the final partial frame on explicit stop.
Neither crate currently establishes a network connection.

`src/voice_grants.ts` issues in-memory Voice grants only for the trusted
host pairing adapter. It requires a verified principal and exact HTTPS
origin on every operation. Expiry, host teardown and revocation cancel
capture; an explicit finish is the only drain. A pending or failed close
retains the reservation. `src/browser_pipe.ts` connects the private Rust
filter to the existing speech helper with hidden child processes. Bind
these adapters to a verified native principal before exposing any action.
The tests simulate that principal; they do not prove tunnel authentication.

The Rust web source has onboarding, a disconnected editor and a picker
using the original catalog. Only the intro flag and local preferred voice
ID use browser storage. Drafts are transient. There is not yet a connected
session, real preview or verified installed app.

`rust/web/install` contains the relative manifest and browser media adapter.
Regenerate icons with the detected Python and `tools/voice_icons.py`.
The worker handles only navigation to the exact app directory on network
failure, never an authentication refusal. Its disconnected page is embedded
in the worker; no private response is cached. The media adapter stops late
permission grants and interrupted playback.

`install/capture.mjs` accepts the WASM `VoiceEncoder` class and one admitted
channel. It serializes at most ten outstanding frames, cancels rather than
replaying on failure and flushes the encoder only on explicit finish.
`src/browser_conversation.ts` adapts helper events to the existing draft
functions or an already pinned Live controller. Reuse the same adapter
across capture restarts to keep helper turn IDs distinct. Tests substitute
the encoder and helper; real WASM and installed host verification remain open.

The Rust editor exposes Dictate, Finish and Cancel through `install/draft.mjs`.
The host must provide a private `connectDraft` adapter or advertise
`<meta name="voice-channel" content="native-v1">` only on an authenticated
mount serving `src/draft_route.ts` under `channel/`. The stock shell leaves
dictation disabled. The route requires native pairing, exact HTTPS origin,
request-site enforcement and a 3227-byte transport limit before dispatch.
The client run key is correlation only, never authorization. No new listener
or tunnel is created. The earlier synthetic identity test was followed by
an isolated native server installation and rollback (`b5-native.log`).
That does not install Voice into the shared server. Mobile rollout is cancelled.
