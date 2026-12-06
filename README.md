<p align="center">
  <img src="assets/splice.png" width="224" height="224" alt="Splice, the house mascot: an ink-drawn cyborg with a cable braid and red accents">
</p>

<h1 align="center">tui-voice</h1>

<p align="center">
  <strong>Speak your prompts. Hear your replies.</strong><br>
  Local voice dictation and read-aloud for the OpenCode TUI.
</p>

<p align="center">
  <a href="#installation">Installation</a> ·
  <a href="setup.md">Setup guide</a> ·
  <a href="#documentation">Documentation</a>
</p>

> **Agents:** read **[setup.md](setup.md)** before installing; it is the
> executable checklist. **[INSTALL.md](INSTALL.md)** carries the same steps in
> more detail. Use exactly one global registration; never install per project.

<p align="center">
  <a href="https://github.com/jtmb/tui-voice/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/jtmb/tui-voice?style=flat-square&label=release&color=6E56CF"></a>
  <img alt="Speech stays local" src="https://img.shields.io/badge/speech-100%25%20local-2EA043?style=flat-square">
  <img alt="No cloud speech, no account" src="https://img.shields.io/badge/cloud%20speech-none-2EA043?style=flat-square">
  <img alt="Platform WSL2, Linux and Windows" src="https://img.shields.io/badge/platform-WSL2%20%2B%20Linux%20%2B%20Windows-0078D4?style=flat-square">
</p>

<p align="center">
  <img src="docs/media/gameplay.gif" width="860" alt="Screen recording of the tui-voice plugin in the OpenCode TUI: the footer voice panel, the command palette listing the Voice commands, and the Voice settings dialog for microphone and read-aloud">
</p>

<p align="center">
  <sub>Real capture · footer panel, Voice commands, and Voice settings</sub>
</p>

---

<h3 align="center">Your voice, in your terminal.</h3>

<p align="center">
  Dictate straight into the OpenCode message box and hear replies spoken back in
  a local voice.<br>
  No cloud speech. No account. No audio upload. Just you and your machine.
</p>

## Installation

**Let your assistant handle setup.** Copy this prompt into a coding assistant
with repository and terminal access; it is not a shell command:

```text
Read plugins/tui-voice-gui/setup.md (setup.md in a standalone checkout) and the checkout's AGENTS.md. Inspect the paths and audio stack, dry-run first, and get my approval before registering Voice. Use exactly one global route: global plugin discovery for Desktop, or, for terminal-only use outside discovery, one entry in global cli.json instead. Never register Voice per project. Preserve my settings and permissions, leave GPU and cloned-voice extras off unless I choose them, and let me handle microphone permissions and any alternate model source. Run the speech install yourself and wait for it to finish. Verify locally without opening or reloading OpenCode; ask before any live check and show me the result.
```

**Prefer the terminal?** Follow **[setup.md](setup.md)**; [INSTALL.md](INSTALL.md)
has more platform detail. Use **global discovery** for Desktop. For terminal-only
use, you can use global discovery too, or keep the checkout outside discovery
and add one directory entry to global `cli.json` instead. Never use both or
register Voice in a project.

