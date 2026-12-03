# Architecture

`tui-voice` is a local OpenCode plugin with a TUI half and a Desktop GUI half.
It has no server part and no network service of its own beyond the loopback
worker transport described below.

## Files

| Path | Responsibility |
| --- | --- |
| `tui.tsx` | Plugin registration, footer button, settings dialog, dictation state, pending-draft queue, read-aloud subscription |
| `voice_helper.py` | Local microphone capture (ffmpeg), silence detection, RMS report, local Whisper transcription, local Kokoro speech, cloned-voice management, warm-worker control |
| `audio_backend.py` | Platform audio differences: ffmpeg discovery, device enumeration/selection, capture arguments, output paths, playback tool, WAV scratch directory |
| `tts_worker.py` | Persistent local Kokoro worker: loads the pinned ONNX voice once and serves chunks over a private AF_UNIX socket; applies OpenVoice when a `clone:` voice is selected |
| `openvoice_clone.py` | OpenVoice v2 ONNX tone-color conversion and reference embedding cache |
| `clone_store.py` | Cloned-voice library location, `clones.json` validation and atomic writes |
| `voices.ts` | Shared curated Kokoro voice list for the TUI and Desktop surfaces |
| `src/gui.tsx`, `src/main.ts` | Desktop composer pill, commands and voice library; main owns the local helper children |
| `package.json` | `./tui` and `./gui-experimental` entrypoints |
| `README.md` | Product page for users |
| `INSTALL.md` | Install guide: global vs project-local scope |
| `rules.md` | Current owner contract |
| `HANDOFF.md` | Current state and limits |
| `docs/` | This documentation |

The TUI half is loaded globally from `~/.config/opencode/cli.json` by absolute
path. The Desktop half is the `./gui-experimental` export and is loaded by the
Desktop host; both share the helper, the voice list and the warm workers.

## Load and registration

`tui.tsx` exports a `Plugin.define` with id `tui.voice` and:

- a `prompt.footer` slot containing one compact rounded panel in the existing footer row: status
  circle, `🎙`, a divider, and the speaker;
- a command layer with `Ctrl+Alt+V`, `F9`, `/dictate`, settings (`Ctrl+Alt+S`),
  and microphone selection;
- a `session.text.ended` subscription for read-aloud;
- no app-wide route and no floating overlay.

The footer button is intentionally in the **prompt footer**. A fresh TUI is
required after adding or moving the plugin; `/reload` does not hot-add a new
TUI-only plugin path.

## Dictation flow

```
footer button / F9 / Ctrl+Alt+V / /dictate (home or `/new`)
        │
        ▼
ensure a session exists (create + navigate if needed)
        │
        ▼
prewarm ASR worker (fire-and-forget)
        │
        ▼
voice_helper.py dictate
  ffmpeg capture → 16 kHz mono PCM pipe (no audio file)
  WSL2: DirectShow audio; Linux: pulse source or ALSA device
  stays on through pauses and long turns
  second mic press sends SIGUSR1 → ffmpeg stops capture
        │
        ▼
live_dictation.py (concurrent with capture)
  one ASR request in flight, requests capped at eight seconds
  warm AF_UNIX request → Whisper base.en
  cold service fallback if the worker is absent
  commit phrases and replace live hypotheses without preview backlog
        │
        ▼
queueDraft / flushPending
  live_draft.ts → footer-anchored native composer updates
  if composer absent → retain latest text for that session
```

- The dictated transcript is never sent by the dictation path. Native editor
  mutations revise only owned text; no synthetic stdin input or global
  first-editor search is used.
- A second press while listening sends SIGUSR1 after an explicit readiness
  handshake and finalizes the last hypothesis. No silence/turn-duration/helper
  lifetime cutoff is applied. A no-PCM watchdog reports a genuinely stuck device;
  silent PCM still counts as healthy capture.
- If a reply starts or is already running, the draft is inserted when the TUI
  exposes the message box again. Changing sessions retains the pending draft
  for its originating chat rather than inserting it into another chat.

## Read-aloud flow

