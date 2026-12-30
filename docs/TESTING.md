# Testing

**Minimized Desktop tests only.** See [the mandatory safeguards](#minimized-desktop-tests-only)
before using any native fixture below.

## Desktop call feedback

`npm run check` runs `node tools/panel_smoke.cjs` against a source-only
fixture release. It checks the synthetic receipt, loads the packaged `gui/`
Psychoscript window through the host stub, imports the audio and capture
modules from the generated document and uses simulated audio devices. Expect
a rising tone before the mic opens, a Live acknowledgement only after
connection, a muted track and its recovery, then one falling tone after the
track stops, even with duplicate End messages. No speaker or microphone is
opened and no release is built or installed. The same script still accepts
`node tools/panel_smoke.cjs <private-release-directory>` inside the guarded
build environment for a real release rehearsal.
`node --test tests/desktop_feedback.test.mjs` also covers a driver
that never resolves close, missing output, navigation and early End.

**Desktop voice model unloading:** the Desktop 2.6 Settings page,
desktop channel and worker wrapper are covered by
`node --test tests/desktop_overlay.test.mjs tests/desktop_channel.test.mjs
tests/voice_workers.test.mjs`. The tests check all six choices (5, 10, 15,
30, 60 and Off), saved store values across reopen and unchanged values
after a failed request, save or unavailable server, seconds passed to
`warm --set-idle`, 0 for Off, save/apply failures, immediate unload
outcomes, busy refusal during capture or playback and invalid input. The TUI
unload guard and outcomes are covered by `tests/voice_unload.test.mjs` and
its option list and labels by `tests/voice_idle.test.mjs`. Python
`tests/test_model_loading.py` covers the helper's saved idle limit,
in-place worker updates, Off (zero means never unload) and workers that
restart with the new limit. No physical audio device or model call is
used.

**Desktop 2.6.5 plugin activation:**
`node --test tests/desktop_plugin.test.mjs tests/desktop_gui_transport.test.mjs`
covers receipt-pinned release loading, plugin runtime resolution, the
loopback token broker and `tui-voice.desktop` RPC boundary and status,
withholding Live when the context cannot bind it, the GUI's token fetch,
rejected-token refresh and native `/api/voice-desktop` fallback,
per-request Live binding, stock 2.6.5 session-timestamp idle confirmation,
event-driven completion, read-failure versus 404 history handling and
busy/model refusal. Python `tests/test_install_desktop_release.py` covers
the installer's idempotent repeat and refusal of tampered, extra, unsafe,
linked and mismatched releases. The packaged GUI smoke `tools/panel_smoke.cjs`
runs in `npm run check` against a source-only fixture and in the private
release rehearsal; `tools/panel_document.mjs` remains for the native
`voice-host` check. Live activation evidence (settings
page, RPC status/request and plugin list) is in
`docs/planning/evidence/rust-pwa/desktop-265-activation.log`; physical
microphone, speaker and end-to-end Live checks are not claimed by these
tests.

## The Desktop buttons, from press to words

Three checks cover the path that was dead until 2026-12-22. None opens a
microphone or shows a window.

- `node --test tests/desktop_helper_capture.test.mjs tests/helper_pipe.test.mjs`
  presses the buttons in the host stub, with a page that never answers and
  with no page at all, against the real server channel. Part of `npm run check`.
- `VOICE_OFFSCREEN_EXE=<opencode-desktop.exe, 2.6.6 or newer> node tests/button-press.mjs <out dir> <state>[:light] ...`
  (Windows) clicks the real buttons of the real app off-screen and fails
  unless the drawn window matches. States: idle, recording, drafted, live,
  muted, ended, device, unready, opening, writing, starting, stopping,
  thinking, speaking, hover-mic, press-mic, focus-mic, hover-live, press-live,
  focus-live, working, working-live, and for words while speaking
  writes (message box), says, says-long and sends (beside the orb). A state that is compared
  with another (press-mic with hover-mic, for example) needs that one earlier
  in the same run. It also draws each button twice, a moment apart: a spinner must
  turn, and with `VOICE_REDUCED=1`
  nothing may move. The microphone must stand beside Send, and the waveform must cover Send
  completely or not be there at all (`attached` checks a note without words). The tabs above the message box must keep their distance
  during a call. `VOICE_SIZE=560x800` draws a narrow window. The
  two working states show a busy agent with its own tab. Only the answers of the server half are made up. `tests/settings-appearance.mjs` draws the same buttons for each
  phase in both themes (its `box…` states). The orb shows as a test pattern, because the off-screen renderer has no
  browser engine. This check catches what the stub cannot, such as a layout
  property the app rejects.
- `node tools/helper_capture_smoke.mjs` runs the real channel, helper, ffmpeg
  and speech engine with a spoken file in place of the microphone. Expect the
  exact sentence from dictation and from Live, with its first words shown
  while it is still being spoken, then mute, unmute and end. It
  needs the installed speech stack, so it is not part of `npm run check`.

Not covered: the owner's own microphone in the running app.

## Desktop 2.6.6 composer snapshots

From this component on Windows, use the guarded Python 3.12 environment,
Git and the installed Rust 1.99.1 MSVC toolchain. Run this separately
from the native server rehearsal. Bun's temporary dependency links can
invalidate the final storage inventory even when every render succeeds.
Wait for checkout cleanup before starting the next guarded command:

```text
<python> -B tools/artifact_env.py --reserve-bytes 18000000000 -- <python> -B -u tools/desktop_snap.py
```

The runner fetches the pinned Desktop source and locked dependencies,
builds offline, and uses a disposable binary restricted to headless
snapshots. It deletes the checkout, dependencies, profiles and build on
exit. Never ship the offscreen-test patch. Inspect the `exclusive-*.png`
images in `docs/planning/evidence/rust-pwa/`, not just the exit code.
Expect a single mic and one right-hand action in both themes. With and
without an active call, check the empty composer, a draft and a busy
chat. Send and Stop always take precedence over the blue waveform.
Inspect alignment, contrast, clipping and any duplicate actions.

The build and installer scripts for the real app have their own checks:
`node --test tests/install_desktop_build.test.mjs` runs the installer on made-up
app folders (backup, swap, restore, wrong version, failed start, unknown app), and
`tools/build_desktop.ps1 -Work <folder> -SourceOnly` proves the patches still fit.

Set `VOICE_SNAP_FEEDBACK=1` for a separate twelve-image run or `all`
to include both sets in one build. The private
copy of the overlay receives synthetic listening, thinking, speaking,
paused, muted and failure states in both themes. Check native type,
alignment, contrast, unobstructed Stop without a waveform, and recovery text with
Dismiss. Only Listening should show that label. The headless renderer
reserves the webview's space with an empty box; these shots cannot prove
cloud painting, device activity, event transitions or window focus.

`tests/settings-appearance.mjs` captures the Voice Settings page off-screen on the
pinned Desktop 2.6.6 build (Windows only, `VOICE_OFFSCREEN_EXE`) for the visual
review: states guide, populated, clone, confirm, browsing, empty, error, narrow,
lower (scrolled) and live (Live on, with a stand-in Live entry because the real one
is owned by an embed that cannot run off-screen), each in dark or light
(`<state>:light`). A private copy of
`gui/` gets made-up Server and Http answers and a scratch profile per capture; no
window is shown and no microphone or audio device is used. Each capture fails
unless the drawn tree holds the state's expected text.
`tests/settings_page_look.test.mjs` pins the page's sections, its one contrast
button, neutral (never ghost) buttons, rows that do not repeat their section or
button, and no End Live while Live is off. `tests/desktop_overlay.test.mjs` "Voice
Settings draws End Live only while Live is on" starts Live through the window
messages, presses End Live and checks that Live ends.

`VOICE_SNAP_FEEDBACK=settings` opens the native Voice Settings page
in private snapshots with a synthetic connection and clock. Inspect Off,
opening, running, muted and disconnected states in both themes. The
clock fixture reads 12:34. Also check the first-use guide and picker
with the packaged catalog, including Previous, Next, Done and Preview.
The separate tests in `composer_controls.test.mjs`
and `desktop_overlay.test.mjs` check time accumulation, pause and reset,
capture acknowledgement and the absence of invented model usage.

`VOICE_SNAP_FEEDBACK=menu` opens the native drawn message menu on a
completed assistant message in Desktop's synthetic streaming scene.
`Server.IsLocal()` requires `Source::Live`, which the built-in story
does not have. The unchanged nonlocal control must show the native
Copy message item but no Voice actions. The positive layout fixture
supplies a local `Server.IsLocal()` stand-in only inside the menu
callback. It keeps the native menu, session, message and completion
checks. This proves layout, not connection to a running local server.
Check the sharing, read-aloud and private rating labels in both themes.
The disposable poll hook dispatches the native private rating handler
twice across separate profiles: once with the selected message text
and once with deliberately stale text. Only the former should offer
Remove rating; the latter must show a refusal. A separate simulated
player supplies the active reading state for the Stop reading layout.
No clipboard write or playback occurs in this runner. The overlay test
uses a private simulated clipboard and audio player for copy failure,
repeat reads and Stop.

`VOICE_SNAP_FEEDBACK=issues` renders permission, offline, device and
speech-service recovery messages. All require Dismiss, no Listening
label and no simultaneous blue waveform and native Stop.

`VOICE_SNAP_FEEDBACK=shortcuts` sends Ctrl+Alt+V/L/M/S to isolated
offscreen windows. Use Rune's `key` event with both the letter and its
physical `code`; `physical` alone omits the translated key event.
The two capture callbacks stop at a test notification before requesting
audio. The other cases check the stored read-aloud change, Settings
opening and reopening, and typing after Escape. A typing check alone
does not prove that Settings opened. No system-wide input is sent.

`node --test --test-name-pattern=reservation tests/desktop_overlay.test.mjs`
connects two simulated windows to one real Desktop channel and native
capture registry. The worker and model are stand-ins. The second window
must not acquire capture during binding, recording, mute, or delayed
worker shutdown. The document acknowledges End before native release;
wait for the channel cancellation response before testing a fresh start.

`VOICE_SNAP_FEEDBACK=layout` runs scrolling, shortcuts, history, virtual call controls, composer
exclusivity and preview cases on one guarded binary with separate profiles.
The virtual window fixture is active only under `--desktop`.

`VOICE_SNAP_FEEDBACK=scroll` uses Rune wheel events on a long synthetic
stream. Compare the default view with a scrolled view at 4.8 seconds,
the same reading position at 7.7 seconds, and the settled bottom with
and without a scroll back down. Inspect the text, status and End control
in both themes. No desktop pointer or keyboard events are sent.

`VOICE_SNAP_FEEDBACK=history` requires Pillow and shows Desktop's synthetic session sidebar,
early and later streaming frames, and settled history at normal and
narrow widths. The filled case adds 24 paragraphs to the synthetic reply
and displays the retained-chat Return button. Compare it to a second
render with the same reserved dock and no overlay: the full region
must be clear and transcript pixels above it must match. Inspect the final “Bottom marker”
against the full stack, not just the flanks of the orb. The policy test
requires room for the 79.2-point cloud, 18-point gap, status and button.
A solid disc replaces only the missing audio webview
to expose any overlap with the last message. Inspect both themes for
readable speaker separation, wrapping, composer clearance, and status
placement. At 2×, both strips 48–195 points from the center and 123–235
points above the bottom must remain clear of transcript text (no more
than 32 levels of luminance variation). Check the disc center against
the input center, including the 120-point shift in the sidebar case.
The Rust policy test exercises the host patch with simulated single-
and multiline editor bounds and checks unrelated overlays are untouched.
These are fixture sessions, not
backend persistence proof.

`node --test --test-name-pattern=floating.actions tests/desktop_overlay.test.mjs`
replays old button callbacks after refocusing and opening a new pop-out.
The late cloud must close, the current one must receive only display
state, and old callbacks must not change focus, sound or capture. A
second invocation of a Mute callback after acknowledgement must not
unmute. Closing the current pop-out ends its call once.

`tools/check_desktop_policy.py` compiles the Return arm from the patch
against a simulated registry using the two native lookup lines from
Desktop `a448ad5c` (`workspace/windows/close.rs:288–289`). Reorder two
parents, then remove one. The action must select by window ID and never
fall back to another parent. This checks selection, not OS activation.

`VOICE_SNAP_FEEDBACK=virtual` uses Rune's offscreen desktop with a
generated solid background. Stock headless Desktop builds only an auxiliary
render tree. In this disposable checkout alone the test registers Voice's
call window with Rune's virtual desktop instead. Headless Desktop skips
the native window registry, so the fixture supplies the sole headless App's
handle at creation and Return. This tests neither native window lookup nor
multi-window parent selection. The launch guard and focused-call check
remain in place. Simulated Live state replaces the unavailable
audio document. A virtual focus loss must open a separate control window.
Tap Mute, Mute then Unmute, and Enable replies in separate profiles.
Check the synthetic document acknowledgements and the real plugin's
read-aloud preference. The audio device is not involved.
Only a virtual tap on its Return button may bring the original simulated
window back; the script does not send a second focus event. A successful
run would demonstrate Rune event routing, not Windows foreground policy,
actual microphone continuity or a physical Alt-Tab. Keep the headless
guard and never launch this case on the user's desktop.

`VOICE_SNAP_FEEDBACK=preview` opens native Settings with an inert
preview. One case keeps the page visible; the other delivers Escape
through the offscreen script. Only the latter should show the test
notification that substitutes for stopping the audio device. The
overlay test separately checks reader release with a simulated server.

`VOICE_SNAP_FEEDBACK=caret` supplies a synthetic route and writable
service on Home. A Rune script types a draft containing an emoji. Wait
for its text and selection before appending synthetic words. Check the resulting text and byte
offsets for a mid-text caret, a range and an end caret. The JavaScript
selection API uses UTF-16; the Rust assertion reads UTF-8 offsets.

`VOICE_SNAP_FEEDBACK=attachments` feeds a synthetic selection result
to the native attachment handler without opening a system file picker.
Check the queue and composer after selection, simulated removal, a
cancelled selection and a missing file. Removal operates on the test
queue, not a mouse click. The sent case calls Desktop's Send handler
after checking the pending file. Only that case may produce a fixture
prompt, with one text file, exactly Desktop's `Attached file:` path
reference and no inline media. The image checks exercise
the clipboard validator at the size boundary and with mismatched content.
The file picker can use local path references instead of inline bytes;
the clipboard limit is not a general path size limit. These checks do
not exercise a real OS picker or a server submission.

The snapshots use a stub release and simulate a call by registering the
hidden End command. They do not exercise capture, window focus or the
server. `tests/desktop_overlay.test.mjs` separately drives the real
command handlers against simulated Desktop services, including stale
clicks and preserving private draft text.

The Desktop Settings test in the same file supplies the real catalog
IDs and labels to a simulated release. It selects every entry, restores
the saved voice and read-aloud preference in another host, then checks
Cancel, confirmed removal and Heart fallback with a fictional clone.
It uses an in-memory store and never opens a recording or a user profile.

`npm run check` also compiles the placement and Return conditions from
the native patches against small Rust stand-ins. This catches loss of
Send or Stop during Live and rejects Return from a different plugin or
inactive call. It does not prove that Windows grants foreground focus;
that was checked once by a separately authorized visible real-click test
on a disposable 2.6.4 build
([windows-return.md](planning/evidence/rust-pwa/windows-return.md)).

## Long-turn input parity

`tests/test_browser_pcm.py` runs the same 36 seconds of synthetic speech,
a pause and a final word through the recorder path and two framed inputs
(318 and 3,200 bytes). The recorder and recognition worker are stand-ins;
the capture loop, turn detector and draft transcriber are real. Compare
the capture boundaries, final text and turn IDs, not the timing of interim
previews. Require at most eight seconds of audio per recognition request,
one request in flight and no recorder launch for framed input.

For output, the same suite compares every native playback chunk with
the private pipe, including the final silence, using synthetic WAVs.
The first pipe write waits for the next synthesis and checks that no
third chunk has started. Both the warm and fallback paths must match
the native bytes and voice choice, with no saved audio.

## Desktop worker teardown

Set `VOICE_TEST_PROVIDER_TRACE=ownership` for the B3 release test. It
checks manual dictation without submission, then sends paced Live audio
and a typed turn to the same synthetic chat and compares native history
with local provider requests. A fresh read-only client lists the sessions,
opens the empty chat and reopens the first chat. The six native history
records must match exactly without another prompt. Deletion removes only
the intended session from that pair. This tests server history on reopen,
not process restart or Desktop sidebar clicks. A separate parked turn loses its response
after admission. The fixture verifies one inbox item, not a retry.
It requests a native shell permission without running a command or
answering the request. The request must survive Live start and End and
disappear on deletion of the synthetic session. Window closure and
same-ID server changes use the synthetic host in `desktop_overlay.test.mjs`,
not an operating-system window.

Set `VOICE_TEST_PROVIDER_TRACE=stream` for a windowless, paced run of
the same guarded release test. A synthetic 16 kHz source sends 100 ms
frames followed by silence to the authenticated Desktop endpoint. The
fixture reads the completed assistant message from native history and
uses summary, claim, renew, speak and release while capture continues.
A timed, in-memory sink consumes returned PCM at 24 kHz, checking for
non-silent output and concurrent capture. It does not exercise the GUI
player, physical output, or first-sentence latency. The private speech
temp directory must be empty before fixture cleanup.

`VOICE_TEST_PROVIDER_TRACE=barge` injects a different phrase after 500 ms
of timed reply consumption. Only a frame response carrying `interrupt`
can cut that reply short. The same capture must deliver both texts once,
with distinct history IDs, and consume the second reply in full.

### Desktop rendering and playback boundaries

`npm run check` requires the offline Rust toolchain and cached locked
dependencies described in [STORAGE.md](STORAGE.md). On the guarded build
machine use `tools/artifact_env.py --rust` with the project check. The
Node and Python suites still run even if Rust is missing. The combined
check fails unless formatting, Clippy, locked workspace tests and both
Desktop WASM suites pass. `tools/check_rust.py` uses a private target under
the check's temporary directory and removes it before returning. It does
not build a release or start Desktop.

For a disposable release, run `node tools/release_playback.mjs <release>`
inside the artifact guard, with `VOICE_TEST_RECEIPT` set to the build's
SHA-256 of `release.json`, `TUI_VOICE_HELPER` pointing to
`tools/native_audio_fixture.py`, the configured local speech Python and
an empty private TEMP/TMP/TMPDIR for the child. Set `VOICE_FIXTURE_STATUS`
inside that directory. This verifies both cloud documents, the installed
runtime's receipt check, Desktop reader authorization, local synthesis
and duplicate suppression. It calls the handler directly, not the outer
HTTP authentication middleware, and does not open a speaker. Delete the
disposable release, private temp and newly created target in `finally`.

`tools/build_voice.py` compiles `rust/web/src/cloud.rs` directly for WebAssembly
and runs both orb suites against the exact generated module before embedding
it in the main and floating documents. Each canvas gets a fresh Rust instance.
Rust computes motion, noise, shading and RGBA pixels. `gui/orb.mjs` supplies
browser timing, reduced motion, levels, canvas updates and teardown.
The temporary module is removed on exit. Without `VOICE_CLOUD_MODULE`,
the Node suites exercise only the frozen pre-migration reference in tests;
that result does not verify the Rust renderer.

`gui/init.js` handles Desktop timeline observation, playback claims and
native Audio calls. With an active reader key it sends up to 120 UTF-16
units to the local `chunk` operation. The server runs the receipt-verified
`playback.wasm` from `rust/bridge/src/playback.rs` and returns only a length.
The build compares successive selections against the former JavaScript
rule, then runs the synthetic Desktop overlay with that exact WASM file.
An interruption during selection must not start synthesis. The cloud receives no
transcript or PCM. A module pass does not establish native frame timing,
the minimized window lifecycle, or a Linux build. Those require separate
final package tests on each available platform.

For the Rust browser check, run `python -B tools/artifact_env.py --reserve-bytes 100000000 -- node tools/rust_browser_smoke.mjs "<release directory>" "<chrome-headless-shell executable>"`
with a dedicated Chromium headless shell, not an installed personal browser.
The fixture verifies web asset hashes, serves them on loopback, checks the
WASM response size and follows Continue → How it works → Continue in a
disposable profile. It checks rendered headings and the saved intro flag,
not native Desktop controls, microphone input or playback.

For a headless provider check, set `VOICE_TEST_PROVIDER_TRACE=1` for the
guarded `native_check.py <bun> release-test <release>` run. Leave Desktop
unset. The fixture waits for provider registration before dispatching one
synthetic finalized phrase via the Live adapter. The installed Python
stack synthesizes the phrase in memory, sends framed PCM through the
packaged Rust bridge with two seconds of trailing silence, then runs the
Live detector with installed cold Whisper behind the worker interface.
Exactly one speech start, silence end (not stop) and final turn must share
one ID. The fixture feeds those events through `browserConversation` and
`LiveConversationController`, checks the exact nine-word transcript at the
provider and requires the private working/temp directory to be empty after
recognition and after the reply. Event replay does not measure live latency.
It checks the loopback
provider request method, path, JSON fields, system and exact user messages,
and successful completion. The log retains metadata and a digest, not the
request body. This is not a system-wide network trace or a microphone test.

Append `reload-crash` to the command below to dispose the active Desktop
channel and draft registry, recreate them in the same child process, then
kill that child and restart against its private temporary root. The test
checks old keys, worker exit, fresh reservations and leftover files before
observer cleanup. This is a Voice service lifecycle test, not a call to
the shared OpenCode location reload endpoint.

Run `node tools/desktop_teardown.mjs <absolute-python-path>` through the
artifact guard with a 10 MB reserve. The standalone process uses the actual
Desktop channel, capture pipes and preview supervisor with three disposable
Python workers instead of the bridge, recognizer and synthesizer. It checks
explicit cancel/release, worker crashes followed by client cleanup, and a
silent client with real expiry timers. It checks worker exit, isolated temp
and working directory contents, stale handles and immediate reacquisition.
An OS process exit can precede Node's pipe-close callback. The fixture
waits for the worker's phonemizer directory to disappear within the same
shutdown deadline, without deleting it. Both exact file-list checks remain
mandatory, before and after reacquiring the reservations.
Append `crash` to run a separate parent-death check. A disposable Node
backend must report both reservations held and all three workers must
still be alive before the outer harness kills that backend. The bridge
stands in for the Rust stdin reader; both speech workers sleep for 50 s.
The harness requires zero survivors within four seconds, before fallback
cleanup, and checks the isolated directory for unexpected files. This is
runtime-specific evidence, not proof for real models or Desktop audio.
If the selected Python has the Windows phonemizer installed, even the
sleeping stand-ins reserve private directories. After forced termination
both must be empty and owned by the killed backend. A fresh backend must
reclaim them before the same final file inventory; no fixture deletion
counts as recovery.
For a Bun backend, append its absolute executable path after `crash`
(`bun -e 'console.log(process.execPath)'` resolves the binary, not a shell
shim). Node remains the observer. It checks the backend's reported process
ID and Bun version before terminating only that isolated backend.

For the Windows offline engine probe append `engines` after the Bun path.
Use the configured service Python, `TUI_VOICE_SERVICE`, `TUI_VOICE_VOICE_DIR`
and `VOICE_TEST_ESPEAK` pointing to the installed espeakng_loader DLL.
Reserve 100 MB. Both workers run installed WebVoice engines in memory;
the recognizer checks nine Kokoro-generated words. The bridge is still
a pipe stand-in. A fresh backend repeats inference, releases capture and
reader reservations and checks that both handles are invalid. The observer
counts and verifies both orphaned phonemizer DLL copies. The next speech
launch must reclaim them and worker close must remove its own copies
before observer teardown. Windows workers with the bundled espeakng_loader
use private folders under `tui-voice-phonemizer` in the temporary directory.
Cleanup skips live or uncertain owners, links and changed DLLs. It never
sweeps unrelated temporary folders or historical unscoped copies.
The cleanup regression also starts with a partially removed worker:
one empty temporary folder and one with a verified DLL. A retry must
remove both without touching another worker, even if Windows released
the file before its directory. The listener fixture still requires an
empty scratch directory within two seconds.

## Browser audio (development)

`tests/test_browser_pcm.py` exercises private pipe framing, both shared
recognition modes, disconnect vs explicit drain, padded WAV output and stop
without hardware. For an opt-in installed-model check, resolve the service,
voice and interpreter paths using `voice_config.py --json` **before** the
output guard redirects build AppData. Pass the resolved `TUI_VOICE_SERVICE`,
`TUI_VOICE_VOICE_DIR`, `TUI_VOICE_ASR_PYTHON`, `TUI_VOICE_TTS_PYTHON` to the
guard and run the resolved stack Python with `-B tools/browser_audio_smoke.py`.
The smoke selects the existing cold fallback by disabling worker discovery
and startup for that process. It synthesizes one known phrase, reframes its
audio in memory and compares the recognized words. No device or phone proof
follows from this check. Do not log the audio pipe.

Run the focused provider/fallback regression checks with the standard library:

```bash
python3 -m unittest discover -s tests -v
```

These checks do not require model downloads or GPU hardware, and do not establish
that Kokoro runs on the owner's GPU. For that, use the actual inference/profile
check in [AMD_GPU.md](AMD_GPU.md), then the helper and fresh-TUI gates below.
Reuse these checks; do not build recursive test infrastructure for this plugin.

The Live speech-model tests in `tests/test_live_conversation.py` need NumPy, and
one of them needs onnxruntime and the stack's Silero model. A plain
standard-library Python skips those tests and names the reason; it never fails
them. Run them all under the speech-stack interpreter:

```powershell
$stack = python voice_config.py --python
& $stack -m unittest discover -s tests -p "test_live_conversation.py"
```

`python -E -S -m unittest discover -s tests -p "test_live_conversation.py"`
proves the standard-library path (no site-packages): 35 run, 5 skipped.

## Per-OS matrix

| Check | Windows x64 | WSL2 | Linux |
| --- | --- | --- | --- |
| Unit suite | `python -m unittest discover -s tests -p "test_*.py"` | `python3 -m unittest discover -s tests -p "test_*.py"` | same as WSL2 |
| Node tests | `$files = Get-ChildItem tests -File \| Where-Object { $_.Name -match '\.test\.(ts\|mjs)$' } \| Select-Object -ExpandProperty FullName`<br>`node --test $files` | `node --test tests/*.test.ts tests/*.test.mjs` | same as WSL2 |
| Resolved config | `python voice_config.py --json` → `%LOCALAPPDATA%` roots, `Scripts\python.exe` | XDG roots, `bin/python` | same |
| Dependencies | `python voice_helper.py doctor [--install]`; ffmpeg 9.0.2 pinned into `%LOCALAPPDATA%\tui-voice\tools`, no admin | WinGet ffmpeg | distro package |
| Capture | `-f dshow` | `-f dshow` through Windows | `pulse` / `alsa` |
| Playback | PowerShell `Media.SoundPlayer` (override `TUI_VOICE_PLAYER`) | Windows player | `pw-play`/`paplay`/`aplay`/`ffplay` |
| Worker IPC | loopback TCP + token descriptor under `%TEMP%\tui-voice-<user>\tui-voice` | AF_UNIX `$XDG_RUNTIME_DIR/tui-voice/*.sock` (0700 dir, 0600 socket) | same as WSL2 |
| Logs | `%LOCALAPPDATA%\tui-voice\state\voice.log` | `$XDG_STATE_HOME/tui-voice/voice.log` | same as WSL2 |
| Speech stack | `setup_stack.py --install --selftest`: three `Scripts\python.exe` venvs, SHA-256 models, idempotent second run | three `bin/python` venvs | same as WSL2 |

Both Node commands above enumerate the same files: every `tests/*.test.ts` and
`tests/*.test.mjs` file.

The component's recorded check is `npm run check` (from this directory). It
runs these same Node and Python suites, the packaged GUI smoke
(`tools/panel_smoke.cjs` against a source-only fixture) and the offline Rust
checks, prints all four exit codes, and removes its temporary test state. The
check does not build or install a bundle, start an app, open audio devices, or
make a model call. Run it through the [generated-output guard](STORAGE.md) on
this checkout.

## Desktop 2.6 window checks

The legacy Desktop 2.5 Vite/Solid bundle (`dist/gui-experimental.cjs`), its
build stamp (`tools/gui-build-stamp.mjs`) and the Solid renderer sources were
removed on 2026-12-21 (card 12.5 DoD 1). Desktop 2.6 loads the Psychoscript
GUI in `gui/` through `gui/plugin.toml`. Its checks use the vendored host
stub (`test/psychoscript-host.cjs`): `tests/settings_page_look.test.mjs`,
`tests/desktop_gui_transport.test.mjs`, `tests/desktop_overlay.test.mjs`,
`tests/desktop_orb.test.mjs`, `tests/desktop_feedback.test.mjs` and
`tests/composer_controls.test.mjs`. The host stub enforces the sandbox
(no `process`, `Buffer`, Node built-ins or npm packages) on every load.

## Dictation and read-aloud coverage

- **Dictation.** TUI: `tests/live_dictation.test.ts`, `tests/live_draft.test.ts`,
  `tests/draft_queue.test.ts`, `tests/live_caption.test.ts`,
  `tests/live_controller.test.ts`, `tests/live_windows.test.ts` and
  `tests/live_toggle.test.ts`. Desktop 2.6 GUI (host stub):
  `tests/desktop_overlay.test.mjs` (draft-only finish, Home/New Session, manual
  dictation and Live exclusivity), `tests/composer_controls.test.mjs`,
  `tests/desktop_gui_transport.test.mjs` and `tests/settings_page_look.test.mjs`.
  Server/channel: `tests/desktop_channel.test.mjs`, `tests/desktop_plugin.test.mjs`,
  `tests/voice_mount.test.mjs`, `tests/browser_conversation.test.mjs` and
  `tests/voice_workers.test.mjs`. Python: `tests/test_live_dictation.py`,
  `tests/test_windows_dictation.py` and `tests/test_capture_job.py`.
- **Read-aloud.** Desktop 2.6 GUI (host stub):
  `tests/desktop_overlay.test.mjs` "read-aloud stays silent Off and speaks
  completed replies in the chosen voice" drives the Settings switch, the
  `sound` command and the voice picker through `gui/init.js`, checking the
  selected voice and the stubbed `Audio.PlayBytesAsync`; the preview/reader
  path is in the same file. `tests/read_aloud_prefs.test.ts` covers defaults,
  the single writer gate, the shared file, locking and migration;
  `tests/read_aloud_lifecycle.test.ts` covers the TUI queue and stop/resume;
  `tests/settings_page_look.test.mjs` covers the Settings page layout;
  `tests/test_read_aloud_stop.py`, `tests/test_spoken_tail.py`,
  `tests/test_spoken_text.py` and `tests/test_helper_bugs.py` cover the helper
  and playback boundaries. No real audio device is opened.

## Desktop Live conversation

Focused checks, then the full suites:

```powershell
node --test tests/live_controller.test.ts tests/live_mode.test.ts
node --test tests/desktop_overlay.test.mjs tests/desktop_plugin.test.mjs tests/desktop_channel.test.mjs
```

`tests/live_controller.test.ts` and `tests/live_mode.test.ts` cover the shared
Live lifecycle, spoken summary, barge-in, hold and recovery.
`tests/desktop_overlay.test.mjs`, `tests/desktop_plugin.test.mjs`,
`tests/desktop_channel.test.mjs` and `tests/settings_page_look.test.mjs` drive
the Desktop 2.6 Psychoscript GUI and server half through the host stub and a
fake plugin context: Off by default, cloud notice, turn sent to the open chat,
pinned chat and connection, model/variant change, remote server classified
cloud, unconfirmed stop, busy chat, helper failure, and the existing Voice
footer's newest-whole-words preview without touching the draft. The fake host
does not establish that packaged Desktop has executed a real model step.
`tests/test_asr_worker_serve.py` checks that a departed client cannot end the
recognition worker. The pinned-chat tests exercise same-ID cross-server
switching, Home and drafts, Return/Off, closing the original tab, model loss
during a delayed preflight, and no text or sends in the other chat. In
`tests/live_caption.test.ts` the TUI attaches to the documented
`session.composer.top` slot, hides outside its chat, fits narrow terminals,
keeps queued words visible until accepted and clears before draft recovery.
The tests use a fake TUI host; the packaged host's slot placement is checked
separately in the source for its released version.

For Desktop steering, check distinct message IDs and explicit `steer` for
normally finalized turns, no submission of partials, no Voice wake on busy or
unknown status, and a Voice wake only for a confirmed idle submission. The
tests imitate the released host's continuing model step: steers enter history
once without drawing normal queue rows, while an unrelated queued text stays
pending. The separate **Desktop 2.4.3 Stop contract** test imitates the native
Stop button: the host can resume a Voice steer admitted before its pending
input check. Admission after that check stays pending without a Voice wake.
Neither timing lets Voice re-submit already accepted text. Check that an
acknowledgement clears the preview but only matching delivery owns speech,
and a newer delivery retires the old reply. For Off, test ID-only withdrawal
on the original connection, recovery of known unsent or confirmed withdrawn
words once, and a check-chat notice for unknown results without automatic
mutating retry. Repeat with a typed reply already running and with the
original tab in the background. Test the unchanged TUI hold and caption
separately from Desktop steering.

Desktop fast preview has L2 source-fixture coverage only. In
`tests/test_live_conversation.py`, check earlier partials from committed
chunks, reuse of the results in the final, and skipped short cuts under load
with one bounded worker. With the original phrase chunking, the tests check
that enabling partial events alone leaves the recognizer input and final text
unchanged. These checks do not measure microphone-to-preview latency in
Desktop. In a separately authorized packaged Desktop run, observe Voice's
read-only preview and verify that a finalized steer enters chat without
joining the normal queue. Use a synthetic input and silent playback.

`tests/desktop_channel.test.mjs` covers the settled phrase stream, barge-in
and the single microphone reservation. `tests/test_helper_bugs.py` holds the
first playback open until synthesis starts on the next frame, then verifies
ordered clips and a phrase split across WAV files. It also delivers Stop after
a clip is prepared but before the native device or external player starts.
These tests use a stand-in player and do not establish an audible gap on real
speakers or under a slow model.

Process teardown fixtures pin the exact process: `tests/fixtures/stop_exact.py`
checks a Windows handle or Linux pidfd and a whole-argument marker before
ending anything; `tests/test_capture_job.py` uses the same rule. The legacy
2.5 `desktop_speech` source probe and `stall_guard` tests were removed with
their sources on 2026-12-21.

For speech recovery, `tests/test_worker_state.py` runs fresh helpers with private
state and a fake launcher: one competing process, the 30-second delay after a
failure, a failed thread launch, and refusal of insecure storage on Windows and
POSIX. `tests/test_model_loading.py` checks that a failed save leaves the last
idle setting intact and returns a failed command; it also pauses a worker
startup and verifies a newly saved limit gets applied once it answers.
The speech relay and window tests cover a single 105-second chunk, a stuck
player, and rejected durations without waiting 105 seconds. They also check
that Desktop sends the original sentence boundaries in a batch and that the
helper begins preparing the next sentence before the first finishes. These
checks do not measure playback timing.

## Current local status (2026-11-28)

Measured on this tree. These are local results on local files; none of them
is Desktop, audio, terminal-interface or provider proof.

| Check | Result |
| --- | --- |
| Voice Node suite, 26 files | **396 tests, 395 passed, 0 failed, 1 skipped**, exit 0 |
| Voice Python `-m unittest discover -s tests -p "test_*.py"` | **321 run, 10 skipped**, exit 0 |
| Scheduled offline `npx --offline bun test` / `bun run typecheck` | **67 passed, 0 failed, 305 assertions, 4 files**, exit 0; typecheck exit 0 |
| Strict TypeScript 5.9.3, 50 `.ts` files | Exit **0**, no diagnostics |

The former renderer-deadline skip and `tests/desktop_speech.test.mjs` were
removed with the legacy sources on 2026-12-21.

### Checks that cannot be run non-disruptively

On the owner's 2026-11-27 direction (now the veyra-core root skill
`skills/non-disruptive-testing/SKILL.md`),
this workstream does not take over the shared Desktop, send it input, or start
test chats. Until a check is separately authorised, record it as unverified,
never as passed and never as failed:

