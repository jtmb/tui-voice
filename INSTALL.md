# Install tui-voice

## Platform status (2026-11-21)

Native **Windows x64**, **WSL2** and **native Linux** are supported for speech:

- Windows uses the dshow microphone family, PowerShell `Media.SoundPlayer`
  playback, a loopback+token IPC transport (no `AF_UNIX`), `%LOCALAPPDATA%`
  data/state roots and `Scripts\python.exe` virtualenvs. A pinned,
  SHA-256-verified ffmpeg 9.0.2 build is downloaded without administrator
  rights when none is present.
- WSL2 and native Linux keep the existing PipeWire/PulseAudio/ALSA paths,
  distro packages and `$XDG_RUNTIME_DIR` sockets.
- Windows **ARM64** is refused with an explanation until the pinned
  `onnxruntime`/`ctranslate2` win-arm64 wheels are verified.

Both Desktop and the terminal interface (TUI) need the same local
Whisper/Kokoro speech stack.

## 1. Choose one global registration

**Desktop uses global discovery.** It also makes the terminal plugin available.
For **terminal-only** use, either use global discovery or keep the checkout
outside discovery and add one entry in global `cli.json` instead.

> **Agent:** follow the [setup dry run](setup.md#2-dry-run-no-writes). Show the
> owner any old registrations and get approval before changing them. Keep
> OpenCode closed during setup. Do not open, reload, restart or test the running
> app without separate owner approval.

Never use both routes, a project-local registration, or a server
`opencode.json(c)` entry for Voice. Replace a legacy registration only with the
owner's approval, and preserve the checkout.

## 2. Prerequisites

| Requirement | Notes |
| --- | --- |
| **Windows 11 x64, WSL2 or Linux** | WSL2 uses the Windows microphone and speakers. Any current Linux distribution works; Debian 12+, Ubuntu 22.04+, Fedora and Arch are the tested shapes. Native Windows uses dshow and PowerShell playback; ARM64 is refused. |
| **OpenCode TUI** with TUI plugin support | Verified on v2.2.6. |
| **ffmpeg** | Installed automatically on first run for the detected OS. WSL2 installs the Windows build with WinGet; native Windows downloads the pinned SHA-256-verified build without admin. |
| **Local audio server** | Linux: PipeWire or PulseAudio. ALSA is the fallback. Windows needs no server. Nothing is uploaded. |
| **Python 3.10–3.13** | Runs the helper. Windows: python.org CPython or the `py` launcher (`python`/`py`); Microsoft Store's python alias is rejected. The speech stack's own virtualenv is used when one is configured. |
| **Speech models** | Whisper and Kokoro models plus three virtualenvs, installed automatically on first run (about 500 MB of models plus about 1.2 GB of Python packages, once). Point the plugin at your own stack instead if you already have one. |

No cloud account, API key, or network service is used for speech. Audio and
speech models stay local. Live Conversation uses only the model already selected
in OpenCode; if that model is remote, finalized speech turns and replies leave
the machine (the TUI says so) while audio still never does.

### Dependencies are detected and installed for you

The plugin reads `/etc/os-release` (or detects WSL2) and installs only the
packages it needs, with the distribution's own non-interactive flags:

| Detected OS | Package manager | Packages |
| --- | --- | --- |
| Debian, Ubuntu, Raspbian, Mint | `apt-get` | `ffmpeg`, optional `pulseaudio-utils`, `alsa-utils` |
| Fedora, RHEL, Rocky, Alma | `dnf` | `ffmpeg`, optional `pulseaudio-utils`, `alsa-utils` |
| Arch, Manjaro, CachyOS | `pacman` | `ffmpeg`, optional `libpulse`, `alsa-utils` |
| openSUSE | `zypper` | `ffmpeg`, optional `pulseaudio-utils`, `alsa-utils` |
| Alpine | `apk` | `ffmpeg`, optional `pulseaudio-utils`, `alsa-utils` (audio only; see the speech note in section 4) |
| WSL2 | WinGet | `Gyan.FFmpeg` (Windows build) |
| Windows x64 | none (no admin) | pinned ffmpeg 9.0.2 zip, SHA-256 verified, into `%LOCALAPPDATA%\tui-voice\tools` |

The check runs at TUI startup and again on the first capture that finds ffmpeg
missing. On Linux and WSL2 it needs root or passwordless `sudo`; when neither is
available the plugin stops and prints the exact command to run. On native
Windows nothing is elevated: the pinned build is downloaded into the plugin's
own tools directory. Nothing else is installed, no package is upgraded, and the
list above is the whole allow-list.

```bash
python3 voice_helper.py doctor                 # what is detected and missing
python3 voice_helper.py doctor --install       # install required packages
python3 voice_helper.py doctor --install --all # also the optional helpers
TUI_VOICE_AUTO_INSTALL=0                       # disable automatic installs
```

On Windows use `python` or `py -3` in place of `python3`.

## 3. Register the checkout globally

- **Global discovery (required for Desktop):** use the checkout already under
  `~/.config/opencode/plugins/` (or `$XDG_CONFIG_HOME/opencode/plugins/` on
  Linux/WSL2). If the checkout is elsewhere, follow the
  [global link or Windows junction commands](setup.md#3-apply). Do not copy the
  checkout, replace an existing entry, or add a `cli.json` entry as well.
- **Alternative for terminal-only use:** keep the checkout outside discovery.
  Back up `~/.config/opencode/cli.json` (or `$XDG_CONFIG_HOME/opencode/cli.json`)
  and merge one checkout directory into its `plugins` array. Preserve every
  unrelated setting and existing entry. A relative path is relative to
  `cli.json`, not the current project. For example, if the checkout is at
  `~/repos/tui-voice` and `cli.json` is in the default config directory, merge
  `"../../repos/tui-voice"` into `plugins`.

Finish the speech install before any approved live verification. For a newly
added or moved TUI plugin path, use a fresh TUI process; `/reload` is not enough.

## 4. Speech models

`tui-voice` needs Whisper and Kokoro models plus three virtualenvs. It installs
them itself: pinned files with SHA-256 verification, then the adapters and
workers it drives. Users never download models by hand.

**Agents: run `python3 setup_stack.py --install` yourself, and wait for it to print
`ready`, before any owner-approved live check.** If the TUI is the first
thing to find the stack missing, it installs in the background (the toast says
"Installing local speech models") and dictation or read-aloud report that the
models are still installing until "Local speech is ready" appears. You can also
run it yourself:

```bash
python3 setup_stack.py                # what is missing
python3 setup_stack.py --install      # download models, create venvs, write adapters
python3 setup_stack.py --install --selftest
python3 setup_stack.py --install --models-from /path/to/existing/models
```

It installs into `~/.local/share/tui-voice/{service,voice}` on Linux/WSL2 and
`%LOCALAPPDATA%\tui-voice\{service,voice}` on Windows, unless you configured
another stack. About 500 MB of models and roughly 1.7 GB on disk once the
virtualenvs exist. The pinned packages support **Python 3.10–3.13**; the
installer picks a compatible interpreter. When the host only has a newer Python
(Fedora 45 ships 3.15, Arch 3.14) it downloads a pinned, SHA-256-verified
standalone `uv` into the plugin's `tools/` directory and lets it fetch
CPython 3.12.

**Supported for the speech stack:** glibc 2.28+ on x86_64 or aarch64 (Debian,
Ubuntu, Fedora/RHEL, Arch, openSUSE), WSL2, and native Windows x64 with
`Scripts\python.exe` virtualenvs. **Alpine (musl) and Windows ARM64 are not
supported** for speech because `onnxruntime` and `ctranslate2` publish no
matching wheels; `setup_stack.py` stops with an explanation, and you can still
point the plugin at your own stack.

Only one installer runs at a time (a second one reports `busy`). Its output goes
to `~/.local/state/tui-voice/setup.log`. A stack under the plugin data directory
is plugin-managed and verified against its pinned requirements; a stack you
provide elsewhere is never deleted or pip-installed into unless you pass
`--force --force-user-stack`.

Disable automatic provisioning with `TUI_VOICE_AUTO_INSTALL=0`.

### Native Windows GPU transcription (AMD/Intel/NVIDIA)

The pinned `faster-whisper` model runs on the CPU on Windows. For GPU
transcription install the pinned whisper.cpp Vulkan server and its ggml model.
It needs a GPU driver with Vulkan support; NVIDIA does not need CUDA:

```powershell
python tools/install_vulkan_asr.py
```

It downloads `whisper-server.exe` (Vulkan, Windows x64) and
`ggml-base.en.bin` under `%LOCALAPPDATA%\tui-voice\tools\whisper-vulkan`,
verifies both SHA-256 values, and writes nothing outside that directory. The
ASR worker picks it up on its next start and reports `device: vulkan`; without
it the worker keeps the faster-whisper CPU model. `server.log` in the install
directory names the GPU that whisper.cpp selected. On an RX 7900 XT the same
6.5 s fixture took 0.09-0.13 s on Vulkan versus 0.82-1.04 s on CPU.

Kokoro read-aloud stays on the CPU on Windows, including with NVIDIA. On AMD,
its ONNX decoder contains `ConvTranspose` nodes that DirectML rejects with
`80070057`, a known upstream limitation. The transcription path is the one
that benefits from the GPU.

### Cloned voices (optional)

Cloned voices keep Kokoro as the base speaker and apply the timbre of a short
reference recording with OpenVoice v2's tone-color converter. Both model files
are pinned ONNX (MIT license, `myshell-ai/OpenVoice`); there is no torch,
MeloTTS or cloud call.

```powershell
python tools/install_openvoice.py
```

That downloads about **125 MB** into
`%LOCALAPPDATA%\tui-voice\tools\openvoice-onnx` (or
`~/.local/share/tui-voice/tools/openvoice-onnx`) and verifies both SHA-256
values. The Desktop dialog offers the same one-time **Set up** action when the
files are missing; cloning stays disabled until they exist.

- References live under `%LOCALAPPDATA%\tui-voice\voices` (or
  `$XDG_DATA_HOME/tui-voice/voices`, override `TUI_VOICE_CLONE_DIR`): one
  22.05 kHz mono WAV per voice plus `clones.json`.
- Recording or importing rejects samples under 3 s, over 60 s, mostly silence,
  too quiet, or clipping, so a bad reference fails where the user can fix it.
- Only clone a voice you have permission to use. The reference never leaves the
  machine, but the output can imitate a real person.
- Conversion runs on the CPU and adds roughly a second per spoken sentence.

### Use your own stack instead

Anything that satisfies this contract works; nothing else is required:

| Setting | What it must provide |
| --- | --- |
| `service` | A directory on `PYTHONPATH` with `web_voice.py` exposing `WebVoice.transcribe` and `WebVoice.speak`, plus an optional `.venv/bin/python` (`Scripts\python.exe` on Windows). |
| `voice` | `models/` with the Kokoro and Whisper files, `neural-models.json`, `voices.py`, `asr-worker.py`, `.asr-venv/bin/python` and `.venv/bin/python` (`Scripts\python.exe` on Windows). |

Create `~/.config/tui-voice/config.json` (or
`$XDG_CONFIG_HOME/tui-voice/config.json`):

```json
{
  "service": "/srv/speech/service",
  "voice": "/srv/speech/voice"
}
```

```bash
mkdir -p ~/.config/tui-voice
chmod 700 ~/.config/tui-voice
$EDITOR ~/.config/tui-voice/config.json
```

The file is read as UTF-8 with or without a byte-order mark (Windows
PowerShell 5's `Set-Content -Encoding utf8` adds one). A file that is not valid
JSON is reported by `voice_helper.py doctor` and ignored, so its `mic` and paths
do not apply.

Environment variables override the file. When neither is set, the plugin uses
its own data directory, `~/.local/share/tui-voice/service` and
`~/.local/share/tui-voice/voice` (or `$XDG_DATA_HOME`; on Windows
`%LOCALAPPDATA%\tui-voice\{service,voice}`), which is exactly what
`setup_stack.py` populates.

| Setting | Environment variable | Default |
| --- | --- | --- |
| Speech service directory | `TUI_VOICE_SERVICE` | `~/.local/share/tui-voice/service` |
| Models and worker runtimes | `TUI_VOICE_VOICE_DIR` | `~/.local/share/tui-voice/voice` |
| Config file | `TUI_VOICE_CONFIG` | `~/.config/tui-voice/config.json` |
| Helper interpreter | `TUI_VOICE_PYTHON` | `service/.venv/bin/python`, else `python3` (`Scripts\python.exe`, `python` on Windows) |
| Warm Whisper interpreter | `TUI_VOICE_ASR_PYTHON` | `voice/.asr-venv/bin/python` (`Scripts\python.exe` on Windows) |
| Warm Kokoro interpreter | `TUI_VOICE_TTS_PYTHON` | `voice/.venv/bin/python` (`Scripts\python.exe` on Windows) |
| ffmpeg | `TUI_VOICE_FFMPEG` | Windows: pinned `tools\ffmpeg-9.0.2\bin\ffmpeg.exe`, then WinGet / `where.exe`. WSL2: WinGet / `where.exe`. Linux: `ffmpeg` on `PATH` |
| Playback tool | `TUI_VOICE_PLAYER` | Windows: PowerShell `Media.SoundPlayer`; Linux: `pw-play`, `paplay`, `aplay`, `ffplay` |
| Capture backend | `TUI_VOICE_CAPTURE` | `pulse` when a server is reachable, otherwise `alsa` |
| Microphone | `TUI_VOICE_MIC` | Automatic; prefers a real hardware input |
| Kokoro backend | `TUI_VOICE_TTS_PROVIDER` | `cpu` |
| Kokoro model | `TUI_VOICE_TTS_MODEL` | `kokoro-v1.0.onnx` (FP32) |
| WSL interop tools | `TUI_VOICE_CMD`, `TUI_VOICE_POWERSHELL` | Discovered from the live Windows install |

Check what the plugin resolved before starting the TUI:

```bash
python3 voice_config.py --json
```

It prints both directories, the interpreters it will use, any audio overrides,
and `config_error` when the config file is unreadable.

`TUI_VOICE_PLAYER` is split into a command and its arguments. The WAV path is
appended last, or substituted for `{file}` anywhere in the command:

```bash
TUI_VOICE_PLAYER="mpv --no-video"          # mpv --no-video <wav>
TUI_VOICE_PLAYER="mpv {file} --no-video"   # mpv <wav> --no-video
```

Any player you choose must block until playback finishes, so stopping read-aloud
can stop it. Leave it unset to use the detected local player.

## 5. First run

With separate owner approval for a live check, open a TUI chat session. The
footer shows one compact panel: status circle, `🎙`, a divider, then `🔊`.

| Action | Control |
| --- | --- |
| Start / stop dictation | Footer `🎙`, `F9`, `Ctrl+Alt+V`, or `/dictate` |
| Toggle read-aloud and stop playback | Footer `🔊`/`🔇`, `F10`, or `Ctrl+Alt+M` |
| Replay the last reply | `/read-last` |
| Recover the last transcript | `/voice-text` |
| Settings | `Ctrl+Alt+S` |

With the owner's microphone permission, press `F9`, speak, and watch the words
appear in the message box as you speak.
Dictation stays on until you press `F9` or the mic again — pauses do not stop it.
Review the draft and send it yourself; **dictation is never sent
automatically**.

## 6. Verify

- `python3 voice_config.py --json` shows both stack directories, no
  `config_error`, and the interpreters you expect.
- `python3 voice_helper.py devices` lists your inputs; the first one is the
  automatic choice.
- **Global discovery only:** with owner approval, `opencode plugin list` should
  show the checkout once.
- **Terminal-only `cli.json` route:** confirm one Voice entry in the file and
  no discovery registration. With owner approval, verify that a fresh TUI
  outside the checkout shows one rounded Voice footer panel. Do not use the
  server's `opencode plugin list` for this route.
- With microphone permission, `F9` turns the circle amber `●` and inserts text
  into the message box.
- In an approved TUI check, `F10` stops any current read-aloud and toggles the
  `🔊`/`🔇` icon. Test audible playback only with owner permission.

If something fails, see [Troubleshooting](docs/TROUBLESHOOTING.md) or the log at
`~/.local/state/tui-voice/voice.log`.

## Upgrade

```bash
cd /path/to/tui-voice
git pull
```

Then fully restart the TUI. Settings are preserved; saved pause/maximum-turn
values from before v0.2.0 are ignored because dictation is now manual on/off.

## Uninstall

- **Global discovery:** unlink only the symlink or junction you added. If the
  checkout itself is in the global plugin directory, move it out; do not delete
  it or its tracked Desktop bundle.
- **Terminal-only `cli.json`:** remove only the checkout entry you added from
  the global file. Preserve unrelated settings and plugin entries.
- With the owner's approval, verify removal using the
  [setup rollback steps](setup.md#5-roll-back). Keep the managed models, logs,
  and any owner-provided stack by default.

If switching between the two global routes, remove the old registration before
adding the new one. Never leave both enabled.
