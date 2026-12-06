# Testing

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
runs these same Node and Python suites, prints the tested Desktop bundle's
SHA-256 and both exit codes, and removes its temporary test state. Build a
candidate first and point `TUI_VOICE_BUILD_DIR` at it; with no override it
checks `dist/gui-experimental.cjs`. The check does not rebuild or install the
bundle, start an app, open audio devices, or make a model call. Run it through
the [generated-output guard](STORAGE.md) on this checkout.

## Desktop Live conversation

Focused checks, then the full suites against a candidate build:

```powershell
node --test tests/live_desktop.test.ts tests/live_controller.test.ts
$env:VOICE_DESKTOP_SOURCE_PROBE="1"; node --test tests/desktop_speech.test.mjs   # main-process Live capture
# Candidate bundle (never overwrite dist/ before isolated acceptance):
$env:VOICE_BUILD="desktop-live-20261204"; $env:TUI_VOICE_BUILD_DIR="<scratch>\build"; npx --offline vite build
$env:TUI_VOICE_GUI_BUNDLE="<scratch>\build\gui-experimental.cjs"   # gui_harness / renderer_sandbox read this one
```

`tests/live_desktop.test.ts` drives the Desktop binding and window controller
with a fake Desktop context and a fake main Ipc: Off by default, cloud notice,
turn sent to the open chat, spoken summary, barge-in, OFF drain to the draft,
chat switch (including the same ID on another server), model/variant change,
remote server classified cloud, unconfirmed stop, hung interrupt, lost speech
event, busy chat, helper failure. `tests/gui_harness.test.mjs` drives the
candidate renderer bundle with a fake host. Check that the existing Voice
footer shows the newest whole words only in the original chat, leaves the
draft alone, and clears admitted text. The fake host does not establish that
packaged Desktop paints a native queued row. `tests/live_controller.test.ts`
and `tests/live_mode.test.ts` cover preview clearing and helper-ended recovery;
`tests/test_asr_worker_serve.py` checks that a departed client cannot end the
recognition worker. The pinned-chat
tests exercise same-ID cross-server switching, Home and drafts, Return/Off,
closing the original tab, model loss during a delayed preflight, and no text
or sends in the other chat. `tests/desktop_speech.test.mjs` checks the
loaded-main startup marker without starting an audio device. In
`tests/live_caption.test.ts` the TUI attaches to the documented
`session.composer.top` slot, hides outside its chat, fits narrow terminals,
keeps queued words visible until accepted and clears before draft recovery.
The tests use a fake TUI host; the packaged host's slot placement is checked
separately in the source for its released version.

For native queue admission, check distinct message IDs for normally finalized
turns, no submission of partials, no wake on busy or unknown status, and a wake
only for a confirmed idle submission. Exercise Stop and the exact idle
boundary without re-submitting already accepted text. Check that an
acknowledgement clears the preview but only matching delivery owns speech,
and a newer delivery retires the old reply. For Off, test ID-only withdrawal
on the original connection, recovery of known unsent or confirmed withdrawn
words once, and a check-chat notice for unknown results without automatic
mutating retry. Repeat with a typed reply already running and with the
original tab in the background. Test the unchanged TUI hold and caption
separately from Desktop queue admission.

The Desktop fast-preview source checks are in
`tests/test_live_conversation.py`: check earlier partials from committed
chunks, reuse of the results in the final, and skipped short cuts under load
with one bounded worker. With the original phrase chunking, the tests check
that enabling partial events alone leaves the recognizer input and final text
unchanged. These source checks do not measure speech-to-preview latency.
For that, use separately authorized isolated Desktop with fixed synthetic
input, a local model and silent playback. Observe the real Voice footer and
native queued row while an older reply is running, then check that each
queued item adds exactly one chat message. This still does not establish
physical-microphone or audible-playback quality.

`tests/desktop_speech.test.mjs`
"real processes" runs a harmless Node helper with a grandchild through main's
real teardown: `taskkill /T` on Windows, a process-group signal on POSIX. It
fails if `/T` is removed (Windows) or the group signal is disabled (Linux).
Test cleanup never signals a bare PID, since a reused PID could name an
unrelated process. `tests/fixtures/stop_exact.py` pins the process (a Windows
handle, or a Linux pidfd), proves that one of its arguments is **exactly** the
run's marker (the unique temp folder name, passed as its own argument; a
substring never counts), and only then ends it. Without that proof it ends
nothing and reports "unverified", which fails the test. Fixture paths are
native (`fileURLToPath`), so a checkout path with spaces works. Python is probed
once, as INSTALL.md describes: `TUI_VOICE_PYTHON`, then `python` or `py -3` on
Windows, `python3` or `python` elsewhere. Without Python 3, cleanup refuses. In the same
way, `tests/test_capture_job.py` holds every stand-in through
`Held(pid, token)` with the same whole-argument rule, and a failed check fails
the test instead of reading as "ended".
Run the POSIX leg from this directory on Linux or inside WSL:
`VOICE_DESKTOP_SOURCE_PROBE=1 node --test --test-name-pattern='real processes' tests/desktop_speech.test.mjs`
(and once more with `TUI_VOICE_BUILD_DIR` set to the candidate build instead of
the probe variable). Measured 2026-12-04: Node **460 / 459 pass / 0 fail / 1
skipped**, Python **323 run / 10 skipped**, exit 0; the POSIX leg passes on
WSL Ubuntu (Linux 6.18, Node 22.23). Write logs with `Out-File -Encoding utf8`.