- the packaged Desktop 2.6 plugin and what it loaded;
- native dictation into the running app, and any assisted-Desktop run;
- read-aloud audio through the speakers;
- keybind behaviour inside the app (registration and the displayed shortcut are
  covered locally; live dispatch and conflicts are not);
- the microphone.

A local pass is never presented as Desktop proof.

**Desktop New Session:** `tests/desktop_overlay.test.mjs`,
`tests/desktop_gui_transport.test.mjs` and `tests/composer_controls.test.mjs`
cover the Desktop 2.6 Psychoscript GUI with the vendored host stub:
draft-only insertion, composer controls and navigation isolation. Run
`node --test tests/desktop_overlay.test.mjs tests/desktop_gui_transport.test.mjs tests/composer_controls.test.mjs`.
The live check is to type a prefix before sending anything, start and stop
dictation from the button or the configured shortcut, and verify that the
transcript appears once after the prefix without sending. The stub does
not exercise Chromium's native edit command or the microphone.

**Desktop Voice Settings:** run
`node --test tests/settings_page_look.test.mjs tests/desktop_gui_transport.test.mjs`.
The host-stub tests check the registered native **Voice** Settings page,
its sections and controls, and the server RPC/token flow. In Desktop itself,
open **Settings → Voice** and check the page in the native Settings sidebar
without a Voice overlay.

