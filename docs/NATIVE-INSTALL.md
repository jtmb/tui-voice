# Native Voice installation

The plugin installation below works on the stock app. The microphone and
Live buttons inside the message box need a patched Desktop build: see
[Buttons in the message box](#buttons-in-the-message-box-windows). The
source build instructions at the end are for the 2.6.3 server.

## Buttons in the message box (Windows)

OpenCode has no way for a plugin to add these buttons, so they come from
three small patches to OpenCode's own source: `native/desktop-composer.patch`,
`native/desktop-return.patch` and `native/desktop-reply.patch`. They fit
Desktop 2.6.6 (`bd15a6c20e7fc1af357e209f5627f184e644c40c`).

1. Build the version that is installed. This installs nothing:
   `powershell -NoProfile -File tools/build_desktop.ps1 -Work <empty folder>`.
   It needs git, rustup, the Visual Studio C++ build tools and about 25 GB,
   and takes 15 to 30 minutes.
2. Run the install command it prints. The installer refuses a build of
   another version, backs up the signed stock files to
   `%LOCALAPPDATA%\tui-voice\desktop-stock`, closes Desktop, swaps
   `opencode-desktop.exe` and `opencode-desktop.dll`, and starts it again.
   If Desktop does not stay open, the previous files go back. Chats run in
   OpenCode's separate service and keep running. Save open drafts first.
3. Check: `tools/install_desktop_build.ps1 -Status` prints
   `installed: voice 2.6.6`, and the message box shows the microphone and,
   when it is empty and idle, the blue Live button. [What each look means](DESKTOP-CONTROLS.md#what-the-two-buttons-show).

**Going back:** `tools/install_desktop_build.ps1 -Restore`, or reinstall
OpenCode.

**When OpenCode updates itself**, the update installs stock files, so the two
buttons disappear. Voice still works through its shortcuts and Settings page.
`-Status` then says `stock`. Repeat steps 1 and 2 for the new version. If a
patch no longer fits, the build stops and names it; refit it, never force it.
Setting `OPENCODE_DISABLE_AUTOUPDATE=1` keeps the buttons, but also stops
OpenCode's fixes and security updates, so it is not set by default.

**Limits.** The local build is not signed by OpenCode's makers. It uses the
`release-thin` profile without profile-guided optimisation, so it can be a
little slower than the stock app.

## OpenCode Desktop 2.6.5 plugin (current stock app)

The same steps apply to Desktop 2.6.6, the current version.

OpenCode Desktop 2.6.5 loads Voice as a global plugin without a native
server listener. Register the checkout once in the global
`opencode.jsonc` (or global `plugins/` discovery) and keep the local
speech stack installed with `setup_stack.py`.

- **Server half.** The package `"."` entry (`src/index.ts`, id `tui-voice`)
  registers RPC `tui-voice.desktop` with `request` and `status`. It owns
  the shared local channel, preview and warm-worker wrapper across every
  location (`src/desktop_runtime.ts`, `src/desktop_channel.ts`). Because
  the stock server exposes every registered RPC to any authenticated API
  caller, `request` requires a per-process token issued only by a
  loopback-only broker (`src/desktop_auth.ts`); a request without the
  token returns `{status: 403, body: {error: "desktop-auth"}}`. `status`
  has no side effects and reports the broker's ephemeral `desktopPort`.
- **Window half.** `"./gui-experimental"` points at the Psychoscript
  manifest `gui/plugin.toml` (contract 1.21, entry `init.js`; the
  `network` capability covers the loopback token fetch). The window calls
  `Server.RpcAsync("tui-voice.desktop", "status", ...)`, fetches the token
  from `http://127.0.0.1:<desktopPort>/voice-token` through `Http.FetchAsync`,
  and calls `Server.RpcAsync("tui-voice.desktop", "request", { body, token }, ...)`
  and unwraps `{status, body}`. The broker refuses requests with a browser
  `Origin` or `Sec-Fetch-Site` header and listens on loopback only, so a
  remote paired client cannot reach it; a local process running as the same
  OS user is outside this boundary (as with the native listener). When the
  RPC route is absent, the window falls back to the source build's
  `POST /api/voice-desktop` route through `Server.RequestAsync` and stays
  on that transport. `gui/composer-controls.js` is the loader's `.js` name
  for the shared toolbar selector.
- **Release.** Build once with `tools/build_voice.py` and install the
  verified release and generated window payload:

```text
<python> -B tools/artifact_env.py --rust --reserve-bytes 10000000000 -- <python> -B tools/build_voice.py
<python> -B tools/install_desktop_release.py "<run>/build/web-dist/voice-release-<id>"
```

`install_desktop_release.py` verifies `release.json` against every listed
file and the `desktop` map, refuses unsafe receipt paths, unexpected
files and symlinks or junctions, copies the release to the plugin data
directory (`<data home>/tui-voice/release`, `%LOCALAPPDATA%\tui-voice\release`
on Windows; `TUI_VOICE_RELEASE` overrides), writes `receipt.sha256`, and
copies the generated `gui/release.js` into the plugin `gui/` directory.
Repeating the install with the identical release succeeds; if the
destination holds a different or extra file, remove that verified directory
first. The server resolves Python and the helper through `TUI_VOICE_PYTHON`,
`TUI_VOICE_HELPER`, `voice_config.py --python`, and `TUI_VOICE_ORIGIN`
(default `https://voice.invalid`). Build from a clean committed tree so the
receipt records `working_tree_modified: false`.

After the server loads a changed package or manifest, reload the server
location (`opencode-cli reload` or `POST /api/location/reload`) and reload
the Desktop window with **OpenCode menu → View → Reload**. In the
2026-12-20 activation, a location reload refreshed the server plugin but
the already-running Desktop plugin host did not fetch the new GUI until
the window reloaded.

Verify, without a physical microphone:

- `opencode-cli api GET '/api/plugin?location[directory]=<dir>'` shows
  `tui-voice` with `features.server`, `features.tui`, `features.gui` true
  and `state.status: "active"`.
- `POST /api/rpc/tui-voice.desktop/status` with `{"input":{}}` returns
  `ready`, `releaseReady`, `pythonReady`, `helperReady`, `live` and an
  ephemeral `desktopPort`; `live` is false when the plugin context lacks any
  required API including `event.subscribe`.
- `POST /api/rpc/tui-voice.desktop/request` with only
  `{"input":{"body":"{\"op\":\"capabilities\"}"}}` returns the 403
  `desktop-auth` envelope. The local window adds the token from
  `GET http://127.0.0.1:<desktopPort>/voice-token`; a loopback local probe
  using that token receives `{"status":200,"body":{"live":true}}`, and
  `op:"clones"` returns the local clone list. The broker refuses requests
  carrying `Origin` or `Sec-Fetch-Site` headers.
- **Settings → Voice** in Desktop shows the Voice page (local voice,
  read-aloud, clones, idle unload, Unload now, Live) and loads clones through
  the RPC.

Stated limits on stock Desktop 2.6.5:

- The inline composer microphone and waveform buttons, the reserved Live
  space and composer-anchored orb placement come from
  `native/desktop-composer.patch` (see above). A stock install has the Settings page,
  commands and shortcuts (`Ctrl+Alt+V`, `Ctrl+Alt+L`, `Ctrl+Alt+M`,
  `Ctrl+Alt+S`), message-menu actions and the overlay contribution
  without those inline controls.
- The plugin server context exposes `session.get`, `session.prompt`,
  `session.instructions`, `provider.get`, `model.list` and
  `event.subscribe`, but not `session.active`, `session.inbox` or
  `session.message` in 2.6.5. Live preflight reads the session's own
  `time.busy`/`time.idle` markers when no active map exists (a working chat
  is allowed, an unreadable state refuses with a reason), and event delivery drives
  completion; pending cancellation and history confirmation still return
  `"unknown"`, so the window can warn "Check the original chat" instead of
  confirming. Live is withheld when `event.subscribe` is unavailable.
- Physical microphone, speaker and end-to-end Live use remain unclaimed
  by this installation.

## Source build (isolated development)

This installs source and runtime files, not a replacement Desktop binary.
Use an approved private OpenCode checkout at
`af61279cc079a90a911258eea4d20790a4ad2ac7` (2.6.3), Git, Python 3.12,
Bun 1.4.4 and a trusted release from `tools/build_voice.py` for this OS.
Check `git rev-parse HEAD` in that checkout and each runtime's `--version`.
Use the artifact guard in [STORAGE.md](STORAGE.md). Substitute the actual
Python launcher for `<python>`. Use absolute arguments and a new destination
outside the server checkout, with an existing parent. No shared installation
or restart is implied.

### Desktop source and server source are separate

The server installer does not change the Desktop executable. For Desktop use
`tools/build_desktop.ps1` as described in
[Buttons in the message box](#buttons-in-the-message-box-windows). The three
patches provide the composer slot, parent-window focus request and
per-message completion check.

Never distribute `desktop-offscreen-test.patch` or the disposable
snapshot runner's test hooks. [Testing](TESTING.md) describes guarded
offscreen verification. It does not install Desktop or establish
foreground activation for a shared installation; the separately
authorized visible real-click test verified it on disposable Desktop
2.6.4 ([evidence](planning/evidence/rust-pwa/windows-return.md)). The
server instructions below use their own revision and installation
receipt.

### Server installation

From the component directory, check before applying:

```text
<python> -B tools/install_native.py check --root "<checkout>" --dest "<destination>" --release "<release>" --bun "<bun>"
<python> -B tools/install_native.py apply --root "<checkout>" --dest "<destination>" --release "<release>" --bun "<bun>"
```

Expect `Voice native check OK` and `Voice native apply OK`. The installer
patches `packages/server/src/process.ts`, `handlers/server.ts` and
`handlers/location.ts`, adds
`voice-host.ts`, `voice-runtime.js` and `voice-runtime.d.ts` there, and
copies the verified web, bridge, server-only `playback.wasm` and GUI files into the destination with
package metadata and an installation receipt. It neither downloads nor
starts anything. Rebuild the server from this source using its own build
process. The installed package exposes the Desktop `./gui-experimental`
entry; use it once in the isolated plugin list, not alongside the old GUI.

Set these only for that server process:

- `TUI_VOICE_RELEASE`: absolute destination. Without it Voice stays off.
- `TUI_VOICE_ORIGIN`: for Desktop-only use, set `https://voice.invalid`
  as the private identity for Voice. This is not the listener address.
  Desktop requests use the authenticated local server. No tunnel, DNS
  entry or external connection is needed.
- `TUI_VOICE_PYTHON` and `TUI_VOICE_HELPER`: absolute existing speech stack
  interpreter and component `voice_helper.py` paths. Keep the original
  speech stack and its dependencies installed.

The server must listen on `127.0.0.1` or `::1`. The native startup code
uses its own bound port and server authorization for Live. Neither is a
browser setting. A missing or mismatched release disables Voice. The
receipt digest is built into the runtime; rebuild for a different release.

For disposable verification, obtain approval for one private checkout and
locked dependency downloads first. From the component use the `RUN` path
reported by the storage guard (see STORAGE.md), not the shell's own TEMP.
Stop if `RUN/tmp/voice-native-af61279c` already exists. Replace `<run>`
with that absolute run root. Use the configured speech interpreter.

```text
<python> -B tools/artifact_env.py --reserve-bytes 1500000000 -- git -c core.autocrlf=false -c core.symlinks=false clone --depth=1 --single-branch --branch v2.6.3 https://github.com/anomalyco/opencode.git "<run>/tmp/voice-native-af61279c"
git -C "<run>/tmp/voice-native-af61279c" rev-parse HEAD
<python> -B tools/artifact_env.py --rust --reserve-bytes 2000000000 -- <python> -B tools/build_voice.py
```

Require the exact revision above before building. Use only the new
`<run>/build/web-dist/voice-release-*` directory containing `release.json`;
pass its basename including `voice-release-` below. Leave the checkout
clean: the runner installs frozen dependencies with scripts disabled and
performs the install itself. On success or failure remove only this run's
checkout, release and newly created Rust target after processes exit.

For final backend verification, **replace** the build command above and
the individual installed test below with this single guarded run after
checking the revision. Start with no `build/rust-target` directory.
Use the verified Bun executable and configured local speech stack.

Resolve `voice_config.py --json` in the calling process **before**
starting `artifact_env.py`. Its build-only AppData is not the installed
speech directory. Pass the following absolute paths in the child
environment for the rehearsal; do not change global settings:

| Environment variable | JSON field |
| --- | --- |
| `TUI_VOICE_SERVICE` | `service` |
| `TUI_VOICE_VOICE_DIR` | `voice` |
| `TUI_VOICE_PYTHON` | `python` |
| `TUI_VOICE_ASR_PYTHON` | `asr_python` |
| `TUI_VOICE_TTS_PYTHON` | `tts_python` |

With `--speech` the runner rejects missing directories or interpreters
before building. A single interpreter is suitable for all three entries
only if it already has all three sets of speech dependencies.

```text
<python> -B tools/artifact_env.py --rust --reserve-bytes 10000000000 -- <python> -B tools/native_rehearsal.py "<bun>"
```

This builds once, runs `release-test` with the ownership fixture and
`installed-test` with the full unfiltered server suite, playback, lifecycle
and location reload. Require matching release names and receipt digests,
both exit codes zero and two clean rollbacks. Capture combined output.
The wrapper removes its release and Rust target even on failure. Remove
the disposable checkout and any private Bun download in the caller's
cleanup step. Do not start another guard while Bun's workspace links exist.

For speech acceptance append `--speech` after `"<bun>"`. This first runs
the packaged GUI assets in an in-process host with simulated devices
(not the Desktop executable) and then a paced interruption
run before ownership on the same release. A silent GUI test is a failure,
even at exit zero: require feedback, permission denial and disposal output.
Require all four exits and all three server rollbacks to succeed, two distinct spoken turns,
with admission, reader claim and synthesis times measured from the same
90-second stream deadline start,
an interrupted first reply, a complete second reply and zero private
files. This uses generated speech and a timed sink, not physical devices.

```text
<python> -B tools/artifact_env.py --rust --reserve-bytes 10000000000 -- <python> -B tools/native_check.py "<bun>" installed-test "<release-directory-name>"
```

This installs into a new path containing spaces, starts the native listener
without a factory override, exercises pairing, plugin discovery, model
checks and Live start/cancel without speech, runs native regressions and
typechecking, then rolls back. Expect exit 0 and `Voice source rollback OK`.
The test supplies a synthetic HTTPS authority and manually carries the
cookie. It does not verify a public tunnel, iPhone or packaged server.

An authenticated location reload stops Desktop capture and playback before
rebuilding the locations. New requests are unavailable until the last
overlapping reload finishes. Start Live again explicitly; old keys cannot
resume a call. Initial Live setup waits for provider discovery before
reading the model list, retrying only a missing provider (404) up to
20 times at 250 ms intervals within the existing eight-second read limit.
It never resends a prompt. `VOICE_TEST_LOCATION_RELOAD=1` runs this regression with
`installed-test` against its private listener only. The runner Python needs
`psutil` to verify the bridge and speech helper exit before recovery.

Set `VOICE_TEST_LIFECYCLE=1` for `installed-test` to collide two native
listeners on an ephemeral loopback port. The original reader must survive
the failed bind. Closing its scope must free that port for an immediate
restart, reject the old key and allow a fresh claim. Both successful
listeners must report shutdown. This tests listener ownership, not a
speech-worker crash or a Desktop restart.

Set `VOICE_TEST_HTTP_PLAYBACK=1` for `installed-test` to exercise the actual
loopback `/api/voice-desktop` listener with the offline speech fixture.
The test requires HTTP 403 for missing authentication, a paired cookie alone,
browser-origin requests and invalid or released reader keys. It checks the
authorized chunk boundary, non-silent 24 kHz WAV, no-store response and
duplicate suppression (409). No speaker or Desktop window is opened.

### Windows distribution check (retired)

The previous packaged Desktop test could expose a window. Its launcher
is disabled. Use the server-only check above without Desktop variables
and local `npm run check`. Neither proves the packaged GUI. For an already
minimized test instance see [background capture](TESTING.md#minimized-desktop-tests-only).

To undo a separate source installation, stop only the authorized isolated
instance, remove its Voice environment and plugin entry, then run:

```text
<python> -B tools/install_native.py rollback --root "<checkout>" --dest "<destination>"
```

Repeating check or apply against the same installation verifies the
recorded server and runtime files, the requested release, and a temporary
rebuild of the server bundle. Matching files are left untouched. A different
release requires rollback first. Do not remove or overwrite conflicting
files to force an upgrade.

Expect `Voice native rollback OK`. Rollback verifies recorded hashes and
refuses extra entries, including empty folders, symbolic links and junctions,
before reversing the patch and removing the generated files and destination.
Preserve local edits rather than forcing removal on a mismatch. Rebuild
from restored source if a binary was produced.
