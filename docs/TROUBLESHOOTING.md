# Troubleshooting

## Plugin is missing or looks stale

- Confirm `~/.config/opencode/cli.json` contains the absolute path of this
  checkout (run `pwd` in the repository).
- Run `opencode plugin list`.
- A TUI-only plugin added or moved on disk is not picked up by `/reload` alone.
  **Close the TUI completely and reopen it.**
- If a TUI was already running when the path changed, it may still hold the old
  generation. Reopening is the reliable fix.

## Desktop: the microphone or Live button does nothing

Fixed on 2026-12-22. Desktop 2.6 gives a plugin page no microphone, so every
press failed without a word. The local helper records now, and a press that
cannot start says why.

- After an update, install the matching release and reload
  ([native installation](NATIVE-INSTALL.md)).
- "Voice is not ready": run `python voice_helper.py devices`. If it lists no
  input, check the cable and, on Windows, **Settings → Privacy & security →
  Microphone → Let desktop apps access your microphone**.
- "Voice did not get ready in time": open **Settings → Voice**. If the page
  reports local speech unavailable, repair it with `python setup_stack.py --install`.
- The buttons themselves are missing: they need OpenCode Desktop 2.6.6 or
  newer. The blue one hides while words are typed or the agent works.
- OpenCode says "Updates unavailable": an older Voice setup replaced the app.
  See [going back](NATIVE-INSTALL.md#updates-unavailable-going-back-from-the-voice-build-windows).

## Desktop: Live says "listening" but nothing is sent, or asks to reopen OpenCode

After the Voice plugin is updated while the Desktop app is running, the window
loads the new code but the app's background (main) process keeps the old code
until OpenCode is quit and reopened. The window requires Live protocol 2
before starting the microphone. A mismatch shows "Voice in this window and in
OpenCode's background process are different versions. Quit and reopen OpenCode
to use Live conversation. Nothing was recorded or sent." Earlier builds showed
"Live · listening" and did nothing.

- Quit OpenCode completely (all windows) and reopen it.
- Check without recording: the fresh app log
  (`%APPDATA%\ai.opencode.desktop\logs\<run>\main.log` on Windows) records
   `tui-voice Desktop main ready: build=… liveSpeechProtocol=2` after Voice
  registers its main-process interface. Match the build identifier shown in
  Voice settings to the startup line. The installed file or a service listing
  alone does not show what Desktop main loaded.

## Live is on, but what I say waits while the agent works

Speaking silences the old reply's voice at once. The chat's Stop button
controls the model's work. Before the 2026-12-05 change, speaking could
cancel that work, including running commands.

- **Desktop:** While you're speaking, the Voice footer in the original chat
  shows a short read-only preview. After a normal pause finishes the turn,
  Live uses **Steer**. The message enters chat when the current model step
  safely ends; it does not appear in the normal queue or abort work in progress.
  Voice does not start a new reply for a turn spoken while busy. Desktop's
  **Stop** button can itself start a still-pending steer after stopping the
  current work. Turning Live off withdraws only its own still-pending
  messages. The original draft gets only words known to be unsent or confirmed
  withdrawn. If Live cannot confirm the result, check the original chat
  before repeating the words.
- **TUI:** Live holds finished words until the current reply ends, including
  a reply you typed. The chat's Stop button lets the held turn go next;
  other interruptions return the held words to the draft.

## Live's spoken reply pauses between sentences

Desktop Live prepares the next available sentence while the current one
plays, using the same local player request. This does not change how long
Live waits for your speech to finish or how it sends your turn. A pause can
still mean the model has not supplied the next sentence yet, or that the
local voice takes longer to prepare it than the current sentence takes
to play. The standalone read-aloud switch and **Read the last reply aloud**
stay separate.

## Live hears something I didn't mean for it

While Live is on in Desktop, click **Mic on** beside the Live pill to mute
the microphone; it turns red and reads **Mic muted**. Live keeps reading
replies. Click it again to listen. A sentence you had already finished
before muting is still sent.

## The last word of a sentence is cut off

Since 2026-12-07 every spoken clip ends with a short silence, longer after a
period, so playback no longer stops on the final word.

## Read-aloud sounds flat or robotic

The local voice (Kokoro) has no emotion setting; it follows the wording and
punctuation it is given. Since 2026-12-07, headings, list items and
paragraphs are read as finished sentences, so the voice pauses between them,
and a reply starts after its first sentence. While Live is on, the agent is
also asked to reply in short, natural sentences, through an invisible note
in that chat's instructions; it is removed when Live turns off, and nothing
is attached to your messages. If Live warns that it could not remove the
note, turn Live on and off again in that chat. A reply that
is still a technical report (tables, code, file names) will still sound
like one: ask for a spoken summary, or try another voice in **Settings →
Voice**.

## Live misses words or sends half a sentence

Before 2026-12-05, Live's speech gate was 18 dB stricter than dictation's.
Words spoken at a normal level could be dropped, and a sentence could be sent in
pieces ("Hello." then "is alive."). Live now hears the same quiet speech as
dictation. It uses the local speech model (Silero, shipped with the speech
stack; no audio leaves the machine) to tell a voice from a fan or hum, so
background noise neither starts a turn nor interrupts a reply.

- If a natural pause still ends your turn too early, raise **Voice settings →
  Live → Pause before sending** (0.8 s by default; 1.2 s keeps most sentences
  together).
- `voice.log` records `live speech model ready` at each Live start. If it says
  `live speech model unavailable`, the reason follows: the stack's
  `onnxruntime` or the model file is missing. Live then uses loudness alone,
  and varying noise can keep it listening without sending. Run
  `python setup_stack.py --install` to repair the stack, or point
  `TUI_VOICE_VAD_MODEL` at a `silero_vad_v6.onnx`.
- Other voices (a TV, people nearby) are voices to the model too. If Live
  starts on its own spoken replies, use headphones. In the terminal app you can
  also raise **Speech threshold**; the Desktop app always uses the default
  (−35).
## Button is in the wrong place

The owner requirement is fixed: `🎙` microphone icon must stay in the **bottom prompt footer**.
Do not move it to the composer, a dialog, or an overlay.

## Button click does nothing

- Use `Ctrl+Alt+V`, `F9`, or `/dictate`; these are the verified paths.
- The footer button now handles mouse-down and mouse-up with a debounce and is
  focusable, but mouse delivery depends on the terminal/tmux mouse mode.
- If the footer does not change to `Listening` on the keyboard shortcut, the plugin
  has not loaded in that TUI; reopen it.

## No transcript

1. Check the footer changes to `Listening` and then `Transcribing`.
2. Run **Voice: Settings → Test microphone**. `silent` means the wrong device or no
   input; `quiet` means raise **Input gain**.
3. `voice_helper.py devices` lists the inputs (DirectShow names on WSL2, source
   descriptions on Linux). Pick the real microphone, not a monitor or StreamMix;
   on WSL2 the Steam Streaming Microphone is silent here, so use the Focusrite
   input.
4. Lower **Speech threshold** or raise gain for quiet words. Recording is manual
   on/off; no pause or maximum-turn setting should stop it.
5. Confirm your speech stack is still where the plugin expects it:
   `python3 voice_config.py --json` prints both directories, the interpreters,
   and `config_error` when the config file is unreadable.

## "No module named 'numpy'" or "The speech stack is not ready"

The helper ran in the system Python instead of the speech stack's own
interpreter, usually because the stack was still being installed when the TUI
started. The plugin now looks the interpreter up on every use and the helper
switches into it when it exists, so this clears by itself once the install
finishes ("Local speech is ready" toast). If it persists, run
`python3 setup_stack.py` to see what is missing and `--install` to finish it;
`python3 voice_config.py --json` shows the interpreters in use.

## "No local speech stack at ..."

The plugin provisions its own stack on first run. If it is missing:

```bash
python3 setup_stack.py                 # list what is missing
python3 setup_stack.py --install       # download models, create the venvs
python3 setup_stack.py --install --selftest
```

`--install` needs network access for the pinned models and packages. If you
already have the models, `--models-from /path/to/models` copies and verifies them
instead. If you point the plugin at a custom stack, set `service` and `voice` in
`~/.config/tui-voice/config.json` or with `TUI_VOICE_SERVICE` /
`TUI_VOICE_VOICE_DIR`; `python3 voice_config.py --json` shows what was resolved.

The pinned speech packages need Python 3.10–3.13. The installer picks a
compatible interpreter, and on a host with only a newer Python it downloads a
pinned `uv` and lets it fetch CPython 3.12 (needs network).

- **`busy`**: another `setup_stack.py` is running (for example from a second TUI).
  Wait for it; progress and failures are written to
  `~/.local/state/tui-voice/setup.log` and `voice.log`.
- **Install toast says it failed**: read `setup.log`, fix the cause, then run
  the command the toast prints (an absolute path to `setup_stack.py`).
- **Alpine or another musl distribution**: speech models cannot be installed
  (no musl wheels). Use a glibc distribution or your own stack.
- **A stack I provided is reported not ready**: it is never modified. Its
  virtualenvs must be CPython 3.10–3.13 with pip; fix them, set
  `TUI_VOICE_PYTHON` / `TUI_VOICE_ASR_PYTHON` / `TUI_VOICE_TTS_PYTHON`, or pass
  `--force --force-user-stack` to let tui-voice replace them.

## Native Windows first run

- **Store Python alias.** `python` may open the Microsoft Store instead of
  running CPython (nonzero exit, no interpreter). Install python.org CPython
  3.10–3.13 or use the `py` launcher; the plugin probes `python`, `py` and
  `python3` and rejects the alias.
- **SmartScreen or Defender.** The plugin downloads models, wheels and the
  pinned ffmpeg zip; it does not run downloaded executables other than
  `ffmpeg.exe`. If Defender quarantines a download, allow the plugin data
  directory (`%LOCALAPPDATA%\tui-voice`) or rerun `setup_stack.py --install`
  with the protection paused for that folder.
- **Long paths.** The three virtualenvs are deep; a path over 260 characters
  can break pip. Enable Windows long-path support (Group Policy/registry) or
  choose a short `--root` / `TUI_VOICE_SERVICE` / `TUI_VOICE_VOICE_DIR`. The
  install log records the deepest path length it saw.
- **No microphone listed.** Run `python voice_helper.py devices`. Windows
  Settings → Privacy → Microphone must allow desktop apps; dshow device names
  include the driver description, e.g. `Microphone (USB Audio)`.
- **ffmpeg missing or the wrong build.** `python voice_helper.py doctor` shows
  the one required item; `doctor --install` downloads the pinned 9.0.2 build
  (SHA-256 verified) into `%LOCALAPPDATA%\tui-voice\tools` without admin. A
  WinGet or `PATH` build is used only when the pinned one is absent; override
  with `TUI_VOICE_FFMPEG`.
- **Playback override.** `TUI_VOICE_PLAYER` works on Windows too (for example a
  silent stub in tests). The default is PowerShell `Media.SoundPlayer`, which
  removes each temporary WAV after playing it.
- **Workers fail to start.** Check `%LOCALAPPDATA%\tui-voice\state\voice.log`
  and `python voice_helper.py warm --status`. The Windows endpoint is a
  loopback descriptor (`%TEMP%\tui-voice-<user>\tui-voice\tts.sock`); delete a
  stale descriptor only while no worker is running.
- **ARM64 is refused.** The pinned `onnxruntime`/`ctranslate2` builds are
  win-amd64 only; use an x64 Python/machine or your own speech stack.

## Native Linux audio

- **No sources listed.** `voice_helper.py devices` falls back from
  `pactl -f json list sources` to `pactl list short sources` to `arecord -l`, then
  to `System default input`. If you only see the default, check that PipeWire or
  PulseAudio is running (`pactl info`) and that the device is not muted in
  `pavucontrol`.
- **`ffmpeg was not found`.** The plugin installs it for the detected OS at
  startup and retries the capture once. If that could not happen, run
  `python3 voice_helper.py doctor` to see the OS, manager and missing packages,
  then `python3 voice_helper.py doctor --install` (needs root or passwordless
  `sudo`). Set `TUI_VOICE_FFMPEG` to use a build outside the package manager, or
  `TUI_VOICE_AUTO_INSTALL=0` to stop automatic installs.
- **PipeWire vs PulseAudio vs ALSA.** PipeWire and PulseAudio both answer `pactl`
  and are used through `-f pulse`. When neither answers, capture uses the ALSA
  `plughw:C,D` devices from `arecord -l`; those are exclusive, so close other
  capture programs if a device is busy.
- **Silent capture on the right device.** A USB interface can be connected but
  muted at the hardware gain. Record a diagnostic WAV and check its RMS:
  `voice_helper.py record --seconds 2 --silence 0 --mic "<device name>"`.
- **Wrong input is used.** Automatic selection follows the PipeWire/PulseAudio
  default source when it is a real input. Choose the right device with **Voice:
  Settings → Input**, or set `TUI_VOICE_MIC` to a device description or raw source
  id, to override it.
- **Playback uses the wrong device or fails.** Playback tries `pw-play` (when
  `$XDG_RUNTIME_DIR/pipewire-0` exists), then `paplay` (when a PulseAudio/PipeWire
  socket answers, with or without `pactl`), then `aplay`, then `ffplay`. Override
  it with `TUI_VOICE_PLAYER`, for example `TUI_VOICE_PLAYER="mpv --no-video"`;
  the WAV path is appended last, or substituted for `{file}`.
- **No `pactl`/`arecord` installed.** That is supported: the plugin detects a
  PulseAudio/PipeWire socket directly, captures `-f pulse -i default`, and falls
  back to ALSA when no server answers. Install the helpers only if you want a
  named device list.

## "Audio duration outside finite budget"

Interactive dictation keeps ASR requests at eight seconds or less, independently
of how long the microphone stays on. The separate file-transcription diagnostic
splits long WAVs under 28 s. If it appears again, the TUI may be running an older
plugin generation; close and reopen it.

## Where errors are logged

The plugin and `voice_helper.py` append JSON lines to
`~/.local/state/tui-voice/voice.log` (one backup at `voice.log.1`). Include the last
entries when reporting a failure. The log contains recording paths and error
details, never audio or cloud data. Override the directory with
`TUI_VOICE_LOG_DIR`.

## It waits too long

- The microphone intentionally stays on through pauses. Press F9/the mic again
  to switch it off. Legacy pause/maximum-turn values no longer affect dictation.
- Text updates while recording; switching off finalizes the last phrase.

## Read-aloud does not work

- Enable **Read replies aloud** in settings and select a voice.
- It speaks only completed assistant replies in the currently open session.
- Verify the helper directly:
  `voice_helper.py say --text "test" --voice heart`.
- Check the warm workers:
  `voice_helper.py warm --status`; use `warm --start` if either is absent or
  `warm --restart` after changing models.
- Read-aloud uses your local speakers; check the default output device.
- If dictation is active, speech waits for the turn to finish.

## Settings theme looks wrong

- The dialog uses `theme.surface("dialog")` and native selected-row tokens.
- Reopen the dialog after changing the TUI theme.
- If it still looks like a full-screen custom page, the TUI is running an older
  plugin generation; reopen it.

## Audio or privacy

- Temporary WAVs are deleted after transcription; on WSL2 they live in the
  Windows temp directory, on Linux in `$XDG_RUNTIME_DIR/tui-voice` (`0700`). If a
  run was cancelled, a temp file may remain; remove stale `tui-voice-*.wav` files.
- No audio leaves the machine. Dictation and read-aloud make no cloud request;
  Live Conversation may send finalized text turns to the model selected in
  OpenCode, and the TUI says so when that model is remote.