Windows checks from the 2026-11-21 plan: `doctor --install` installs only the
pinned ffmpeg and a second run does nothing; `TUI_VOICE_AUTO_INSTALL=0` exits
nonzero with the exact command; `warm --status` shows both workers over the
loopback transport; the second dictation press stops through the `control`
endpoint and returns everything recorded; `say --no-play` reports
`warm_chunks`; `--start-chunk` resumes after a mute; no WAV remains; an explicit
`TUI_VOICE_TTS_PROVIDER=migraphx` fails with the CPU default named.

**Never run audible playback unattended.** Use `--no-play` for synthesis
checks, and a silent stub through `TUI_VOICE_PLAYER` (for example a script that
only records its argv) when a test needs the playback path, resume or cleanup.
A real speaker check is an owner action, not a test step.

## Desktop Voice shortcuts

**Read the last reply aloud** defaults to **Ctrl+Alt+Shift+U** on Windows
and Linux and **Cmd+Option+Shift+U** on macOS, so it does not share Swarm's
default. The TUI remains unbound by default. An explicitly saved Voice chord
(including the former default) or **None** is unchanged. OpenCode's own
**Settings → Shortcuts** override still takes precedence; compare
**OpenCode shortcut (effective)** with **Voice setting** in the Keybinds tab.
An explicitly saved conflict will not be removed by this change.