After the dry run and owner approval, the Linux and WSL2 short form for global
discovery is below. Run it from the Voice checkout with OpenCode closed. Skip
the link if the checkout is already discovered; do not replace an existing
link or directory. On Windows use the [junction steps in setup.md](setup.md#3-apply).

```sh
voice_dir=$(pwd -P)
config_dir=${XDG_CONFIG_HOME:-"$HOME/.config"}/opencode
mkdir -p "$config_dir/plugins"
ln -sT "$voice_dir" "$config_dir/plugins/tui-voice"
<python> setup_stack.py --install --selftest
```

For global discovery only, an owner-approved `opencode plugin list` check
should show Voice once. For the terminal-only `cli.json` route, check for one
Voice entry in the file and, with owner approval, one Voice panel in a fresh
TUI footer. Leave OpenCode closed until a live check is approved.

`<python>` means `python` or `py -3` on Windows and the available Python 3
interpreter (`python3` or `python`) on Linux and WSL2. Setup downloads roughly
500 MB of models and writes about 1.7 GB;
it stops and prints the exact command when a distribution package is missing.

## What it does

| 🎙 **Dictate** | 🔊 **Listen** |
| :--- | :--- |
| Talk and watch the words appear in the draft **while you speak** — not after you stop. Fix a phrase, then send when you're ready. | Completed replies are read aloud in a natural local voice. Pause it with one key and it picks up where it left off. |

| ⚡ **Live, not laggy** | 🔒 **Private by design** |
| :--- | :--- |
| Speech streams to a single local recognizer, so the newest phrase simply refines itself. No waiting for a recording to finish. | Everything runs on your machine: local Whisper for hearing, local Kokoro for speaking. Nothing is sent anywhere. |

| 🎭 **Cloned voices** | 🧩 **Shared across surfaces** |
| :--- | :--- |
| Record 10–30 seconds of a voice you have permission to use, and reply read-aloud keeps that timbre with OpenVoice v2, purely on the CPU. | The same voice list, helper and warm workers serve the TUI footer and the Desktop composer pill. |

```text
You speak.          ──▶   words appear in the draft, live
The reply ends.     ──▶   a local voice reads it back
You decide.         ──▶   edit, send, or just listen
```

## Built for real sessions

- **Hands off the keyboard.** Start dictation, keep talking through pauses, and
  stop with the same key.
- **Never auto-sends dictated text.** The transcript is a draft you can edit;
  your prompt leaves only when you send it. Live Conversation is opt-in, and only
  while it is On may a finalized spoken turn be submitted. Its conversation model
  can be local or the cloud model you already use in OpenCode; the Live tab and
  the start notice say when it is remote.
- **Talk to your agent, hands-free.** Turn on Live Conversation (`Ctrl+Alt+L`,
  the Voice pill or the Live tab) in the TUI or the Desktop app. You speak; the
  chat where you started Live answers with its own agent and model. A local
  voice reads a short summary, skipping code and tables. Speaking stops the
  playback, not the agent's work. In Desktop you can look at another chat
  in the same window while the original tab stays open. There, Live shows
  status and offers **Return to chat** and **Turn Live off**.
- **Works during a reply.** Manual dictation waits for the message box and
  never sends. On Desktop, the Voice footer beside the message box shows your
  latest recognized words without editing the draft. Once the turn finishes
  normally, it appears in OpenCode's own message queue if a reply is still
  running, then enters the chat as one message. In the TUI, Live holds the
  finished turn until the reply ends.
- **One tiny panel.** Mic and speaker live together in the footer, out of the way
  until you need them.
- **Yours, in every project.** Install globally once for your OpenCode user.

## Private by default

Your microphone audio is processed in memory and never uploaded. A dictated
transcript goes only into your local OpenCode draft. Read-aloud is synthesized
by a local Kokoro model and played through your own speakers.

Live Conversation is the one exception to "nothing leaves": while it is On,
finalized speech turns and replies go to the conversation model you selected in
OpenCode. When that model is remote, the Live tab and the start notice say so and
name it. Microphone audio, Whisper recognition and Kokoro speech still stay on
this machine.

**No cloud speech services. No accounts. No telemetry.**

## Documentation

- [Setup guide](setup.md) — prerequisites, dry run, applied changes, rollback and verification.
- [Install guide](INSTALL.md) — platform status, global registration options and the speech stack in full.
- [Settings](docs/SETTINGS.md) — every key, keybinding and override.
- [Troubleshooting](docs/TROUBLESHOOTING.md) — microphone, playback and stack failures.
- [Storage](docs/STORAGE.md) — where models, voices and logs live.
- [Architecture](docs/ARCHITECTURE.md) — the helper, workers and transports.

## You stay in control

Speech stays on your machine: microphone audio is processed in memory and never
uploaded, and read-aloud is synthesized locally. Dictation never sends a
message — the transcript is a draft you edit and send yourself. Live
Conversation is opt-in and says when its model is remote. Setup installs models
and virtualenvs in the plugin's own data directory and deletes nothing you
provided.

<p align="center">
  <sub>Logo: <code>assets/splice.png</code> from
  <a href="https://github.com/jtmb/computer-use">jtmb/computer-use</a>
  (<a href="https://raw.githubusercontent.com/jtmb/computer-use/main/assets/splice.png">source</a>, MIT);
  448×448 (56 KB) — 2× the 224×224 display size — a high-quality downscale of the 1024×1024 original.</sub>
</p>

---

<p align="center">
  <sub>Built for the OpenCode TUI · Speech stays on your machine ·
  <a href="docs/README.md">Documentation</a> · <a href="HANDOFF.md">Project status</a></sub>
</p>
