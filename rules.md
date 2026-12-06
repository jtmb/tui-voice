# Owner rules — tui-voice

These are the current product requirements for the `tui-voice` OpenCode TUI plugin.
Latest explicit owner instructions govern over older notes; system/developer safety
requirements remain.

## Placement

- The `🎙` microphone icon button lives in the **bottom footer** of a chat session.
- Do not move it to the composer, a floating overlay, a full-screen route, or a
  different corner.
- It must visibly change state while listening/transcribing: `○` idle, amber `●`
  listening, cyan `◐` transcribing, `✕` error. Do not leave it visually idle.
- The `🔊` / `🔇` button sits next to Voice in the same bottom footer.
  It toggles read-aloud and immediately stops current playback. Do not move it.
- Microphone and speaker share **one compact rounded panel**: status circle +
  microphone, a subtle divider, then speaker.
- **The footer bar must stay one row tall.** Do not add a border, vertical padding,
  or anything else that makes the bottom bar taller. Rounded ends use half-cell
  caps inside the existing row. Keep fixed cell widths so the prompt does not shift
  between states.
- Keep the status circle directly against the microphone. Reserve exactly one cell
  after the microphone before the divider so the glyph cannot be clipped.
- In the TUI, settings stay in the **native-sized OpenCode dialog** (`large`,
  centered) with the active theme's dialog surface and selected-row colors.
- In Desktop, keep the existing **Voice settings** button and open the native
  **Settings → Voice** page from it and from `/voices`. Do not use a settings overlay.
- Load the plugin globally from `~/.config/opencode/plugins/` (auto-discovered)
  or an explicit `~/.config/opencode/cli.json` entry when the checkout lives
  elsewhere; exactly one of the two, never both. It must remain active across
  TUI restarts and outside this repository.

## Dictation

- A turn records the local microphone, transcribes locally, and **types the
  transcript into the OpenCode message box**. It must not cut off while the user is
  still speaking. Dictation is a manual on/off toggle: stay on through pauses
  and long turns until the user presses the microphone/shortcut again.
- Dictation must start from the home screen and after `/new` without a manually
  opened session. The first press creates and opens a session when needed.
- A second press while listening must gracefully stop the recording at that point
  and transcribe everything recorded so far. It must not drop the audio or force
  the user to wait for another silence.
- Never send a dictated turn automatically. The user reviews and sends it.
- **Manual dictation never sends.** The single exception is Live Conversation,
  and only while the user has explicitly turned it On (see below).
- Editing the message box while dictating must never stop dictation. Text the user
  types or fixes, before, inside or after the dictated words, is kept; speech
  continues after it with only the words not yet shown, and the final transcript
  still arrives when the mic is turned off.
- When the microphone is pressed and the voice model is not in memory, tell the
  user it is loading (and when it is ready) while recording already runs, so they
  are never talking into silence. Loading must never delay or drop the audio.
- Show local recognition in the message box while the user speaks, not only after
  recording stops. Revise the live phrase without duplicating it or overwriting
  manual draft edits. Keep capture independent of ASR latency and requests bounded.
- If the session is replying and the message box is hidden, transcription still
  happens immediately; hold the draft and insert it when the message box returns.
- Do not auto-finish on silence, a maximum turn duration, or a helper lifetime
  timer. Keep local ASR requests bounded independently of recording duration;
  genuine device/inference failures must be reported rather than hidden.
- A turn longer than the ASR 32 s budget must be split into safe chunks and the
  text joined; it must never fail with "Audio duration outside finite budget".
- Failures must append to the local log at `~/.local/state/tui-voice/voice.log`
  (override `TUI_VOICE_LOG_DIR`) with the helper error and traceback.

## Read-aloud

- Read-aloud is a visible setting with an explicit On/Off switch.
- It speaks completed assistant replies through the local Kokoro model and the
  local speakers. No cloud speech.
- The local voice is selectable: Heart, Velvet, English Rose, Dora.
- The footer speaker icon is the quick control; it must stop the active
  `say` process, not just hide the label.
- It must remain functional; do not silently remove it or move it to another
  surface.

## Live Conversation

The [Live Conversation policy](docs/memory/live-conversation-pr7.md)
distinguishes the selected conversation model from local speech processing.

- Live Conversation is **optional and starts Off** on both surfaces. In the
  **Desktop app**, use the Voice pill row, `Ctrl+Alt+L` (the shared,
  rebindable `live` voice action) or the Live tab switch. Live's On state is never
  stored, so it never starts by itself after a restart.
- On Desktop a spoken turn goes to **the chat where you turned Live on**, to
  that chat's agent and selected model. Live can keep running while you look
  at another chat in the same window and the original tab remains available.
  The bottom status names the original chat and offers **Return to chat** and
  **Turn Live off**. It never shows spoken words in another chat.