Run the focused source checks from this component (using the detected Python
interpreter and the [generated-output guard](STORAGE.md)):

```powershell
python -B tools/artifact_env.py --reserve-bytes 2000000 -- node --test tests/keybinds.test.ts tests/keybind_ui.test.ts tests/keybind_store.test.ts
```

Run the Desktop 2.6 host-stub checks
`node --test tests/settings_page_look.test.mjs tests/desktop_gui_transport.test.mjs tests/desktop_overlay.test.mjs`.
Those checks exercise registration and the displayed shortcut, not live key
dispatch. The loaded Desktop shortcut and conflict checks remain separate.

## Helper checks

```bash
cd ~/repos/tui-voice

python3 -m py_compile voice_config.py audio_backend.py voice_helper.py tts_worker.py
python3 voice_config.py --json

PY=$(python3 voice_config.py --python)
$PY voice_helper.py devices

$PY voice_helper.py record --seconds 3 --silence 0 --out /tmp/opencode/check.wav
$PY voice_helper.py warm --start
$PY voice_helper.py warm --status
$PY voice_helper.py transcribe --wav /tmp/opencode/check.wav
```

Expected:

- `voice_config.py --json` shows both configured directories, the interpreters in
  use and no `config_error`.
- `devices` lists real inputs; the first entry is the automatic choice.
- `warm --status` reports an `asr` worker on CPU and a `tts` worker with the local
  voices.
