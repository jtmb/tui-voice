<!-- plugin-readme: v1 ui -->
<p align="center"><img src="assets/splice.png" width="224" height="224" alt="Splice, the house mascot: an ink-drawn cyborg with a cable braid and red accents"></p>
<h1 align="center">Voice</h1>
<p align="center">Speak your prompts. Hear your replies. Local voice dictation and read-aloud for the OpenCode TUI and Desktop.</p>
<p align="center"><a href="#installation">Installation</a> · <a href="setup.md">Setup guide</a> · <a href="#features">Features</a> · <a href="#documentation">Documentation</a></p>
<p align="center"><img src="assets/readme/hero.png" width="800" alt="OpenCode Desktop in the made-up acme-web project in a throwaway profile: the prompt Plan the spring sale answered Fixture complete., with the Voice pill above the composer"></p>

---

**Which Desktop build?** The screenshots and Voice pill instructions
show an earlier Desktop layout; the legacy Desktop 2.5 bundle
(`dist/gui-experimental.cjs`) and its Vite/Solid build have been removed.
OpenCode Desktop 2.6.5 loads this plugin as a Psychoscript GUI through its
server half (`src/index.ts`, RPC `tui-voice.desktop`): **Settings → Voice**,
commands and shortcuts, message-menu actions and the Live overlay work
without a native server patch. See [Desktop 2.6.5 plugin installation](docs/NATIVE-INSTALL.md#opencode-desktop-265-plugin-current-stock-app).
The inline composer microphone/waveform controls and composer-anchored
layout come from the [companion host patch](docs/NATIVE-INSTALL.md);
the stock app uses shortcuts and Settings instead
([how to add the buttons](docs/NATIVE-INSTALL.md#buttons-in-the-message-box-windows)). The
[native 2.6 development build](docs/VOICE-PWA.md) remains documented
for isolated source installs; the ordinary speech installer does not
replace Desktop.

Voice gives OpenCode a local voice on both of its surfaces: the one-row
footer panel (microphone and speaker) in the terminal UI, and the Desktop
Voice controls (the earlier pill layout in the screenshots, or the Desktop
2.6 Settings page, commands and overlay). The same voice list, helper and
warm workers serve both. Talk and watch the words appear in the draft while you speak, then
send when you are ready; completed replies can be read back in a local
voice.

Everything runs on your machine: local Whisper for hearing, local Kokoro
for speaking, on the CPU by default. Microphone audio is processed in
memory and never uploaded, and a dictated transcript goes only into your
local OpenCode draft. There is no cloud speech service, no account and no
telemetry. The one exception to "nothing leaves" is Live Conversation,
described below: while it is On, finalized spoken turns and replies go to
the conversation model you selected in OpenCode, and the UI says when that
model is remote.

## Features

### Voice settings

Open **Settings → Voice** in Desktop or run `/voices`. On Desktop 2.6.5
the Psychoscript page shows local voice, read-aloud, clones, idle unload
with **Unload now**, Live and shortcuts; the earlier pill layout in the
screenshots also exposed Voices, Dictation, Read-aloud, Live and Keybinds
tabs. Dictation
itself stays manual: start and stop it from the shortcuts (`Ctrl+Alt+V` in
Desktop 2.6.5) or the Voice pill, and speech is typed into the prompt for
review, never sent automatically. Microphone choice, speech threshold and
input gain are configured in the TUI settings; the Desktop Dictation
section says so and uses the automatic microphone with the local defaults.
Settings are global and persist under the `tui-voice` key.

<p align="center"><img src="assets/readme/voice-settings.png" width="800" alt="Settings > Voice page in a throwaway profile: the Voices, Dictation, Read-aloud, Live and Keybinds tabs, Selected voice: Heart, Browse voices and Cloned voices buttons, Read-aloud voices search and filters, and 64 of 64 voices listed with Heart ticked"></p>

### Buttons in the message box

Voice's own Desktop build (Windows) puts the microphone and the blue Live
button in the message box. They show a spinner while Voice opens, writes or ends, movement while it listens, thinks
or speaks, and a reaction to the pointer and the keyboard.
[How to get this build](docs/NATIVE-INSTALL.md#buttons-in-the-message-box-windows).

<p align="center"><img src="assets/readme/message-box-buttons.png" width="800" alt="A made-up chat in a test window: Starting Live with a spinner above the Goal tab, and in the message box the microphone beside the blue button, which shows a spinner and the words Cancel Live"></p>

### Earlier Desktop voice pill

In the earlier Desktop layout shown in the screenshots, the **Voice** pill
sat above the composer (its title was "Local voice"). Its menu offered
**Start dictation**, **Start Live conversation**, **Read last reply**, a
**Read replies aloud: On/Off** toggle and **Voice settings**, which names
the current voice. This is the same set of actions as the TUI footer panel
and its commands, and the Desktop 2.6.5 layout exposes them as native
commands, message-menu actions and **Settings → Voice**. In the screenshot
the microphone was never opened: the menu was only opened and closed.

<p align="center"><img src="assets/readme/voice-pill.png" width="800" alt="Composer Voice pill menu in a throwaway profile beside a Fixture complete. reply: Local voice heading, Start dictation, Start Live conversation with Hands-free chat with this chat's model, Read last reply, Read replies aloud: Off, and Voice settings showing Heart"></p>

**Dictation into the draft.** This needs a real microphone and the local
speech stack, so it is described in text rather than pictured. Start and
stop it by hand — pauses and long turns never auto-stop it. In the TUI,
recognized words appear in the message box while you speak and are corrected as
you go on. In Desktop, a line above the message box says it is recording. During
Live, your words show beside the orb instead and are then sent by themselves.
Anything you type or fix is kept, the final transcript still arrives when
you stop, and nothing is ever sent for you: the draft leaves only when you
send it. Recording also works while a reply is running; the transcript is
held in a buffer and inserted when the message box returns. If the voice
model is not loaded yet, recording starts at once and the pill says the
model is loading while your words catch up.

**Live conversation.** This also needs a real microphone and a real chat
model, so it has no picture either. It is opt-in and always starts Off:
turn it on from the Voice pill, the Live tab or `Ctrl+Alt+L`, in the TUI
or Desktop. In the Desktop plugin it also starts while the agent is working. You speak to the chat where you turned it on, and that chat's
own agent and selected model answer; a local voice reads a short spoken
summary, skipping code and tables. Speaking over a reply stops the
playback, not the agent's work. On Desktop a finished spoken turn enters
at the next model step instead of waiting in the ordinary queue, and you
can look at another chat in the same window while the original tab stays
open. While Live is On it owns the microphone and the speaker, and only
then may a finalized spoken turn be submitted automatically — manual
dictation never sends. If the selected model is remote, the Live tab and
the start notice say so and name it; microphone audio, Whisper
recognition and Kokoro speech still stay on this machine.

### Local and cloned voices

The Voices tab lists the local read-aloud voices — 64 in this build: the
Kokoro originals and the local blends — searchable by name and filterable
by language and voice type. The page names the selected voice (Heart in
the screenshots); selecting a voice previews a sample and uses it for
replies. A fresh Desktop profile starts with **Read replies aloud: Off**
in the pill, as shown above.

<p align="center"><img src="assets/readme/voices.png" width="800" alt="Settings > Voice page, Cloned voices view in a throwaway profile: Selected voice: Heart, the made-up Acme Demo Voice listed as 12s reference, heart base, with Preview and Use voice buttons, then Record a new voice with the one-time 125 MB model download Set up banner, a Name field, 20 seconds length, a disabled Record button and Import a recording…"></p>

The **Cloned voices** view lists your cloned voices and the controls to
make one: record 10–30 seconds of a voice you have permission to use, or
import a WAV, MP3, M4A, FLAC or OGG file of 3–60 seconds. Cloning uses
OpenVoice v2 to keep the reference timbre, purely on the CPU, after a
one-time 125 MB model download that stays on this machine. The
**Acme Demo Voice** in the screenshot is made up: it was imported in the
throwaway profile from a synthetic sample through the plugin's own clone
import, and because the cloning models are not installed there, the view
honestly shows the **Set up** banner with Record and Import unavailable.
Each listed clone offers **Preview**, **Use voice** and a remove action
that deletes its reference recording from this machine.

## See it in action

<p align="center"><img src="assets/readme/demo.gif" width="800" alt="Animation: a chat with a Fixture complete. reply, the Voice pill menu opened and closed, then Voice settings opened from the pill and the Cloned voices view with the made-up Acme Demo Voice"></p>

The Voice pill menu opened and closed beside a fixture reply, then
**Voice settings** opened from the pill to the Voices tab and the Cloned
voices view. Recorded in a throwaway Desktop profile with made-up data
against the loopback fixture model. The menu was only opened and closed —
no dictation or Live conversation was started, and no microphone was used.

## Installation

Paste this into an OpenCode chat and the agent installs it for you:

```text
Install the Voice plugin by following plugins/tui-voice-gui/setup.md step by step.
Dry-run first, show me what will change, then apply it and run the verification step.
```

**Prefer the terminal?** Use exactly one global registration, never a
per-project one. Desktop uses **global discovery**: the checkout (or a
link to it) under the global `plugins/` directory — a symlink on Linux
and WSL2, a junction on Windows; see [setup.md](setup.md#3-apply). For
terminal-only use outside discovery, keep the checkout elsewhere and add
one directory entry to global `cli.json` instead. Never use both. Then
install the speech stack yourself and wait for it to finish:

```sh
<python> setup_stack.py --install --selftest
```

Run setup from the Voice checkout with OpenCode closed until a live check
is approved. Setup downloads roughly 500 MB of models and writes about
1.7 GB; it stops and prints the exact command when a distribution package
is missing, and it never deletes a stack you provided. `<python>` means
`python` or `py -3` on Windows and the available Python 3 interpreter
(`python3` or `python`) on Linux and WSL2. Leave GPU and cloned-voice
extras off unless you choose them, and handle microphone permissions
yourself. Full step-by-step instructions, including rollback and
verification, are in the [setup guide](setup.md).

## Usage

**OpenCode Desktop 2.6.5 (stock app):** use `Ctrl+Alt+V` to dictate
into the draft, `Ctrl+Alt+L` to start or end Live, `Ctrl+Alt+M` to
toggle reply sound, and `Ctrl+Alt+S` or **Settings → Voice** for local
voices, saved clones, idle unload and **Unload now**. Only Live can send
finished speech. The small cloud and status appear during Live. The
inline microphone/waveform buttons in the composer and the
composer-anchored Live layout require the companion Desktop host patch
used by the development build; a stock build has the commands, menus,
overlay contribution and Settings page without those inline controls.
Physical microphone and speaker checks remain unclaimed.

**Native Desktop 2.6 development build (isolated source install):** use the microphone or
`Ctrl+Alt+V` to dictate into the draft. Use the waveform or `Ctrl+Alt+L`
to start Live in that chat. Send and Stop replace the waveform whenever
they are available. Use `Ctrl+Alt+L` to end Live even then. Only Live
can send finished speech. `Ctrl+Alt+M` toggles reply sound;
`Ctrl+Alt+S` opens Voice settings for local voices and saved clones.
The small cloud and status appear during Live. When you switch away,
the compact controls stay connected to the original chat.

**Terminal UI (and the earlier Desktop layout shown in screenshots):**

| Surface | How to open | What it does |
| --- | --- | --- |
| Desktop 2.6.5 commands and Settings | `Ctrl+Alt+V/L/M/S`, **Settings → Voice**, `/voices`, message menu | Dictation, Live, read-aloud and Voice settings without the earlier pill |
| Earlier Desktop Voice pill | **Voice** pill above the composer (titled "Local voice") | Start or stop dictation, start or stop Live conversation, read the last reply, toggle **Read replies aloud**, and open Voice settings |
| Settings → Voice | Settings sidebar **Voice** or `/voices` | Local voice, read-aloud, clones, idle unload and Live on Desktop 2.6.5; the earlier layout also had the five tabs |
| TUI footer panel | Bottom footer of a chat: status circle, microphone, divider, speaker in one row | Toggle dictation and read-aloud; the circle shows idle, listening, transcribing or error |
| Voice commands | `/voice` (dictation), `/read-last`, `/voice-live` in Desktop; commands and shortcuts in the TUI | The same actions without the pill: dictate, read the last reply, toggle read-aloud, start or stop Live |
| Read-aloud | Pill row, TUI footer speaker, or the Read-aloud tab switch in Settings → Voice | Speaks each completed reply once in the selected local voice; muting stops current playback and unmuting resumes the interrupted reply |

Default shortcuts: Desktop 2.6.5 — dictate `Ctrl+Alt+V`, Live
`Ctrl+Alt+L`, read-aloud `Ctrl+Alt+M`, settings `Ctrl+Alt+S` (fixed native
commands; the earlier pill layout also had rebindable `mod+shift+v`,
`mod+alt+shift+u` and `mod+shift+m`). TUI — dictate `F9` or `Ctrl+Alt+V`,
read-aloud `F10` or `Ctrl+Alt+M`, Live `Ctrl+Alt+L`, settings
`Ctrl+Alt+S`, rebindable on the Keybinds tab; OpenCode's own
Settings → Shortcuts still wins.

## Configuration

Settings are global and stored under the `tui-voice` key. On Desktop the
selected voice, read-aloud, Live reply sound and end-of-turn silence live
in the plugin's preferences beside the same store the pill reads. The
speech stack itself is configured by environment variables (which win over
the config file at `~/.config/tui-voice/config.json`, then the default
data directory):

| Setting | Effect |
| --- | --- |
| `TUI_VOICE_PYTHON` | Python interpreter for the helper, before the stack virtualenvs and the platform Python 3 command or `python` |
| `TUI_VOICE_MIC` | Explicit microphone input, instead of the automatic choice |
| `TUI_VOICE_FFMPEG` | ffmpeg executable, instead of the auto-installed build |
| `TUI_VOICE_PLAYER` | Playback tool override on Windows and Linux |
| `TUI_VOICE_CLONE_DIR` | Directory holding cloned voices and `clones.json` |
| `TUI_VOICE_WARM_IDLE` | Seconds before warm recognizer/read-aloud models unload when you have never chosen an idle time (default 30 minutes in TUI settings) |

Defaults: manual on/off dictation, automatic microphone, selected voice
**Heart**, and read-aloud off in a fresh Desktop profile (see the pill
screenshot). TUI settings also tune the input device, speech threshold
(−35 dB) and input gain, test the microphone, and reset to defaults;
changing a setting applies at once, with no Save button. Models, voices
and logs live in the plugin data directory; see
[Storage](docs/STORAGE.md) and [Settings](docs/SETTINGS.md) for every key.

## Requirements

- Windows 11 x64, WSL2 or native Linux (glibc 2.28+ on x86_64/aarch64).
  Windows ARM64 and Alpine are refused for the speech stack. Linux uses
  PipeWire/PulseAudio with an ALSA fallback; Windows needs no audio
  server.
- OpenCode with plugin support (`engines: >=2.2.3`): the TUI footer panel
  and the Desktop GUI are both in this plugin, registered globally once.
- Python 3.10–3.13 for setup and the helper (`<python> --version`).
- ffmpeg, installed automatically for the detected OS (a pinned,
  SHA-256-verified download on Windows).
- The local speech stack, installed by `setup_stack.py`: Whisper and
  Kokoro models plus three virtualenvs, about 500 MB of downloads and
  1.7 GB on disk. No account, API key or cloud speech service is used.
- A working microphone and speakers for dictation, Live conversation and
  audible read-aloud. The screenshots and GIF on this page used only the
  settings and pill UI in a throwaway profile — no microphone was opened,
  nothing was dictated or played, and real dictation still needs your
  microphone and the installed local stack.

## Documentation

- [Native Voice features](docs/VOICE-PWA.md) and [isolated installation](docs/NATIVE-INSTALL.md).
- [Synthetic history and speech checks](docs/planning/evidence/rust-pwa/history-server.md).
- [Setup guide](setup.md) — prerequisites, dry run, applied changes, rollback and verification.
- [Install guide](INSTALL.md) — platform status, global registration options and the speech stack in full.
- [Settings](docs/SETTINGS.md) — every key, keybind and override.
- [Troubleshooting](docs/TROUBLESHOOTING.md) — microphone, playback and stack failures.
- [Storage](docs/STORAGE.md) — where models, voices and logs live.
- [Architecture](docs/ARCHITECTURE.md) — the helper, workers and transports.

## Limits

- **Speech stays local; Live's model may not.** Microphone audio, Whisper
  recognition and Kokoro speech never leave the machine. While Live
  conversation is On, finalized spoken turns and replies go to the model
  selected in that chat, which can be a cloud model; the Live tab and the
  start notice name it when it is remote. A chat on a remote OpenCode
  server always counts as remote. Audio never goes to the model.
- **Dictation never sends.** Manual dictation only types into the draft;
  the single exception is Live conversation, and only while it is
  explicitly On. Live always starts Off and is never stored.
- **One microphone, one speaker.** Live owns both while On: manual
  dictation, Read the last reply and voice previews wait until Live is
  turned off. Use headphones: the local recorder has no echo cancellation, so
  Live can hear its own voice from speakers.
- **Desktop microphone tuning is limited.** The Desktop 2.6.5 Settings
  page uses the automatic microphone and local defaults; input device,
  speech threshold and input gain are TUI settings.
- **Stock Desktop 2.6.5 host limits.** The inline composer microphone and
  waveform buttons and the reserved Live layout need the companion
  Desktop host patch; a stock 2.6.5 app uses shortcuts, menus and
  Settings. The plugin server context lacks session active/inbox/message
  confirmation, so Live cancellation can warn to check the original chat
  instead of confirming; see [native installation](docs/NATIVE-INSTALL.md).
- **Cloning needs a permitted sample and its models.** Record or import
  10–30 seconds (import accepts 3–60 seconds) of continuous, unclipped
  speech from one person, and allow the one-time 125 MB OpenVoice model
  download. The made-up clone in the screenshots was imported from a
  synthetic sample in the throwaway profile; no real recording or cloned
  voice is shown anywhere on this page.
- **Caps and platforms.** Setup refuses Windows ARM64 and Alpine for the
  speech stack, and printed exact commands replace any step that needs
  privileges the installer does not have.