```
OpenCode session.text.ended
        │
        ▼
current session check + read-aloud setting
        │
        ▼
speechQueue → voice_helper.py say
  warm TTS chunk request → Kokoro WAV → local speakers
  cold service fallback in CPU mode; explicit GPU mode reports failure
```

- Only completed assistant text for the currently open session is spoken.
- The speech queue serializes replies and waits while a dictation turn is active.
- Read-aloud can be turned off in settings or by the footer `🔊` / `🔇`
  button. Muting stops the active helper `say` process immediately and records the
  current speech chunk; unmuting resumes with `say --start-chunk N`. The voice is
  selectable (Heart, Velvet, English Rose, Dora).
- `voice_helper.py say` writes `tui-voice-speech.json` before each chunk so the
  plugin can resume the interrupted position.
- Read-aloud and dictation both use the same local models; no audio or speech
  request leaves the machine.

## Warm workers

Both models stay loaded between turns. The plugin starts them in the background
at setup and again before each dictation or reply, so an idle-exited worker is
restored before the model is needed.

| Worker | Model | Socket | Idle exit |
| --- | --- | --- | --- |
| ASR | Whisper `base.en`; whisper.cpp Vulkan server on native Windows, else faster-whisper int8 on 8 CPU threads | `$XDG_RUNTIME_DIR/tui-voice/asr.sock` | 30 min |
| TTS | Kokoro FP32 on CPU; FP32 also used for explicitly selected MIGraphX | `$XDG_RUNTIME_DIR/tui-voice/tts.sock` | 30 min |

- Sockets are AF_UNIX, mode `0600`, inside a uid-owned `0700` directory. Only the
  same user can connect. On native Windows the Vulkan backend adds a loopback
  HTTP child with a random request path; it binds `127.0.0.1` only, and audio
  stays in the multipart body (no temp WAV). The worker stops it on exit.
- The TTS worker serves status while a chunk is synthesizing, so a second start
  cannot race a busy worker.
- `voice_helper.py warm --start|--status|--stop` manages both. Starts are
  serialized with a lock file.
- ASR and default CPU TTS requests retain the cold service fallback. With
  `TUI_VOICE_TTS_PROVIDER=migraphx`, a missing/failed GPU worker or an older CPU
  worker produces an error; it cannot silently enter the cold CPU TTS path.
- Replies are split into ~420-character chunks before synthesis, so the first
  audio starts sooner, mute/resume is more precise, and one long ONNX request
  cannot inflate worker memory.
- The TTS worker disables the ORT CPU memory arena for the same reason; measured
  RSS stayed near 300 MB across repeated long replies.