For speech recovery, `tests/test_worker_state.py` runs fresh helpers with private
state and a fake launcher: one competing process, the 30-second delay after a
failure, a failed thread launch, and refusal of insecure storage on Windows and
POSIX. `tests/test_model_loading.py` checks that a failed save leaves the last
idle setting intact and returns a failed command; it also pauses a worker
startup and verifies a newly saved limit gets applied once it answers.
The speech relay and window
tests cover a single 105-second chunk, a stuck player, and rejected durations
without waiting 105 seconds. They also check that Desktop sends the original
sentence boundaries in a batch and that the helper begins preparing the next
sentence before the first finishes. The source and bundle window tests refuse
to open the microphone if main can listen but does not report protocol 2.
These checks do not measure playback timing.

## Current local status (2026-11-28)

Measured on this tree. These are local results on local files; none of them
is Desktop, audio, terminal-interface or provider proof.

| Check | Result |
| --- | --- |
| Voice Node suite, 26 files | **396 tests, 395 passed, 0 failed, 1 skipped**, exit 0 |
| Voice Python `-m unittest discover -s tests -p "test_*.py"` | **321 run, 10 skipped**, exit 0 |
| Scheduled offline `npx --offline bun test` / `bun run typecheck` | **67 passed, 0 failed, 305 assertions, 4 files**, exit 0; typecheck exit 0 |
| Strict TypeScript 5.9.3, 50 `.ts` files and the Desktop Solid JSX graph | Both exit **0**, no diagnostics |

The one skip is `dictation lifecycle: source renderer deadlines and stale RPCs
are scoped to the exact turn`. It passes on its own with
`VOICE_DESKTOP_SOURCE_PROBE=1`: **1 of 1**, exit 0.

### Checks that cannot be run non-disruptively

On the owner's 2026-11-27 direction (`docs/memory/non-disruptive-testing.md`),
this workstream does not take over the shared Desktop, send it input, or start
test chats. Until a check is separately authorised, record it as unverified,
never as passed and never as failed:

- the packaged Desktop build, and whether its loaded bundle is the one on disk;
- native dictation into the running app, and any assisted-Desktop run;
- read-aloud audio through the speakers;
- keybind behaviour inside the app (registration and the displayed shortcut are
  covered locally; live dispatch and conflicts are not);
- the microphone.

A local pass is never presented as Desktop proof.

**Desktop New Session:** the built-bundle harness covers the bottom **Start
dictation** button, draft-only insertion, and navigation isolation. Run
`node --test --test-name-pattern="New Session:" tests/gui_harness.test.mjs`
after building the GUI. In Desktop 2.3.2, the plugin SDK has no draft composer
handle, so this path uses the native editor's text-edit action, guarded by the
New Session slot and prompt-mode attributes. It does not run on shell textboxes.
The live check is to type a prefix before sending anything, start and stop
dictation from the button or the configured shortcut, and verify that the
transcript appears once after the prefix without sending. The harness does
not exercise Chromium's native edit command or the microphone.

**Desktop Voice Settings:** after building the GUI, run
`node --test tests/gui_harness.test.mjs tests/renderer_sandbox.test.mjs`.
The harness tests the registered native page, the pill and `/voices` routes,
all five tabs, writes and cleanup. In Desktop itself, open **Settings → Voice**
and the **Voice settings** pill row in turn; both should show the same page in
the native Settings sidebar without a Voice overlay.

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

Against a fresh Desktop bundle, run `tests/gui_harness.test.mjs` and
`tests/renderer_sandbox.test.mjs` with the guarded Node test runner. Those
checks exercise registration and the displayed shortcut, not live key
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
python -B tools/artifact_env.py --reserve-bytes 2000000 -- node --test tests/live_dictation.test.ts tests/live_controller.test.ts tests/live_draft.test.ts tests/draft_queue.test.ts tests/pending_buffer.test.ts
```

Use the detected Python 3 interpreter (`python3` on POSIX when available).
These source fixtures are synthetic; they do not run a model or exercise a
loaded Desktop/TUI. In a fresh Desktop build, run the routed bundle tests
`node --test tests/gui_dictation_bundle.test.mjs tests/gui_harness.test.mjs`
against that build. W2 still needs the separate Focusrite speech-plus-keyboard
take with a typed prefix, no annotation in the draft, and no submission.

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

The renderer waits at most 120 s for startup or 90 s after stop. Late
progress cannot extend a deadline. Pressing the pill, New Session footer,
or shortcut while stopping abandons the exact turn and drops its late final.
Neither route sends the draft.

For offline source checks without a bundle, set `VOICE_DESKTOP_SOURCE_PROBE=1`
and run the routed `node --test tests/desktop_speech.test.mjs
tests/stall_guard.test.ts` command. The source probe uses fake timers,
children, and sockets, and exercises the renderer transitions in memory.
For the stamped bundle, unset `VOICE_DESKTOP_SOURCE_PROBE` and run the full
suite, including backend IPC, the chat harness, New Session footer and
shortcut, and renderer sandbox. Live verification still requires testing
helper loss mid-transcription in the loaded Desktop.

Focused Python tests:

```bash
tools/artifact_env.py --reserve-bytes 2000000 -- \
  python3 -B -m unittest discover -s tests -p 'test_live_dictation.py' -v
```

`tests/live_draft.test.ts` uses Node's built-in test runner after bundling with
the existing esbuild; output belongs under `$TUI_VOICE_BUILD_DIR`. It checks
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