- Live should start speaking promptly and avoid reloading the local voice model
  at every sentence break. It starts a reusable speech worker while listening,
  keeps the configured idle limit, and tries to bring the worker back if it
  unloads. The first available sentence starts without waiting for more text.
  On Desktop the helper starts with the first sentence in the batch and can
  prepare the next one while it plays. Gaps can still happen while waiting
  for text, synthesis, or the next playback request; this is not gapless audio.
- Live replies are read as a **spoken summary**: prose is read; code blocks,
  tables and bare file lists are skipped with one short spoken cue each ("Code
  skipped."). Tool output is never spoken. Ordinary read-aloud is unchanged and
  never speaks a reply Live already owns.
- Live is **hands-free with barge-in**: it listens continuously while On and a
  normal pause finishes a turn. Speaking over a reply silences that reply's
  playback immediately and for the rest of the reply. Speaking **never cancels
  the model's work** (owner decision 2026-12-05, "Stop voice, queue words").
  Only the chat's own Stop control stops running work. A full Live queue stops
  Live and applies the same recovery as Off.
- **Desktop shows your newest whole recognized words** in the existing Voice
  footer beside the message box in the original chat. This short preview is
  read-only; typing, Enter and edits remain yours. Local recognition commits
  shorter chunks and reuses their text for the final turn, with one bounded
  worker and no extra recognition pass. It skips short cuts when busy.
- **Desktop submits only normally finalized turns.** Each carries its own
  native message ID and is sent to OpenCode's queue, never as a mid-reply steer.
  The native queued row is visible while any older reply is still working,
  including one you typed. Native acceptance clears Live's copy; delivery makes
  it one chat message. Only matching inbox delivery gives Live ownership of
  the reply's speech; a newer matching delivery retires the old reply.
  A busy or unknown chat status at submission never requests a wake to start
  queued work. A confirmed idle submission can request one. Already queued
  text can remain queued after the chat's Stop button or at the exact idle
  boundary. Live never automatically retries a send or withdrawal whose result
  is uncertain.
- On Desktop, Off or failure stops capture and playback and may withdraw only
  Live's own still-pending message IDs on the original connection. Clear the
  preview first. Return known unsent or confirmed withdrawn words to the
  original draft once, including unsent words recovered after a helper failure.
  If the result is unknown, tell the user to check the chat before repeating
  the words. Delivered text stays in chat.
- **TUI Live** still holds finished words until the reply ends, including a
  reply you typed. The chat's own Stop lets the held turn go next; other
  interruptions return held and still-recognizing words to the draft. The TUI
  keeps its optional read-only line above the message box visible during
  replies, shows the latest words on narrow terminals, and keeps the footer
  one row tall.
- Live and manual dictation share the one microphone reservation; only one of
  them can listen at a time.
- **Only while it is explicitly On** may it listen continuously, submit
  finalized spoken turns to the model the user already selected, and speak the
  replies. This is the only automatic submission in the plugin; manual
  dictation still never sends (see Dictation).
- Ordinary read-aloud stays a separate control. Muting Live must not write the
  read-aloud preference, and Live must not start muted because read-aloud is Off.
- Turning Live off, changing mode, closing the original tab or window, or
  losing the original chat, connection or selected model stops capture and
  playback and preserves known unsent words in the original draft. The TUI still
  stops when you switch chats. Desktop also stops on a switch if it cannot
  keep a visible status and a way back in that window. A background Desktop
  turn is sent only when OpenCode can confirm the original tab, connection,
  committed model and provider endpoint. Live never changes the model from the
  background to force a match.
- Speech stays local: microphone audio, Whisper recognition and Kokoro speech
  never leave this machine and no audio is uploaded.
- The conversation model may be the model already selected in OpenCode,
  including a cloud/remote model. Only while Live is On, finalized speech turns
  are sent to that model and its replies come back; those turns and replies
  leave the machine when the provider is remote. The TUI and the Desktop Live tab
  say so, and both name the remote model when Live starts. Neither may describe a
  remote model as local.
- The TUI footer stays one row; Live state uses the existing footer, not a new
  surface. On Desktop, Live state uses the existing Voice pill.
- Changing the selected model while Live is On — provider, model or variant, or
  the model becoming unavailable — stops Live with a message; the user turns it
  on again to use the new model.
- A chat on a **remote OpenCode server** always counts as cloud, even when that
  server's model is on its own loopback address: the turns leave this machine.
- Desktop chats are identified by server and session together; unsent Live
  words are only ever written into the chat (on the server) they came from.
- While Live is On it owns the microphone and the speaker: manual dictation,
  Read the last reply and voice previews wait until Live is turned off.

## Settings

- Settings are global and persisted under `tui-voice`.
- The screen tunes: input device, speech
  threshold, input gain, microphone test, read-aloud, read-aloud voice, unloading
  voice models when idle, reset.
- Defaults: manual on/off recording, automatic microphone, −35 dB, 0 dB gain,
  read-aloud Off, Heart, models unload after 30 minutes idle (choices: Never,
  1, 5, 10, 30 min, 1 hour). An explicitly saved read-aloud choice is
  preserved by **Reset to defaults**.
- Keyboard: `↑↓` select, `←→` change, `Enter` choose, `Esc` close.
- Settings must affect the actual recorder, not just the UI.

## Privacy and scope

- Audio is local; temporary capture files are deleted after transcription.
- Warm ASR/TTS workers are local IPC helpers (AF_UNIX on POSIX; a loopback
  endpoint with a per-user token on Windows); keep them local and optional.
- No cloud speech service, TV, ADB, Control Center login, or audio upload.
  Manual dictation never sends. Live Conversation sends only finalized text
  turns to the model the user already selected, only while it is On, and the UI
  says when that model is remote (see Live Conversation).
- Use a local Whisper/Kokoro stack; the plugin provisions its own by default
  (`setup_stack.py`). Do not add a remote speech provider; Live Conversation
  uses only the model the user already selected in OpenCode, and its audio
  never goes to that model.

## Portability, dependencies and testing

- **Every change is tested for multi-OS compatibility.** The supported matrix is
  native Linux on glibc (Debian/Ubuntu first, plus Fedora/RHEL, Arch, openSUSE),
  WSL2, and native Windows x64. Alpine is supported for the audio packages only;
  the speech stack cannot install on musl (no `onnxruntime`/`ctranslate2` wheels)
  and must refuse with an explanation. Windows ARM64 is refused for the same
  reason until win-arm64 wheels are verified. A feature is not done because it
  works on the development host alone; record which OS families were exercised
  and name any that were not.
- **Every required dependency is verified, not assumed.** From a clean state,
  prove that the audio packages (`ffmpeg`, PulseAudio/PipeWire or ALSA tools, or
  the pinned verified ffmpeg download on Windows), a supported Python, and the
  Whisper/Kokoro models and virtualenvs are present or installed. Nothing may
  rely on one developer's home directory, checkout, shell profile, or
  preinstalled tools.
- **Dependency provisioning ships as a deterministic script in this repository.**
  `platform_deps.py` (OS packages) and `setup_stack.py` (models and virtualenvs)
  are the only supported paths: fixed package allow-list, pinned versions and
  SHA-256 for every download, argv-only commands, idempotent reruns that change
  nothing when the machine is already correct, and an actionable error naming the
  exact command when privileges or network are unavailable. Do not replace them
  with prose setup steps or an interactive installer.
- **No manual procurement step is acceptable.** A user on a supported OS with a
  network connection must reach working dictation and read-aloud without
  downloading a model by hand or building a virtualenv. Offline installs may copy
  an existing model set (`--models-from`) but stay hash-verified.
- Never fall back to a cloud speech provider when a local speech dependency is
  missing; fail with the deterministic command that fixes it. Live Conversation
  is not a fallback: it uses only the model the user already selected in
  OpenCode.

## Verification gates

- Fresh TUI from outside the repository: `🎙` microphone icon is in the bottom footer.
- `Ctrl+Alt+V`/`F9`/`/dictate` changes it to `Listening`.
- A test turn inserts the exact transcript and does not send.
- A manual dictation turn during a running reply queues its draft text and
  inserts it when the message box returns.
- Settings dialog opens with `Ctrl+Alt+S`, uses the active theme, and values stick.
- Read-aloud On produces local speech; Off produces none. Muting during speech
  and unmuting resumes the interrupted reply.
- Live Conversation stays Off until switched on; while On a spoken turn reaches
  the selected model (local or cloud) and its reply is spoken; a cloud model
  shows the remote notice naming the provider, and audio stays local; turning it
  off or changing mode stops stale capture/playback and keeps unsubmitted
  words. Desktop switching within a window never routes words to the new chat;
  closing the original tab or losing its model/connection stops Live.
- Desktop Live shows the newest whole words in the existing Voice footer only
  in the original chat. A normally finalized turn appears as a native queued
  row while an older reply runs, then as one chat message on delivery. Busy
  and unknown status never request a wake. Off withdraws only pending Live
  IDs when confirmed on the original connection. TUI Live still holds turns
  locally until the reply ends.
- Plugin survives a full TUI restart.
- `voice_helper.py doctor` reports audio and speech ready on a clean supported
  OS, and names the exact command when something is missing.
- `setup_stack.py --install` is idempotent: a second run keeps the existing
  files and virtualenvs and changes nothing.
- Dependency installation was exercised on every OS family claimed as supported;
  untested families are named explicitly in the handoff.