- TTS selects its ONNX execution provider explicitly. CPU remains the default;
  MIGraphX requires AMD's compatible runtime and a successful GPU inference
  check. Under WSL, GPU compute uses `/dev/dxg`; absent `/dev/kfd` or `/dev/dri`
  does not establish that an RX 7900 XT is unavailable. See
  [AMD GPU setup](AMD_GPU.md) and [AMD's WSL guide](https://rocm.docs.amd.com/projects/radeon-ryzen/en/docs-7.2.1/docs/install/installrad/wsl/howto_wsl.html).
- The selected ONNX model and `voices-v1.0.bin` must have SHA-256 entries in the
  existing `VOICE_DIR/neural-models.json`. Every manifest entry is still checked
  at startup. No inference path downloads models or packages.

## Cloned voices

Cloned voices reuse the warm TTS worker instead of adding a second speech
engine:

```
text ──▶ Kokoro (selected base voice) ──▶ float PCM 24 kHz
                                             │
                                             ▼
                 OpenVoice v2 tone-color converter (ONNX, CPU)
                 source timbre ◀─ Kokoro output
                 target timbre ◀─ reference WAV embedding
                                             │
                                             ▼
                                  22.05 kHz mono WAV
```

- A clone is addressed as `clone:<id>`; `tts_worker.py` validates the id, loads
  the reference embedding (cached by file mtime), and converts only when that
  voice is selected. Preset voices never load the converter.
- `tools/install_openvoice.py` provisions the two pinned ONNX files
  (`tone_ref_encoder.onnx`, `tone_converter.onnx`, MIT, from
  `TigreGotico/voiceclonnx-openvoice-v2`) with SHA-256 verification. Without
  them `clone list` reports `models: false` and the UI offers a one-time setup;
  preset read-aloud is unaffected.
- `clone_store.py` owns the library location and `clones.json`. It accepts only
  a bare `.wav` file name, drops entries whose file is missing, and writes the
  index atomically. References are 22.05 kHz mono 16-bit; `voice_helper.py`
  trims them and rejects quiet, short, silent, or clipping samples.
- The recording and conversion stay local. The Desktop dialog drives it through
  Ipc; main owns the helper child, so closing the dialog or window stops the
  microphone. No reference audio or transcript is uploaded.


## Settings

Settings are stored by OpenCode under the `tui-voice` storage key and apply
globally. The dialog writes them through the storage update function; the recorder
reads the current values at the start of each turn.

Fields:

| Field | Meaning |
| --- | --- |
| `mic` | explicit capture device (description or raw id), empty = automatic |
| `threshold` | sustained (RMS) local recognition noise gate in dB; never auto-stops capture |
| `gain` | output gain in dB |
| `readAloud` | speak completed replies |
| `voice` | Kokoro preset id |

Legacy saved `seconds`/`silence` keys are ignored. Their settings controls are
removed; dictation is manual on/off.

The dialog is a centered `large` OpenCode dialog using
`theme.surface("dialog")`, a rounded panel, native selected-row colors, and a
footer with keyboard hints. It is not a full-screen route.

## Dependency bootstrap

`platform_deps.py` reads `/etc/os-release` (WSL2 is detected first) and maps the
distribution to `apt-get`, `dnf`, `pacman`, `zypper`, `apk` or WinGet. The
allow-list is small: `ffmpeg` is required, `pactl` and `arecord` only improve
device names. Installs are argv lists with the manager's non-interactive flags,
run directly as root or through `sudo -n`; with no privileges the exact command
is returned instead. `TUI_VOICE_AUTO_INSTALL=0` disables the automatic path.
`voice_helper.py doctor` prints the same report, and `ffmpeg()` retries once
after a successful install.

## Speech stack provisioning

`setup_stack.py` makes a new machine self-sufficient. It downloads the pinned
Kokoro and Whisper files into `voice/models/`, verifies every SHA-256, creates
`service/.venv`, `voice/.venv` and `voice/.asr-venv`, and writes the adapter
modules from `stack/` (`web_voice.py`, `asr-worker.py`, `voices.py`,
`neural-models.json`, `asr-models.json`). Paths come from the two configured
folders, whatever they are called; nothing assumes `service/` and `voice/` are
siblings.

**Managed vs user-owned.** A stack is plugin-managed when it lives under the
plugin data directory (or `--root` is given). Managed virtualenvs are ready only
when their `.tui-voice-ready` JSON marker lists exactly the pinned requirements;
the marker is deleted before `pip install` and written only after it succeeds, so
an interrupted install cannot look ready. A user-owned stack is never deleted or
pip-installed into without `--force --force-user-stack`, and explicit
`TUI_VOICE_*_PYTHON` interpreters replace the matching virtualenv entirely.

The pinned packages support CPython 3.10–3.13 (including the audio decoder
stack: `av`, `ctranslate2`, `tokenizers`). The installer selects a compatible
interpreter; with none available it downloads a SHA-256-pinned standalone `uv`
and lets it fetch CPython 3.12. Hosts without glibc 2.28+ wheels (musl/Alpine)
are refused with an explanation. A per-user lock allows one installer at a time;
progress goes to `setup.log` and events to `voice.log`. The TUI runs
`setup_stack.py --install` in the background when `doctor` reports the stack
missing and `TUI_VOICE_AUTO_INSTALL` is enabled, then toasts the result.

## Configuration

`voice_config.py` is the single source of truth for stack paths, interpreters and
audio overrides. Resolution order: environment variable, then
`~/.config/tui-voice/config.json` (`$TUI_VOICE_CONFIG`), then the plugin-owned
data directory `~/.local/share/tui-voice/{service,voice}`. No repository is
named anywhere in the defaults; a missing stack produces an actionable error
instead of a traceback.

`tui.tsx` calls `voice_config.py --python` so the TUI, helper and workers agree
on the interpreter. `voice_helper.py` and `tts_worker.py` import the same module.

## Audio backend

`audio_backend.py` owns every platform difference; the rest of the helper only
knows public device names and a blocking `play`.

| | WSL2 | Native Linux |
| --- | --- | --- |
| Platform detection | `WSL_DISTRO_NAME`/`WSL_INTEROP`, or `microsoft` in `/proc/version` | everything else |
| ffmpeg | `TUI_VOICE_FFMPEG`, `ffmpeg.exe` on `PATH`, `where.exe`, then WinGet/Program Files under the live `%LOCALAPPDATA%`/`%ProgramFiles%` | `TUI_VOICE_FFMPEG`, then `ffmpeg` on `PATH` |
| Capture input | `-f dshow -i audio=<device>` | `-f pulse -i <source>`, or `-f alsa -i plughw:C,D`; `TUI_VOICE_CAPTURE` forces a backend |
| Device list | DirectShow audio device names | `pactl -f json list sources`, then `pactl list short sources`, then `arecord -l`, then the server default |
| Device names | DirectShow names as-is | source descriptions; duplicates carry ` (technical id)`; raw ids also accepted |
| Output path | `wslpath -w` Windows path | local path unchanged |
| Playback | PowerShell `Media.SoundPlayer` `PlaySync()`; `powershell.exe` found through `%SystemRoot%` | `TUI_VOICE_PLAYER`, `pw-play`, `paplay`, `aplay`, then `ffplay`; all block until done |
| WAV scratch | Windows `%TEMP%` | `$XDG_RUNTIME_DIR/tui-voice` (`0700`), or `$TMPDIR/tui-voice-<uid>` |

Automatic microphone selection prefers real hardware inputs: focusrite and
explicit `mic`/`microphone` names gain weight, while monitor, loopback,
StreamMix, stereo-mix, wave-out and steam sources are penalised. On native Linux
the OS default source (`pactl get-default-source`) gains a scoring bonus when it
is a real input, while a virtual default (monitor, loopback, StreamMix) still
loses to hardware. Every player and capture process is a child of the helper, so
stopping read-aloud still works by stopping that helper.

PipeWire/PulseAudio detection does not require `pactl`: a `PULSE_SERVER` or
`$XDG_RUNTIME_DIR/pulse/native` socket is enough, which keeps minimal Debian
installs working through `paplay` and `-f pulse`.

## Dependencies

| Dependency | Default | Override |
| --- | --- | --- |
| Local speech service | `~/.local/share/tui-voice/service` | `TUI_VOICE_SERVICE` or `service` in the config file |
| Voice models and worker runtimes | `~/.local/share/tui-voice/voice` | `TUI_VOICE_VOICE_DIR` or `voice` |
| Python with the service | `service/.venv/bin/python` when present, else `python3` | `TUI_VOICE_PYTHON` |
| Warm ASR Python | `voice/.asr-venv/bin/python` | `TUI_VOICE_ASR_PYTHON` |
| Warm TTS Python | `voice/.venv/bin/python` | `TUI_VOICE_TTS_PYTHON` |
| TTS execution provider | `cpu`; opt in with `migraphx` | `TUI_VOICE_TTS_PROVIDER` |
| TTS model | CPU and MIGraphX: `kokoro-v1.0.onnx` (FP32); INT8 is opt-in | `TUI_VOICE_TTS_MODEL` (absolute or relative to `voice/models`) |
| Cloned voices | `%LOCALAPPDATA%\tui-voice\voices` or `$XDG_DATA_HOME/tui-voice/voices` | `TUI_VOICE_CLONE_DIR` |
| OpenVoice models | `%LOCALAPPDATA%\tui-voice\tools\openvoice-onnx` or `$XDG_DATA_HOME/tui-voice/tools/openvoice-onnx` | `TUI_VOICE_OPENVOICE` |
| whisper.cpp Vulkan tools | `%LOCALAPPDATA%\tui-voice\tools\whisper-vulkan` | `TUI_VOICE_WHISPER_CPP` |
| Worker idle lifetime (model unload) | 1800 seconds; the **Unload voice models when idle** setting overrides it | `TUI_VOICE_WARM_IDLE` |
| ASR worker threads | physical cores (max 8) | `TUI_VOICE_ASR_THREADS` |
| TTS worker threads | 8 | `TUI_VOICE_TTS_THREADS` |
| ASR socket | `$XDG_RUNTIME_DIR/tui-voice/asr.sock` | `TUI_VOICE_ASR_SOCKET` |
| TTS socket | `$XDG_RUNTIME_DIR/tui-voice/tts.sock` | `TUI_VOICE_TTS_SOCKET` |
| ffmpeg | WSL2: WinGet auto-discovery. Linux: system `ffmpeg` | `TUI_VOICE_FFMPEG` |
| Playback tool | Linux: auto-detected local player | `TUI_VOICE_PLAYER` |
| Capture backend | pulse when a server is reachable, else ALSA | `TUI_VOICE_CAPTURE` (`pulse`/`alsa`) |
| Windows interop tools | Discovered from the live install | `TUI_VOICE_CMD`, `TUI_VOICE_POWERSHELL` |
| Microphone | automatic real-input selection | `TUI_VOICE_MIC` |
| Error log directory | `~/.local/state/tui-voice` | `TUI_VOICE_LOG_DIR` |

The paths are local. Speech never uses a cloud service, ADB, or Control Center
API. Optional Live Conversation sends only finalized text turns to the model
selected in OpenCode; `opencode_live.ts` classifies that model's endpoint as
local (loopback, or RFC1918/ULA behind `TUI_VOICE_LIVE_ALLOW_PRIVATE=1`) or cloud,
and the TUI shows a cloud notice when turns and replies leave the machine. Audio
and speech processing stay local either way.

## Error log

Both the plugin and the helper append JSON lines to
`~/.local/state/tui-voice/voice.log` (`$XDG_STATE_HOME` respected). The file rolls
to `voice.log.1` at 1 MB. Logged fields include the time, PID, level, message,
recording path, chunk counts, and a bounded traceback for helper failures.
`TUI_VOICE_LOG_DIR` overrides the directory.

### Log bounds and retention

Every rotated log uses the shape proven in
`plugins/goal-auto-resume/src/rotation.ts`: rename the active file to `.1`, shift
older backups down, delete only the oldest whole file, never truncate a line.
The plugin copies that shape in `src/log_rotation.ts` (it must work without any
other plugin), and the Python writers share `log_rotation.py`. A single line
longer than a cap is written whole, so the active file can pass its cap by one
line.

| Log | Writers | Cap and backups | Retention | Choice |
| --- | --- | --- | --- | --- |
| `<state dir>/voice.log` + `voice.log.1` | `tui.tsx`, `setup_stack.py`, `voice_helper.py` | 1 MB per file + 1 backup (≤ 2 MB) | Most recent two whole files. The oldest whole file is replaced on rotation; no line is split. All three writers use the same 1 MB rule. | rotate |
| `<state dir>/setup.log` + `setup.log.1` | `tui.tsx` `background()` (installer stdout/stderr) | 2 MB per file + 1 backup (≤ 4 MB) | Most recent installer run's output; older whole file replaced. A child still holding an old descriptor keeps writing into the backup, where the output remains. | rotate |
| `<runtime dir>/tts-startup.log` + `.1` | `tts_worker.py --start` | 1 MB per file + 1 backup (≤ 2 MB) | Most recent worker startup output, including crashes; older whole file replaced. | rotate |
| `<voice dir>/server.log` | `stack/asr_worker.py` Vulkan engine | unlinks past 2 MB (pre-existing) | Current engine output; the old text is intentionally discarded when it exceeds 2 MB. | unchanged — already bounded |

`tests/log_rotation.test.ts` and `tests/test_log_rotation.py` prove each cap,
the single-backup limit, and that the newest line remains in the active file.

Typical entries:

- `recorded` — capture result, device, bytes, RMS.
- `transcribed` — chunks, warm/cold count, duration, elapsed, characters.
- `error` — helper crash, chunk failure, worker start failure, plugin catch.