- `transcribe` returns the words you just recorded. With the warm worker it
  completes in about half a second.

## Long-turn and log checks

Build a recording longer than 32 s from the clip above, then transcribe it:

```bash
PY=$(python3 voice_config.py --python)
python3 - <<'PY'
import wave
from pathlib import Path
source = Path('/tmp/opencode/check.wav')
out = Path('/tmp/opencode/long-turn.wav')
with wave.open(str(source), 'rb') as wav:
    params = wav.getparams()
    frames = wav.readframes(wav.getnframes())
with wave.open(str(out), 'wb') as wav:
    wav.setparams(params)
    for _ in range(8):
        wav.writeframes(frames)
PY
$PY voice_helper.py transcribe --wav /tmp/opencode/long-turn.wav
```

Expected: a transcript with `"chunks": 2` (or more), no “Audio duration outside
finite budget” error, and a `transcribed` line in
`~/.local/state/tui-voice/voice.log` showing the chunk count and elapsed time.
Feed a corrupt WAV to confirm failures are logged, not only toasted:

```bash
head -c 200 /dev/urandom > /tmp/opencode/bad.wav
$PY voice_helper.py transcribe --wav /tmp/opencode/bad.wav
tail -1 ~/.local/state/tui-voice/voice.log
```

## Warm-worker checks

```bash
cd ~/repos/tui-voice
PY=$(python3 voice_config.py --python)

# Status must answer even while speech is synthesizing.
$PY voice_helper.py say \
  --text "This is a warm local speech test." --no-play
$PY voice_helper.py warm --status

# Stop and confirm the cold fallback still works, then start again.
$PY voice_helper.py warm --stop
$PY voice_helper.py say --text "Cold fallback." --no-play
$PY voice_helper.py warm --start
```

Expected: `say` reports `"warm_chunks": 1` with a worker running and `0` after
`warm --stop`; both paths return usable audio. The worker sockets are `0600` under
`$XDG_RUNTIME_DIR`.

## AMD GPU gate

CPU is the default and must stay green. GPU mode is a separate, explicit
acceptance gate; run it only after [AMD_GPU.md](AMD_GPU.md) section 1 confirms
the Windows display driver supports ROCm. Installing packages, or seeing a
provider name in a list, does not pass this gate.

```bash
cd ~/repos/tui-voice
PY=$(python3 voice_config.py --python)
export TUI_VOICE_TTS_PYTHON="$(python3 voice_config.py --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["tts_python"])')"

# 1. The runtime must see the GPU instead of crashing.
rocminfo | grep -m1 gfx

# 2. Actual inference plus executed-node accounting.
TUI_VOICE_TTS_PROVIDER=migraphx "$TUI_VOICE_TTS_PYTHON" tts_worker.py --check

# 3. Real worker and real speech.
TUI_VOICE_TTS_PROVIDER=migraphx "$PY" voice_helper.py warm --restart --kind tts
python3 voice_helper.py warm --status
TUI_VOICE_TTS_PROVIDER=migraphx "$PY" voice_helper.py say \
  --text "Read aloud is using the local AMD GPU." --voice heart --no-play
```

Pass requires all of these:

- `rocminfo` reports the GPU (`gfx1100` for the RX 7900 XT).
- `--check` exits 0 with `"ok": true`, `"gpu_execution_verified": true`, a
  `providers` list containing `MIGraphXExecutionProvider`, and a `profile`
  summary with nonzero MIGraphX `node_events`.
- `warm --status` reports `requested_provider: MIGraphXExecutionProvider`, a
  `providers` list that still contains it, and the FP32
  `kokoro-v1.0.onnx` model.
- `say` returns `warm_chunks` for the sentence and produces playable audio.
- From a fresh TUI: a completed reply is spoken by that worker, mute/resume
  works, and a TUI restart leaves exactly one TTS worker.
- Failure is loud: with MIGraphX requested but unavailable, `--check` and
  `warm --restart` exit nonzero and no CPU speech is produced. Record the exact
  error, relevant `dmesg` line, and driver version instead of claiming speedup.

Measured on 2026-11-12, the gate **failed before ONNX Runtime built a session**:
`--check` exited 139 (SIGSEGV) in `librocdxg`, `dmesg` reported
`dxgkio_reserve_gpu_va: Ioctl failed: -75`, and `warm --restart` exited 1 with
`status -11`. The Windows driver was `31.0.14000.58004` (2022-12-02). See
[AMD_GPU.md](AMD_GPU.md) for the prerequisite and fix.

## Fresh-TUI gate

Close the current TUI completely and start a new one from outside the repository
(`cd ~`). `/reload` is not enough after a plugin path change.

1. `opencode plugin list` includes this checkout.
2. From the home screen, press `F9`/the mic. It must create a session and start
   recording instead of showing "Open a chat session first."
3. Press the mic again while listening. It must gracefully stop at that point and
   transcribe the recorded audio into the draft.
4. Open a chat session. The bottom footer shows one compact rounded panel
   (one footer row) with `▐○🎙 │🔊▌`-style half-cell caps and a divider.
5. Press `Ctrl+Alt+V`. A helper `dictate` process starts. The circle turns amber
   only when microphone PCM arrives. The panel does not move or resize.
6. Speak for several seconds: text must update during recording, with revisions
   replacing—not duplicating—the current phrase. Pause and resume speaking: the
   microphone must remain on. Press F9:
   the final phrase completes in the same draft. Nothing is sent.
7. Press `Ctrl+Alt+S`. A centered native-sized settings dialog opens; the footer
   chip hides cleanly behind the modal, and returns when `Esc` closes it. Arrows
   change values.
8. With read-aloud On, send a short prompt in a disposable session and confirm a
   `voice_helper.py say` process starts with the completed assistant text.
9. Open settings, run **Test read-aloud**, then toggle footer `🔊` → `🔇`; the
   current `say` process stops. Toggle back to `🔊`; a new `say` process starts
   with `--start-chunk` and the interrupted sample continues.
10. Set read-aloud Off in settings, send another prompt, and confirm no `say`
   process starts.
11. Stop dictation and confirm no `voice_helper.py` process remains.

### Live dictation regressions

Run all development commands through `tools/artifact_env.py` with a fresh peak
estimate (see `docs/STORAGE.md`). For W2's manual transcript filter and the
W12 controller's unchanged admission/recovery decisions, run from this component:

```powershell
python -B tools/artifact_env.py --reserve-bytes 2000000 -- node --test tests/live_dictation.test.ts tests/live_controller.test.ts tests/live_draft.test.ts tests/draft_queue.test.ts
```

Use the detected Python 3 interpreter (`python3` on POSIX when available).
These source fixtures are synthetic; they do not run a model or exercise a
loaded Desktop/TUI. The Desktop 2.6 draft and dictation checks are
`tests/desktop_overlay.test.mjs`, `tests/live_dictation.test.ts`,
`tests/live_draft.test.ts` and `tests/desktop_channel.test.mjs`. W2 still
needs the separate Focusrite speech-plus-keyboard take with a typed prefix,
no annotation in the draft, and no submission.

Manual dictation checks the raw punctuation and the one-to-six-word limit
for the entire balanced `(...)` or `[...]` group. The structural rule drops
groups without a recognized English clause word. If there is a clause word,
the existing sound matcher can still confirm tightly guarded labels like
`(a whooshing sound)`, `(birds chirping and dogs barking)`, and `(coughing
and sniffing)`; every part must match, and splitting cannot reset the word
limit. `(the music)`, `(see the note)`, `(in the rain)` and mixed speech
stay. `(version two)` and `(music)` inside delimiters go, but plain `music`
stays. A short code argument such as `(x)` is ambiguous; `f(obj.key)` has
protective punctuation. Long, punctuated and unrecognized clause-shaped
sound labels can survive. For a list such as `(birds chirping, and dogs
barking)`, comma/semicolon plus `and` is one separator in the manual known
matcher only. Neither a malformed opener nor a preserved outer prose group
shields a matching inner group: `(we heard [typing sounds].)` becomes
`(we heard.)`. Paired backticks and recognized call, index and infix code
notation are opaque to marker detection. The code check is not a full parser;
for example, `f(x)` is notation but an isolated `(x)` is ambiguous.
Adjacent separator runs are scanned once; literal `||` and
backslash escapes are preserved. A hypothesis hides a trailing unfinished
group only if its contents match; a final keeps unfinished text. This is a
text heuristic, not a classification of the underlying audio.

The Desktop `ready` IPC fixtures test both an existing chat and the New
Session editor: a marker-only final removes the current turn's still-owned
preview from the same editor, but never undoes a user edit, switches editors,
or sends. A no-op leaves focus and selection alone.
The chat tests vary the SDK screen mount, routing visit, and composer
reference independently. After a preview, replacement releases the old
edit ownership: a late partial or final cannot revise the new draft even
if it has identical text. A hidden chat composer keeps a valid or marker-only
final with an independent copy of its existing writer; only the exact owner
can receive it, once. A fresh speech final with no preview can still wait
for the original chat; noise without a preview does not queue. The IPC
fixtures cover manual edits while hidden, route/visit change, replacement,
and disposal before return. Neither SDK identity nor matching text proves that an
internal input was replaced if the host exposes no change.

Both editors require the old draft to be the exact text or a unique,
whitespace-delimited suffix before revising it. An edit such as
`gunshots` → `notgunshots`, a repeated candidate or typing after the preview
hands the text over to the user. The TUI owns its inserted join space but
not pre-existing whitespace; the marker-only test checks exact prefix and
caret restoration. A bounded worker fixture checks that a 150,000-pipe
interior run cannot stall the known-marker edge trim in either mode.

Live-recovery drafts and their `/voice-text` reinsertion carry their original
chat and a distinct origin. The native writer strips control bytes and
normalizes whitespace without reclassifying text already selected for Live
recovery. The source fixture exercises that writer, including an active
selection blocking the first attempt, a retry, a fresh writer for reinsertion,
and comparison with a manual draft. The TUI queue fixture uses the production
queue: `/voice-text` coalesces with a pending write by receipt identity,
retains the original chat across route changes and can reinsert after a
successful write. A different turn with identical text is not coalesced.
Live admission remains separately tested.

### Desktop Live canvas timing (historical only)

**Retired, not executable instructions.** The following Desktop fixture
flags, timings, focus changes and click sequences describe past evidence
only. Do not run these recipes. Run `npm run check` for local coverage,
including the cadence probe. For an already minimized isolated instance
see [background capture](#minimized-desktop-tests-only).

Only the disposable package loads
`tools/desktop_cadence.js`. Keep the multi-turn fixture open for 54 seconds
so the final shortcut capture at about 47 seconds precedes shutdown. The
sampler confirms focus on the disposable chat before comparing motion;
for separate recovery runs disable cadence and use exactly one of
`VOICE_TEST_FRAME_FAILURE=1` (inject a failed frame and click Dismiss)
or `VOICE_TEST_EXPLICIT_END=1` (toggle Live off without changing models).
These runs capture at 32 seconds and quit at 40. Compare the original draft
and Send before and after, in dark/animate and light/reduce. Dismiss targets
only the owned 1100 by 900 logical window at its current display scale.
For narrow keyboard coverage add `VOICE_TEST_RECOVERY_KEYS=1` to the
frame failure run. At 760 by 740 the driver posts Tab six times only to
the isolated window, checks the Dismiss focus outline before posting
Enter, and rejects a remaining label or outline. Review the three
`live-{failed,focused,dismissed,typed,restored}-keys-*` images for draft
preservation. Without a click or test focus call after Enter, X must appear
in the editor and Backspace must restore the exact original text. Capture
names alone do not establish focus; visually compare the text.

For Live navigation use `VOICE_TEST_LIVE_NAV=1` with the isolated Desktop,
synthetic audio, replies, Live, multi and command flags; omit capture,
motion, cadence and fault injection. Only the disposable package marks
native playback calls and successful completions. The second response
holds back its tail for 6.8 seconds. Both clips must finish on the other
tab, the first before the tail arrives. Both drafts, original-only turn
history and empty inboxes are checked. Desktop updates the background
transcript without consistently emitting a timeline change, so while
another local chat is selected Live reads the retained tab's local
timeline every 300 ms. It does not poll the server for history.

For tab loss add `VOICE_TEST_TAB_LOSS=close` or `replace` to Live navigation.
Switch on first playback, then close the original tab 350 ms into the
second playback. Both cases require native playback to report interruption,
one cancellation, no later accepted frames, two released playback claims,
unchanged drafts, no other-chat messages and no speech for the delayed tail.
Replacement reopens the same session in the background after observing its
absence and verifies it is present before the tail. This tests a new tab
lifetime, not a different ID (Desktop can reuse session-derived IDs).
Logged timing differences start at the playback marker, not tab closure.

`VOICE_TEST_ENTRY=1` requires isolated Desktop with synthetic audio and
without Live, replies or the capture driver. It reads the four effective
bindings via Commands.Keybind and invokes dictation via Commands.Run
from Home and a new tab with a draft. Require two distinct new sessions,
exact nine-word insertion, preserved prefix, two start/finish pairs and
empty history and inbox in all four sessions. This is not physical key
dispatch. The subsequent server-only channel test is separate.

For sessionless Live, use `VOICE_TEST_LIVE_ENTRY=home` or `new` with
isolated synthetic audio, command activation, Live and replies, without
multi-turn mode. Require the selected fixture model before and after
routing, unchanged composer text, one matching prompt and reply, one
capture, playback claim and release, cancellation and no late frames.
Opening the session alone does not pass this test.

Repeat both entry modes with `VOICE_TEST_SILENT_FIRST=1`. In the disposable
package only, the first audio page per session has no script. Its replacement
also sees the message bridge as unavailable for four 50 ms intervals.
Require the same draft, turn and shutdown assertions as normal. The first
page must be replaced before any start. This reproduces a silent document,
not necessarily the original host timing that caused it.

On Windows, `VOICE_TEST_CHORDS=1` requires the isolated Desktop, capture
driver, synthetic audio, single-turn Live, replies and command mode.
The driver sends native key messages only to the verified test window,
sets Ctrl and Alt in its attached input queue and restores the previous
state after each chord. Posting modifier messages alone did not set that
state. No global keystrokes or direct command calls drive the test.
The disposable plugin logs handler entry without changing bindings.
Require M (sound), V (dictate), L (Live), S (Voice Settings), then Escape.
The three checkpoint booleans mean original chat, exact prefixed draft,
and editable composer. Only the last should turn false in Settings.
This checks Windows dispatch, not hardware or system-wide hotkey conflicts.

Add `VOICE_TEST_DENY_MIC=1` to that keyboard fixture to reject the first
dictation and first Live microphone requests with `NotAllowedError` inside
the disposable audio document. Only the next explicit V or L chord gets a
synthetic stream. Require cancellation without accepted frames, unchanged
draft and chat at both denials, exactly one dictation finish and one Live
turn. The phase suffix reports the Live recovery flag, not a screenshot.
This does not change Windows permissions or exercise an OS consent dialog.

With `VOICE_TEST_EARLY_KEYS=1` on the permission run, the disposable
plugin hides capture readiness for 700 ms on the first V and L. Expect
each denial after readiness but before the second shortcut. Each explicit
retry must start once, with no denied or late frames. The overlay tests
also cover cancellation, leaving and returning, and a different Live model.

Use `VOICE_TEST_MANUAL_KEYS=1` with the keyboard and denial flags (without
the early delay) for the narrow dictation error, focused Dismiss and
post-Enter captures. Inspect all three images. The next V must still reach
the dictation handler and preserve the typed prefix.

The cadence test does not prove unassisted Return. It measures completed cloud canvas writes,
not monitor refresh. The first listening, speaking and resumed paints
use epoch milliseconds for comparison with the server interruption.
Clock adjustments across processes can invalidate this comparison; negative
delays fail rather than being rounded up to zero. Sampling stops after
1,800 intervals even when playback never ends.
The median, 95th percentile and maximum gaps use the document clock.
No pixels, messages or audio are collected by the timing probe.

Require more than 30 writes, at least two speaking frames, 95th percentile
below 100 ms and the first resumed frame within 500 ms after the server
interrupt. Missing measurements fail the fixture. A normal playback finish
before the interrupt cannot qualify. `node --test tests/desktop_cadence.test.mjs
tests/desktop_channel.test.mjs` checks synthetic timing and routing, including
refusal to scan beyond 32 history pages; it does not verify Desktop timing.

For native pagination, add `VOICE_TEST_LONG_HISTORY=1` to the isolated
`VOICE_TEST_CHORDS=1` run. After the keyboard checks, a separate in-memory
session uses the fixture provider. Hold the Live reader while the server
completes enough turns to push the first prompt beyond 32 records. Require
two real pages, delivery of exactly that first ID and a successful outcome.
Only the initial request supplies `order=desc`: the v2 cursor already carries
ordering and cannot be combined with `order`. This tests the checkout's
server adapter, not an installed server or hardware.

The Windows read-aloud test injects a temporary and then a persistent
`EPERM` on exclusive lock creation. Only asynchronous lock acquisition
retries that specific open within the existing 750 ms budget. Lasting
denial remains an I/O error and must not change the saved preference.

For isolated clone checks set both `VOICE_TEST_SPEAKER=1` and
`VOICE_TEST_CLONE=1`. The capture helper pins the single visible full-size
window of the fixture process before opening the picker. A transient window
must not receive later clicks or replace the Settings screenshot. Check for
one preview response, selection after restart and confirmed removal in both
themes. Synthetic references do not establish real voice fidelity.
Add `VOICE_TEST_SLOW_PREVIEW=1` to hold the synthetic preview response
until 36 seconds after launch, beyond the former 34-second fixture exit.
The first clone window now lasts 54 seconds; the application's request
timeout is unchanged. Require one WAV and a successful playback claim
release after the response, before restarting to test removal. Seeing
Stop alone only establishes that the preview job started.

### Desktop stop, cancel, and terminal recovery

The backend reserves a unique turn in the calling window before helper lookup.
Only that window and turn can stop or abandon it. Startup is bounded at 45 s
until capture is listening, and explicit stop gets a separate 75 s budget.
Stop requested before the helper registers is sent once registration makes it
safe: the local authenticated channel on Windows, SIGUSR1 on POSIX/WSL.
A successful POSIX stop dispatch, Windows stop acknowledgement, or helper
transcribing event retires the startup deadline, not the original stop
deadline. A stop that never registers or confirms still has a startup bound.
A valid final can arrive after five seconds; a stopped child that exits
without a terminal result produces one error, even on exit 0. A new capture
waits for the old child to close; listening has no lifetime cap.
Cleanup gives the tree command or SIGTERM two seconds, then the original
child handle gets at most one forced kill attempt and two more seconds.
An unconfirmed close blocks new capture with a process-manager error;
even a zero `taskkill` exit is not evidence that the capture slot is free.

The earlier Desktop 2.5 renderer, main-process Ipc and `stall_guard` were
removed on 2026-12-21. Desktop 2.6 channel, server and GUI coverage is in
`tests/desktop_channel.test.mjs`, `tests/desktop_plugin.test.mjs` and
`tests/desktop_overlay.test.mjs`. Live verification still requires testing
helper loss mid-transcription in the loaded Desktop.

Focused Python tests:

```bash
tools/artifact_env.py --reserve-bytes 2000000 -- \
  python3 -B -m unittest discover -s tests -p 'test_live_dictation.py' -v
```

`tests/live_draft.test.ts` uses Node's built-in test runner. It checks
revision replacement, existing drafts, typing before/inside/after the dictated
text without ever stopping dictation, sent drafts not resurrected, remounts,
footer lookup and split JSON transport. `tests/tui_sim/drive.py` reproduces the
same editing patterns in a real TUI with a fake helper (see its docstring); its
`load` scenario checks the model-loading messages and `idle` the settings row.
`tests/test_model_loading.py` covers the loader, `set_idle` and the real ASR worker
loop (limit changes in place, `0` never unloads, a polled worker still unloads). `tests/native_draft_probe.ts`
can be bundled as a temporary TUI-only package and loaded in an exclusively
task-owned TUI using `OPENCODE_CLI_CONFIG_CONTENT`. Set
`TUI_VOICE_NATIVE_RECEIPT` to an H output file; it checks the real host textarea,
Unicode offsets, caret preservation and no-submit behavior without a model call.

Manual checks still needed for the owner's room:

- Speak continuously, pause for several seconds, then speak again. The microphone
  must stay on until explicitly toggled off, including beyond the old 60-s limit.
- Start with an existing draft; ensure it is kept and live phrases aren't repeated.
- Edit dictated text mid-turn; your edit must stay and dictation must keep going
  after it. `/voice-text` explicitly
  recovers the complete transcript in the same chat (can duplicate retained text).
- Dictate during an assistant reply; recognition continues and the held transcript
  appears when that chat's composer returns. Switching chats must not leak text.
- A second press during startup must stop gracefully, using the helper's readiness
  handshake rather than a guessed signal-handler delay.

Measured CPU fixture evidence: 9.109 s of audio paced in real time produced its
first text at 1.406 s, updated about once/second, and completed at 9.912 s
(0.693 s after capture ended). Actual Windows Focusrite capture also completed
over the PCM pipe; it was a quiet-input check, not a physical speech-accuracy test.
No audio file was written. A stale inherited WSL bridge was reproduced with
`UtilAcceptVsock ... accept4 failed 110`; child-only reuse of an existing healthy
bridge restored capture. No WSL/service restart or permission change was used.

## Verified evidence

- Fixture transcript inserted into the message box without sending.
- Rounded footer panel verified at 80, 100, and 140 columns: `▐○🎙 │🔊▌`,
  `▐●🎙 │🔊▌`, and `▐○🎙 │🔇▌` keep identical cell widths and columns; the
  footer stays one row, with no clipping, overlap, or layout shift.
- Warm ASR returned the same fixture transcript in ~0.6 s (cold ~1.5 s); the TTS
  worker kept one ONNX session and served repeated chunks (warm ~1.1 s vs cold
  ~3.2 s for the same short sentence, 8 threads).
- Stopping a worker waits for the socket to disappear; two concurrent starts
  produced one worker.
- Settings dialog opened, values changed, read-aloud toggled, `Test microphone`
  returned `Input level 87 · quiet · peak 1724`.
- Read-aloud spawned:
  `voice_helper.py say --text "read aloud final check." --voice heart`.
- Read-aloud mute stopped the helper; unmute started a new helper with
  `--start-chunk` and incremented the warm worker request count.
- Historical bounded `record` diagnostic: silence auto-stop stopped a synthetic
  recording after speech. Interactive `dictate` no longer uses this behavior.
- Global load verified from a directory outside this repository.
- Dictation fixtures on 2026-11-12: `short-2s.wav` returned
  `Turn on the living room lights.` (confidence 0.9322); a 37 s synthetic turn
  returned `"chunks": 2`; a corrupt WAV returned a clear error and appended an
  `error` line to `~/.local/state/tui-voice/voice.log`.
- CPU TTS baseline measured directly (no ORT profiling, 8 threads, one fixed
  sentence, same voice):

  | Model | Load | First synthesis | Warm synthesis | Audio | Warm RTF |
  | --- | --- | --- | --- | --- | --- |
  | INT8 | 0.781 s | 3.057 s | 2.930 s | 2.572 s | 1.139 |
  | FP32 | 0.597 s | 0.558 s | 0.455 s | 2.411 s | 0.189 |

  The FP32 export is faster than INT8 on this CPU/ONNX Runtime build. This is a
  CPU measurement, not a GPU claim. `tts_worker.py --check` enables ORT
  profiling, which inflates its timings (INT8 warm 6.715 s), so compare with the
  direct benchmark, not the check output.
- v0.1.1 rechecked CPU FP32 on short/medium/long replies before changing the
  default: FP32 warm medians were 0.591 s, 5.315 s, and 15.18 s; INT8 was
  3.159 s and 26.466 s on the first two (about 5× slower). INT8 remains
  selectable with `TUI_VOICE_TTS_MODEL=kokoro-v1.0.int8.onnx`.
- CPU worker restarted under `onnxruntime==1.29.0`: status reported
  `requested_provider: CPUExecutionProvider` and
  `model: .../kokoro-v1.0.onnx`; `say --no-play` reported
  `warm_chunks: 1`; playback through Windows `SoundPlayer` exited 0.
- An explicit GPU request against the running CPU worker failed with
  `TTS worker does not match the requested provider/model...` and exit 1; no CPU
  speech was produced.
- `warm --start`/`--restart` now exits nonzero when any worker fails to start,
  and a GPU worker that dies at startup adds a hint naming the Windows AMD driver
  and `docs/AMD_GPU.md` (two regression tests).

## Not verified

- Kokoro inference on the RX 7900 XT. The 2026-11-12 attempt stopped at the
  Windows display driver (`31.0.14000.58004`, 2022-12-02); no MIGraphX session,
  GPU node execution, GPU audio, or GPU timing exists yet.
- Mouse-click activation of the footer button (keyboard paths are verified).
- Physical speech accuracy, latency, echo, and the practical gain/threshold
  settings for the owner’s room.
- Audibility of Windows playback through the actual speakers; only the process
  exit status and generated PCM were checked.
- Dictation queued behind a real model turn was not physically repeated.

## Minimized Desktop tests only

The repository rule in `docs/RULES.md` takes precedence over older Desktop
recipes throughout this document. Never launch a visible test window, even briefly. The legacy
launcher and interactive capture driver are disabled because they can show,
restore or focus windows. Do not bypass the guards. Use local tests by default.

For safety the helper accepts only the isolated `voice-desktop-test-263`
executable directory and its matching disposable Voice plugin path. This is
an intentional restriction, not a general-purpose window capture utility.
For an already minimized isolated Voice instance, `tools/capture_minimized.ps1`
accepts `-Target` (test PID), `-Profile` (its isolated profile directory) and
`-OutputPath` (a new PNG). It checks ownership and minimized state, uses normal
window bounds instead of the minimized thumbnail size and requests a background
image directly from that window. It never restores the window. Check the image
for freshness, expected content and readability. If unavailable, leave native
visual evidence open. No screen grab, focus change or visible retry is allowed.

`tools/launch_minimized.py` is a Windows startup preflight and isolated
smoke launcher, not a replacement for the interaction suite. It requests
`SW_SHOWMINNOACTIVE` (7), uses a disposable profile and omits inherited
server credentials. Windows cannot prevent an application overriding this
request. The reviewed build list is therefore empty: the extracted 2.6.3
binary must exit preflight before any process starts. No environment override
is accepted. A native host review must cover initial creation, subsequent
windows and activation before a build can be admitted. The local regression
uses a fake executable with process creation mocked; it does not prove a
live minimized launch or a usable screenshot.

is accepted. A native host review must cover initial creation, subsequent
windows and activation before a build can be admitted. The local regression
uses a fake executable with process creation mocked; it does not prove a
live minimized launch or a usable screenshot.

s creation mocked; it does not prove a
live minimized launch or a usable screenshot.

