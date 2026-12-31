# Architecture

For Desktop dictation, a nonempty final transcript cleaned to silence
sets `retract` on the finish reply. The composer removes only the provisional
suffix it still owns. An empty final instead preserves the preview; neither
case sends a message.

`tui-voice` is a local OpenCode plugin with a TUI half, a Desktop GUI
half, and for OpenCode Desktop 2.6 a server half that registers the
Desktop RPC. It has no network service of its own beyond the loopback
worker transport and the Desktop 2.6 per-process token broker
(`src/desktop_auth.ts`) described below; the native source build's optional
`/api/voice-desktop` listener is described separately.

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
| `src/index.ts`, `src/desktop_rpc.ts`, `src/desktop_auth.ts`, `src/desktop_runtime.ts` | Desktop 2.6 server half: plugin `tui-voice` registers RPC `tui-voice.desktop` (`request`, `status`), gates `request` on a loopback-issued per-process token, and shares one local channel, preview and worker runtime across locations |
| `src/native_live_ctx.ts` | Live conversation binding over the plugin context's `session`, `provider`, `model` and `event` APIs |
| `src/plugin_runtime.ts`, `src/voice_release.ts` | Resolves the local speech stack and the receipt-pinned Voice release (`TUI_VOICE_RELEASE` or the plugin data directory) |
| `gui/init.js`, `gui/plugin.toml`, `gui/composer-controls.js`, `gui/voice-io.js` (reply sound and the server connection) | Desktop 2.6 Psychoscript window half (contract 1.22): Settings page, commands, overlay, message menu, the `Server.RpcAsync` client with its loopback token fetch and native `/api/voice-desktop` fallback; `composer-controls.js` is the shared toolbar selector |
| `tools/install_desktop_release.py` | Verifies a `build_voice.py` release (receipt hashes, safe names, no extra files or links), installs it idempotently with `receipt.sha256` and copies generated `gui/release.js` |
| `live_mode.ts`, `live_controller.ts`, `opencode_live.ts` | Live conversation run lifecycle, turn scheduling/barge-in/spoken summary, and the OpenCode v2 adapter (shared by TUI and Desktop) |
| `package.json` | `.` (server), `./tui` and `./gui-experimental` (`gui/plugin.toml`) entrypoints |
| `README.md` | Product page for users |
| `INSTALL.md` | Install guide: global vs project-local scope |
| `rules.md` | Current owner contract |
| `HANDOFF.md` | Current state and limits |
| `docs/` | This documentation |

The earlier Desktop 2.5 main-process Ipc modules (`src/main.ts`, `src/ipc.ts`,
`src/gui_main.ts`, `src/read_aloud_sync.ts`, `src/keybind_sync.ts`), the
legacy Desktop Live binding (`src/live_desktop.ts`, `src/speech_progress.ts`),
the Solid renderer helpers (`src/desktop_draft.ts`, `src/stall_guard.ts`,
`src/pending_buffer.ts`) and their tests were removed on 2026-12-21
(card 12.5 DoD 1). Desktop 2.6 uses `src/index.ts` and `gui/init.js` only.

The TUI half is loaded globally from `~/.config/opencode/cli.json` by absolute
path. The Desktop half is the `./gui-experimental` export and is loaded by the
Desktop host; both share the helper, the voice list and the warm workers.

For OpenCode Desktop 2.6, `package.json` exposes `"."` (`src/index.ts`) and
`"./gui-experimental"` → `gui/plugin.toml` (Psychoscript contract 1.22,
entry `init.js`). The server half registers RPC `tui-voice.desktop`
(`request`, `status`) and shares one runtime across locations
(`src/desktop_runtime.ts`, `src/desktop_channel.ts`). Because any
authenticated API caller can reach plugin RPC, `request` requires a
per-process token from the loopback-only broker in `src/desktop_auth.ts`
(`status` reports its ephemeral `desktopPort` without side effects); the
window fetches the token with `Http.FetchAsync` and calls
`Server.RpcAsync("tui-voice.desktop", "request", { body, token }, options)`,
unwrapping `{status, body}`. When the RPC route is absent it falls back to
the native source build's `POST /api/voice-desktop` route through
`Server.RequestAsync`. `src/native_live_ctx.ts` binds Live through the
plugin context's `session.get/prompt/instructions`, `provider.get`,
`model.list` and `event.subscribe`; without `session.active` it reads
whether the chat is working from the session's `time.busy`/`time.idle`
markers. A working chat starts Live too (see Desktop steering below); only an
unreadable state refuses. A refusal is a `LiveAdapterError` whose plain words
travel as `reason` in the 409, listen and cancel answers; any other failure to
start gets one fixed sentence there. The release is
loaded from `TUI_VOICE_RELEASE` or `<data home>/tui-voice/release` only when
`receipt.sha256` pins `release.json` and every file hash matches;
`tools/install_desktop_release.py` installs it and copies generated
`gui/release.js`.

Two stock Desktop 2.6.5 limits are recorded in
[Native installation](NATIVE-INSTALL.md#opencode-desktop-265-plugin-stock-app):
the stock app keeps no space free for the Live orb and does not move it with
the message box (the two buttons are there from 2.6.6 on); and the plugin server context has no
`session.active`, `session.inbox` or `session.message`, so pending
cancellation and history confirmation return `"unknown"` and can warn
"Check the original chat". A changed manifest or GUI needs a server location
reload plus a Desktop window reload (View → Reload) so the plugin host
fetches `/api/plugin` again.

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

## Live conversation flow (TUI and Desktop)

```
Ctrl+Alt+L / Voice pill or footer / Live tab switch   (Off by default)
        │
        ▼
LiveConversationMode (live_mode.ts) + LiveConversationController (live_controller.ts)
        │   shared by both surfaces; the host binding differs:
        │   TUI      → opencode_live.ts over the TUI context
        │   Desktop  → gui/init.js overlay + src/desktop_channel.ts over the
        │              `tui-voice.desktop` RPC, bound by src/native_live_ctx.ts
        ▼
voice_helper.py listen --silence S   (TUI: spawned directly;
        │                             Desktop: server channel via gui/init.js,
        │                             one microphone reservation shared with dictation)
        ▼
speech_start / partial / speech_end / turn  ──▶ controller ──▶ session.prompt (original chat, its model)
   │                                  │
   │                                  └─ onView(text, status) ──▶ Desktop: words beside the orb
   └─ partial: words from committed audio (helper: live_conversation.py,
       opted in with `--partials`; Desktop also requests `--fast-preview`)
                                             matching inbox delivery, then reply text
                                                          │
                                         speechText(): prose read; code, tables and
                                         bare file lists → "Code/Table/File list skipped."
                                                          ▼
                                         voice_helper.py say (TUI) / server `speak` through
                                         gui/init.js Audio.PlayBytesAsync (Desktop)
```

> The handshake, steering and teardown notes below sometimes say "main" or
> "window" for the earlier Desktop 2.5 split. In Desktop 2.6 the same rules
> live in `src/desktop_channel.ts`, `src/native_live_ctx.ts` and `gui/init.js`;
> the 2.5 main-process Ipc was removed on 2026-12-21.

- **Live words on screen.** `onView(text, status)` feeds a short label of
  the newest recognized words to the Desktop 2.6 overlay in `gui/init.js`,
  above the orb in the original chat. `desktopChannel` keeps the latest words
  with a change number (`seen`); the window's `listen` poll, five times a
  second, gets them only when they changed. It prefers complete words and fits a suffix of whole characters
  for unspaced text. It's read-only and clears accepted text when the native inbox
  takes over. It clears before draft recovery. Another chat shows
  the orb, its status and the way back, without words.
  The TUI still shows a read-only line at `session.composer.top` when that slot
  is mounted. It fits the latest words, hides outside the original session,
  and keeps the footer one row tall. Without the slot, TUI Live works without
  captions. A helper exit before a final can recover its last unsent partial.
- **Dictated words on screen (Desktop).** Dictation `partial` events take the
  same `listen` poll. `dictationDraft` in `gui/composer-controls.js` owns only
  the text it wrote: a correction replaces that text, and after an edit or a
  send every word already shown belongs to the person and is not written
  again. The host applies edits a moment later and drops them while Settings
  is open, so an edit counts only once its text was seen, and no second edit is worked
  out while one is on its way (150 ms at most; an app that takes longer could
  show words twice). The final transcript
  goes through the same rules. A dictation that fails keeps its words.
- **Reading the open phrase.** A cut needs a gap of at most -58 dBFS, which a
  normal room rarely has, so Live could show nothing until the pause (7.7 s
  measured on computer-made speech with -55 dBFS noise). The helper therefore
  also reads the phrase still being spoken, for the screen only. It starts
  only while a voice is heard and no other work waits, and only when the last
  reading, scaled to the length of the phrase, says it will be done 0.2 s
  before the pause that ends a turn is over, and in 0.6 s at most. Subtract
  quiet time already heard: 0.1 s into a 0.8 s pause leaves 0.5 s to read.
  At the minimum 0.2 s pause, only an initial zero-cost estimate with no
  elapsed quiet fits. This is a projection, not a timing guarantee. A slow
  computer therefore does one early reading and no more. A running reading
  cannot be stopped: if the engine stalls, the final waits for it. The final reads the phrase again, whole. Measured after: first
  words at 0.8 s, the same final text at the same time.
- **Desktop fast preview.** The helper cuts shorter, non-overlapping chunks
  at quiet gaps. The final reuses the same recognition results, and repeated
  words across a short cut are not removed as duplicates. The existing hard
  chunk limit stays in place when there is no clear gap. A single worker handles
  recognition, and short
  cuts are skipped under load. The TUI's chunking is unchanged. Earlier
  unlimited speculative reads of the same audio were rejected: they could delay a final,
  make a busy recognizer look absent, or leave abandoned audio queued. The
  earlier Desktop strip was measured in Chromium at 260 px; that measurement
  does not cover the Voice footer. The worker was also hardened:
  `stack/asr_worker.py` now answers through `reply()`, which survives a client that has
  already left (before, that write could end the worker); it takes effect when the speech
  stack's worker file is next refreshed by `setup_stack.py`.
- **Live speech latency (2026-12-06).** Desktop did not prewarm the voice
  model; one `say` helper per sentence paid most of the cold load repeatedly.
  An early synthesis-only test took 5.97 s cold versus 1.1–1.4 s warm for one
  sentence. `listen` now requests a warm speech worker in the background for
  Live only. The original fixed-batch path only handed the next batch to the
  helper once the current playback ended. Even settled text incurred another
  helper start and synthesis after an audible sentence.
  A Desktop main that advertises `liveSpeechStream` now runs `say
  --stdin-stream`: the first settled phrase starts immediately and a bounded
  `speechInput` call sends the next phrase while the current one plays.
  One synthesis operation prepares one chunk ahead. The helper reports
  `phrasePlayed` only after the last WAV for that phrase plays; it may have
  several WAV chunks. The renderer and main each cap the stream at two
  outstanding phrases, validate ordered progress, and keep extras in the
  controller's bounded queue. Appends and EOF are scoped to the original
  window and playback request. A drained helper can wait 750 ms for more
  model text, then closes; that allowance does not hold back ready audio.
  Stop immediately cancels the exact streamed player tree, not just its
  input pipe, and main confirms it only after the helper closes. The helper
  also checks Stop at the actual device or external-process start; a
  prepared clip may not start after that in-process stop is accepted.
  On Windows, an external player starts only inside a job that kills its
  members when the helper dies, even when Desktop launches the speech
  interpreter directly. If Windows refuses containment, Voice reports an
  error without starting the player. A failed kill or an expired wait does
  not release the speaker for replacement playback.
  An older matching main keeps the fixed-batch path instead
  of accepting a flag it cannot honor. Ordinary read-aloud and terminal
  Live keep their existing input formats. Waiting for the model or for slow
  synthesis can still be audible.
  - **Natural read-aloud (2026-12-07).** Text was flattened with every line
    joined by a space, so a heading or list ran into one long sentence with
    flat intonation. `speechText` now keeps one entry per Markdown block
    (wrapped paragraph lines are joined) and ends every finished block that
    has no closing mark with a period; an unfinished trailing block is left
    alone, so already spoken text never changes. `voice_helper.chunks` does
    the same for ordinary read-aloud, drops list markers, and starts a whole
    reply with its first sentence (then one more short chunk) instead of a
    420-character paragraph: silent timing on this PC fell from 4.3 s to
    0.5 s before the first words could play. Chunk ends (2026-12-09): the
    first chunk is the whole first sentence when it fits 420 characters
    (a sentence ending exactly at the limit counts). Every later chunk ends
    at its last real sentence end within its budget ("Dr." and other
    abbreviations are not ends), else at a clause mark (comma, semicolon,
    colon, dash). A ramped chunk takes the clause mark rather than growing
    to a whole sentence, because a long second chunk left a measured 2.08 s
    silence while it was synthesized. Only a sentence longer than the limit
    with no clause mark is cut between words. While Live is on,
    `live_mode.ts` puts `LIVE_SPOKEN_STYLE` into the chat's session
    instructions under `tui-voice-live-reply-style` and removes it on stop
    (bounded; a failed removal is reported). No message carries it. Kokoro has no emotion control: expressiveness comes from
    the reply's wording and punctuation.
  - **Live mic mute and spoken tails (2026-12-07).** A `live-mic` composer
    pill toggles `LiveConversationMode.setMicMuted`: mute uses the helper's
    graceful stop and keeps the run (replies still play); unmute opens a new
    capture whose turn numbers continue after the run's highest. Every clip
    gets trailing silence in `voice_helper.with_spoken_tail` (0.35 s after a
    sentence end, 0.12 s otherwise) because the model trims clips and native
    playback stops at the nominal length; damaged WAVs are left unchanged.
    The pill's `show` must read signals (2026-12-09): the host re-runs it only
    when a signal it read changes, and the run it depends on is not reactive,
    so it was decided once while Live was starting and stayed hidden. It now
    reads `livePhase`, `liveTarget`, `liveOn` and `liveRunning` (set by
    `createDesktopLive`'s `onRunning` when the start finished and on idle).
    When it hides, the renderer logs `tui-voice mic pill hidden <reason>`
    once per reason (`desktopLive.hiddenReason`). The legacy Solid renderer
    and its bundle test were removed on 2026-12-21; Desktop 2.6 uses the
    overlay in `gui/init.js`.
  - A warm-worker miss still allows ordinary CPU speech to synthesize cold.
    Automatic warming and restart attempts share a nonblocking lock and
    30-second failure record across helper processes, separate from the
    microphone's worker start lock. If private state is unavailable, automatic
    recovery is skipped; explicit `warm --start` remains available.
    CPU synthesis-only `say --no-play` does not start automatic recovery.
  - `warm --set-idle` persists the limit before applying it to running workers.
    A failed save returns a nonzero exit and leaves running workers unchanged.
    Desktop 2.6 sends the same operation through the `tui-voice.desktop`
    plugin RPC; its **Unload now** button sends `warm --stop` only when no
    capture or playback owns the desktop channel. The earlier native source
    build used `/api/voice-desktop`.
    New workers use the saved limit unless an explicit command-line or
    environment limit takes precedence at launch. A save that lands while a
    worker is starting is applied when that worker first answers, even if
    there was no endpoint when the settings command looked. Updates to a
    ready worker serialize on its own settings lock, not the startup lock.
    The files live under `worker-control`
    in the local Voice state directory (`%LOCALAPPDATA%\tui-voice\state` or
    `$XDG_STATE_HOME/tui-voice`, default `~/.local/state/tui-voice` on POSIX).
    Socket/log overrides cannot redirect these files. The directory and files
    must be user-private; a file is saved by replacing it with a unique private
    temporary file, not by rewriting it under another process.
  - The helper emits `playing` with a measured WAV duration before handing
    audio to the player and `played` after it returns successfully. Desktop
    main passes these records to the owning window. For a valid WAV chunk of
    at most five minutes, the window allows its announced duration plus 90 s;
    a matching completion then re-arms the 90 s allowance for the next event.
    A missing or invalid duration gets no extra time. Installing this relay
    requires a fresh Desktop main; a window reload alone is not proof that
    the relay is running.
- **Live handshake (introduced 2026-12-05).** Installing a new bundle into a running
  Desktop reloads the window's code but not main's. A main loaded before Live
  existed drops the unknown `conversation` input and starts plain `dictate`, so
   nothing would ever be sent. The guards are:
  1. **Before anything starts**, the window reads main's `status` (read-only)
       and requires `live: true` plus `liveSpeechProtocol: 2`. Protocol 1
       and older main processes are refused before capture. On a mismatch, Live turns off with
     `LIVE_MAIN_OUTDATED` ("different versions… Quit and reopen OpenCode…
     Nothing was recorded or sent"). No capture, no dictation finish, no
     read-aloud stop. A D7-era main also lacks the field and is refused here.
     That is a version mismatch, not proof that it cannot run Live.
  2. **During start**, capture events are held until main's start answer echoes
     `conversation: true`. Until then a resting "listening" phase is shown as
     "starting" (`CaptureGate`).
  3. **Without the echo**, held events are dropped and the turn ends through the
     bounded `abandon`. The message says the microphone turn stopped only if
     main confirmed it (`LIVE_MAIN_MISMATCH_STOPPED`); otherwise
     `LIVE_MAIN_MISMATCH_UNCONFIRMED`.
  4. **An unconfirmed start** (its answer lost past `LIVE_START_REPLY_TIMEOUT_MS`,
     10 s, or the request rejected on the window's side) may already be
     recording. Held events are dropped, that exact turn is abandoned with
     release verification before the capture settles, and a late answer is
     ignored (`LIVE_START_LOST_STOPPED` / `LIVE_START_LOST_UNCONFIRMED`). A
     start that main itself refused never reserved the microphone.
  **Confirmed means the recorder is gone, not that main answered.** Main
  acknowledges `abandon` (or reports a turn "no longer active") as soon as it
  ends the turn; the recorder may still be exiting. `status` therefore reports
  `captureTurn`, the turn whose recorder still holds the microphone, cleared only
  in `releaseCapture`. The window counts a stop as confirmed only when, within
  `LIVE_RELEASE_TIMEOUT_MS` (8 s), `status` no longer names its turn. That
  deadline is one independent timer for the whole check: a `status` request that
  never answers still ends it as unconfirmed, and a late reply is ignored. A
  capture that already ended ignores later `stop` and `cancel` calls, so its
  outcome is reported once.
  An older window needs nothing from a newer main: it sends no capability
  request and ignores the extra fields.
- **Speech gate (2026-12-05).** `live_conversation.py` gates speech exactly as
  dictation does: the threshold setting (default −35) is calibrated as a peak
  gate, but `audible` measures RMS, so the gate sits 18 dB lower
  (`RMS_CALIBRATION_DB`: −53 dBFS RMS by default). It keeps 0.6 s of audio from
  before detection (`PREROLL_SECONDS`, like `voiced_span`'s lead). Before this,
  Live's gate was 18 dB stricter than dictation's. At ordinary microphone levels,
  soft words never started a turn, and quieter stretches counted as silence,
  ending the turn early ("Hello." | "is alive."). Synthetic check
  (`artifacts/temp/desktop-live/check-live-accuracy.log`, real Whisper): 0/32
  word errors at 0, −12 and −20 dB, where the old gate gave "Hello. | this thing
  alive." at −12 dB and nothing at −20 dB.
- **Noise floor (2026-12-05, Reviewer finding).** A lower gate alone let steady
  room noise above −53 dBFS count as speech, so a turn never reached its pause.
  The noise floor is the quietest 20 ms frame of the last
  `NOISE_WINDOW_SECONDS` (3 s), in and out of a turn. A frame starts speech
  only when it is `NOISE_MARGIN_DB` (10 dB) above the floor. An open turn holds
  while frames stay `HOLD_MARGIN_DB` (8 dB) above it (hysteresis). A sound that
  has stayed within `STEADY_DB` (6 dB) for `STEADY_SECONDS` (1 s) becomes the
  floor at once, so steady noise ends a turn in about 1 s. Speech dips to the
  background between words, well over 8 dB, so the floor never learns the voice
  (Reviewer rounds 2–3). Tests pin both sides of the hold margin: word gaps
  9.1 dB below speech stay one turn; background swinging 6.85 dB ends it.
  Speaking the moment Live starts is detected at the first gap between words;
  the 0.6 s pre-roll keeps the start.
  Limits: background that swings more than 8 dB (a TV, music, other voices)
  cannot be told from speech by level alone and keeps a turn open. A sustained,
  unvarying sound held over 1 s (a long "ummm") counts as steady and can end
  the turn.
  Synthetic check (`check-live-accuracy.log`; 3 turns expected): every turn ends
  on the pause, in silence and under −60 and −47 dBFS noise. 7 of 9 cases give
  exactly 3 turns and 0/32 errors. Under −47 dBFS noise, −12 dB speech gives 5
  turns and 1/32 errors; −20 dB speech, almost at the noise level, gives 4 turns
  and 13/32 errors.
  This level-only rule is now the fallback (below).
- **Local speech model (2026-12-05, owner decision).** Four Reviewer rounds
  showed that loudness alone cannot tell speech whose quiet parts sit close to
  its loud parts from noise that varies as much. It also cannot tell a fan
  switching on from a voice in its first 100 ms, which interrupts a reply. The
  owner chose to use the local Silero VAD model (1.2 MB ONNX), already shipped
  with faster-whisper in the speech stack. Nothing is downloaded and no audio
  leaves the machine. `live_vad.py` streams it at 512 samples (32 ms) with 64
  samples of context and carried state. Only a voice the model hears (score
  ≥ 0.5, above the calibrated gate) starts a turn. Only the model (≥ 0.35)
  keeps a turn open, so noise the model rejects never holds one, steady or
  pulsing (Reviewer round 5). The model scores 32 ms windows, so a word's first
  frames can read "no voice". A loud frame it has not yet confirmed defers the
  end of a turn for at most `VAD_GRACE_SECONDS` (0.1 s) and never resets the
  pause timer. A real 0.78 s gap had measured as 0.80 s and split "Hello. |
  this thing alive." before the grace. `load()` proves the model can score a
  window of silence before Live reports "ready", then resets its state. Every
  later score is checked as well: an error, or a score outside 0–1 (NaN
  included), is a failure. A model that fails mid-capture drops any pending
  grace, falls back to the level rule, and `voice.log` records
  "live speech model failed; level gate used". When numpy, onnxruntime or the
  model is missing, `voice.log` records "live speech model unavailable" with the
  reason, and Live uses the level rule.
  **The recorder opens before the model loads (2026-12-09).** `_dictate`
  loads the model on the `tui-voice-vad-load` thread and opens the recorder
  at once. Until the model answers, every sample goes straight to the level
  rule, so no word waits and speaking over a reply interrupts it at once. The
  model takes over between turns once it is ready (`attach_vad`, logged once
  as "live speech model ready"). It never takes over while a turn is starting
  or open: its first frame has no score, which would reset the level rule's
  count and could lose a short word. Audio is never held and replayed: a
  replay on the recorder thread could trip the 10 s device watchdog and
  delayed barge-in (Reviewer, 2026-12-09). Cause: on a cold start the model
  load took about 9 s before the recorder opened, while the window already
  said "Live ? hearing you", so the first words of the first turn were lost.
  Measured in a private Desktop, Live start ? recorder fell from 13.4 s to
  1.8 s, and start ? first spoken reply from 57 s to 12.5 s.
  Synthetic check (`check-live-accuracy.log`, real Silero and Whisper; speech
  at 0/−12/−20 dB × silence/−60/−47 dBFS noise):
  - turns: all 9 cases give exactly 3 turns, ended by silence (level only: 7/9);
  - words: 0/32 errors in 8 cases, 1/32 for −20 dB speech under −47 dBFS noise
    (level only: 13/32);
  - a fan switching on after silence at −60, −47 or −40 dBFS starts no turn
    (level only: 2 false turns);
  - pulsing noise after "Hello." (200 ms at −50 and −40 dBFS) ends the turn at
    2.28 s (level only: held open until stopped).
  Cost: speech_start comes 147–187 ms after the first word, against 87–147 ms,
  so a reply is interrupted about 60 ms later.
  Remaining limits: other voices (a TV, people nearby) are voices to the model
  too. Speaker playback of Live's own reply counts as speech; headphones are
  advised in the start notice.
- Speaking over a reply (`speech_start`) stops playback and marks the reply
  `silenced` (`silenceResponse`): its remaining text is never spoken, but the
  model's work is **not** cancelled. Before 2026-12-05 it called
  `cancelResponse`, which ends in `deps.interrupt()` and aborted a running
  agent's tool calls (a command was cancelled mid-run). Owner decision
  2026-12-05, "Stop voice, queue words".
- **Desktop steering.** On normal finalization the controller mints a message
  ID and makes one `session.prompt` request with `delivery: "steer"`. OpenCode
  admits it durably, then promotes it to chat at the next safe model step,
  including during a continuing run. Its native queued rows are for `queue`
  inputs only. Partials never submit. This does not call `session.interrupt`,
  change the selected model, or cancel an executing tool. Busy or unreadable
  status suppresses `resume`, the request to wake an idle runner, even if
  the chat becomes idle during preflight. An already-running chat can consume
  steers without a wake. Desktop's native Stop separately checks for
  pending steers and can start a new execution for them. It does not use
  the `resume` flag from the original prompt. A late busy-origin steer
  after that check can stay pending.
- **Speaking to a working chat (plugin context).** `steersWhileBusy` makes a
  finished turn go out at once, with `resume: false`, instead of waiting for
  the reply to end. If that reply *succeeds* without having read it (no
  `session.inbox.delivered` for its ID), Live sends the exact same message
  once more with `resume: true`. For a known ID the server returns the first
  message, waiting or already read, and only wakes the chat (OpenCode 2.6.6,
  `packages/core/src/session/session.ts` and `test/session-owned.test.ts`), so
  nothing is duplicated. A reply that failed or was stopped does not wake it. A
  Stop still on its way to Live can lose that race, as with OpenCode's own Stop. Live makes no other automatic
  retry on an uncertain result.
  If the prompt reply is lost, dispatch permits a read of that exact Live
  ID in the original chat, not cancellation. A matching queue entry proves
  pending ownership. An empty queue alone proves nothing: look for the
  matching user message before reporting delivery. Without evidence, warn
  and withhold the speech rather than sending it again.
- **What the message box shows.** The window half draws two buttons in the
  `composer.toolbar` slot (`messageBoxSlot` in `gui/init.js`) from one phase:
  `opening`, `recording`, `writing`, `starting`, `listening`, `thinking`,
  `speaking` or `stopping`, plus ` muted` during a call. Desktop 2.6.6 and
  2.7.0 keep the drawn message box when a slot in it calls `Refresh`, but not
  when a contribution is added. So `drawMessageBox` withdraws the slot and
  adds it again, only when what it shows changes. The slot row takes all free
  room, and the waveform is pinned past its end, over the greyed-out Send, so
  the waveform, Send and Stop share one place (`canOfferLive` decides).
- **TUI hold.** While a reply is executing,
  `readyTurns` returns nothing, so spoken turns wait. "Executing" is the reply
  Live sent **or the chat's own state** (`deps.chatBusy`, from the adapter's
  `status(sessionID)`), so a reply typed in the chat is respected too. A held
  turn is sent when an execution ends. `session.execution.interrupted` carries a
  reason: only `user` (the chat's Stop button) sends the held words; `shutdown`,
  `superseded` and `inactivity` return them to the message box and start no new
   work. The adapter still submits with `delivery: "queue"`.
   A missed start or end notice is reconciled by the hold watch: while words are
  held, the chat's status is read every second, and two idle readings in a row
  close a stale reply and send the words. If Live's message was never seen
  delivered, the inbox is asked first (`deps.isPending`, read-only): a message that
  is still listed, or an inbox that cannot be read, leaves everything held so OFF can
  still cancel it; only "no longer listed" means the delivery notice was lost and the
  reply is over. The read takes time, so when it returns Live rechecks that delivery
  has still not been seen, that the chat reads idle right now, and that the two idle
  readings still hold; otherwise the answer is stale (the message may have been
  delivered and its reply started meanwhile) and the reply is left open. Delivery, and any
  accepted event on Live's reply, also reset the count of idle readings, so readings
   taken before the reply began are never combined with one new idle poll to close it.
   A running chat has no deadline. A non-Stop interruption also restores words
   whose transcript arrives later (`returnHeldWords`, `returnOnly`).
- **Inbox ownership and recovery.** `session.interrupt` is chat-wide and
  "does not delete pending input". Live leaves it to the chat's Stop control.
  Off and failures stop speech and withdraw only the run's own still-pending
  IDs via `session.inbox.cancel`; on Desktop that call stays on the pinned
  original connection. Live never adopts a different ID from an acknowledgement
  or matches by text. Only known unsent or confirmed withdrawn words return
  to the original draft once; delivered words stay in chat. A successful
  cancel answer alone is not a withdrawal, because the host also acknowledges
  a cancel that lost the race with delivery. Both the terminal adapter
  (`opencode_live.ts`) and Desktop's native path (`src/native_live.ts`) report
  `cancelled` only when the exact ID has left the inbox and history answers a
  genuine missing-message error. A history entry for the ID means delivered
  (`gone`); an unreadable inbox or history means `unknown`. Unknown results
  tell the user to check the chat. Cleanup failures are reported separately
  if Live already failed. On Desktop, `LiveDraftQueue` holds recoverable text
  until the original chat and connection are visible again.
  A matching `session.inbox.delivered` gives Live speech ownership, not the
  prompt acknowledgement. Newer matching delivery retires older Desktop
  speech; old reply events cannot attach to the new reply. TUI hosts without
  inbox support retain their earlier dispatch-based event handling.
- A Desktop run keeps the original server, session, shell tab, connection and
  model. On hosts with the bottom slot and a way to return to the original tab,
  a confirmed run can continue while another route is visible. Closing or
  replacing the tab, archiving/deleting/moving the chat, losing its connection,
  or changing the original model (including its variant) stops the run. A
  background send reads the original committed model again before dispatch;
  it never uses the visible composer's model or writes a model selection from
  the background. The shared adapter still checks the original location and
  endpoint. Location/provider/model updates invalidate an in-flight check.
  Later host model changes also stop Live and can cancel only Live's
   own pending messages. The prompt API has no atomic model precondition, so
  this is verification before send, not a guarantee against concurrent server
  changes between checks and delivery. Older hosts and in-flight startup
  retain stop-on-switch. A window close ends main's capture and kills the
  helper tree (`taskkill /PID <pid> /T /F` on Windows).
  Draft recovery also matches the original connection: reconnection can reuse
  both IDs, so words stay held rather than being pasted into a replacement.
- A chat on a remote OpenCode server (`ServerRef.local === false`) is classified
  cloud by the adapter (`remoteServer`), whatever its model's `baseURL` says.
- OFF trusts only main's answer: a stop refused for any reason other than "no
  longer active", or one that never reaches main, falls back to `abandon`; if
  that is not confirmed either, Live keeps waiting for main's terminal event
  until the drain deadline. Cancel then waits at most 3 s for main's abandon
  answer, always removes its listeners, and reports an unconfirmed close rather
   than claiming the helper ended. The drain deadline also bounds stopping
   playback. Each spoken phrase has a 90 s bound; on timeout that exact playback
  request is stopped. Main ends a request superseded in the same window with
  `ready`.
- Capture teardown ends the whole helper tree: Windows `taskkill /PID <pid> /T
  /F`; POSIX spawns the helper as a process-group leader (`detached`) and sends
  SIGTERM/SIGKILL to the group (`hostKillGroup`), never the graceful SIGUSR1.
- The helper's exit is not the recorder's exit. On Windows the helper (and,
  for `dictate`/`listen`, the re-exec launcher main actually holds) first joins a
  kill-on-close job object whose only handle it owns (`contain_this_process`),
  and only then starts any child. Every child is a job member from its creation,
  so a crash or a forced kill of the launcher or the helper ends the recorder,
  with no window in between. If Windows refuses containment, nothing that could
  record is started (`start_recorder` / `contain_capture` raise; the launcher
  prints `{"ok":false}` and exits 1). The helper reports its recorder
  (`{"event":"capture","pid":N}`); main releases the microphone only when that
  recorder (Windows) or the helper's whole group (POSIX, after a group SIGKILL)
  is confirmed gone, otherwise new captures are refused with the cleanup error
  until it is. Main never kills a pid it cannot prove is the recorder.
  Playback (`say`) contains its launcher the same way: main ends a `say` (a
  stop, a barge-in) with `taskkill /T`, whose tree snapshot can miss the stack
  child the launcher is creating at that moment; that child would synthesize
  and play a sentence after the stop. The job ends it regardless. If Windows
  refuses, audible `say` is not started (`PLAYBACK_NOT_BOUND`), since a stop
  could miss it; silent synthesis (`say --no-play`, the warm-worker check) runs
  as before. The launcher reads that option with main()'s own parser
  (`build_parser`, `plays_audio`), so abbreviations argparse accepts agree. `warm`, `transcribe` and `clone` are not contained, so the workers they
  start stay in whatever job the owner runs Voice in, as before.
  The warm ASR and TTS workers are not part of a capture: they are reused by
  the next turn and unload when idle. The job allows breakaway, and only their
  `--start` launcher asks for it (`run_worker_launcher`,
  `CREATE_BREAKAWAY_FROM_JOB`) and only when Voice contained the process itself
  (breakaway also leaves outer jobs, so an uncontained process never asks), so
  a normal OFF or a crash ends the recorder but
  never the loaded recognizer. If an enclosing job forbids breakaway, the worker
  starts inside the job as before (and is loaded again next time).
- Ordinary read-aloud never speaks a reply Live owns. Ownership is recorded per
  reply, keyed by server + chat + message (bounded to 512 replies), so a reply
  with the same ID elsewhere is read normally and refused starts cannot evict a
  record. A reply Live does not own that completes while Live is on, starting
  or still finishing (for example in another chat) waits in the read-aloud queue
  and is read once Live reports the speaker released (`onReleased`, fired once
  on every path: stop, failure, refused start). Read the last reply and voice previews
  are refused while Live is on.
- The spoken summary reads only settled text of an unfinished line: whole
  sentences (or whole words of a long run) before any `|`, so a growing word,
  URL or table header is never spoken and then retracted. A sentence mark at
  the very end of the stream waits for the next character ("example." may
  become "example.com", "[Read?]" a link).
- Code blocks follow CommonMark's block structure (`live_controller.ts`
  `continueContainers` / `openContainers`). Each line first continues the open
  block quotes (`>`) and list items (their content indentation), outermost
  first, then opens new ones (`> `, `- `, `1. `, `- > - `). A fence is a
  ```` ``` ```` or `~~~` marker at most three spaces into its containers' content;
  inside it only the fence's own containers are consumed, so a `>` or a list
  marker in the code is code. A fence ends at its closer, or with a container
  that is not continued (CommonMark gives fences no lazy continuation), and the
  line is then read afresh. Indented code is four columns into the containers'
  content where no paragraph is open. The paragraph belongs to the block that
  holds it: a container that ends takes it along, and a newly opened quote or
  item starts without one. The rules that decide this are followed: lazy
  continuation lines keep their containers (an ATX heading, an HTML block start,
  a fence, a break, a quote or an item is never a lazy line); a setext underline
  (`---`, even `- `), an ATX heading, a thematic break (also inside an item,
  `+ ***`) and an HTML block (until a blank line) leave no paragraph open; an
  item that starts empty (or an ordered one not numbered 1) cannot interrupt
  one; tabs in the container prefix count to four-column tab stops
  (`>\t````` is a fence). Only spaces and tabs count as blank or as
  indentation (`isBlank`; a line of U+00A0 is content and ends a list item),
  only spaces or tabs may follow a closer, and a backtick fence's info string
  may not contain a backtick.
- Each line's Markdown block state (containers, fence, HTML block, indented
  code, open paragraph) is decided first and from Markdown alone. The speech
  filters that come after it (diff, table, file list, prose) only choose what is
  spoken and never change that state, so a diff-looking or table line is still
  paragraph text to the parser (`@@ x @@` then `2. ~~~` is not a fence).
- HTML blocks follow CommonMark's seven start conditions with their own ends
  (a comment until `-->`, `<pre>`/`<script>`/`<style>`/`<textarea>` until the
  closing tag, `<?` until `?>`, `<!X` until `>`, CDATA until `]]>`, block tags
  and a lone tag until a blank line; a lone tag cannot interrupt a paragraph).
  Nothing inside one opens a fence or any other block, and its lines are
  skipped as markup with the code cue.
- The Desktop renders replies with `marked`, which reads some of these
  differently. A second, lenient reading runs beside the strict one: a fence
  marker after any indentation, quote and list markers (on a line that is not
  indented code) opens a fence, and a fence whose quote ends stays open until a
  closer. A line is spoken only when neither reading puts it in code, so this
  can only skip more. Inline code spans are part of a sentence and are read as
  words.
- Evidence (2026-12-04, scratch differential fuzz of random nested
  quote/list/fence/table/heading/HTML documents against the CommonMark reference
  parser `commonmark` 0.31.2; script in
  `docs/planning/operations/desktop-live-fuzz/fence_fuzz.mjs`): all 652
  official CommonMark 0.31.2 spec examples, final and streamed character by
  character, and 15,000 documents joining spec examples with generated lines
  leak no code-block line and never revise a prefix; 0 of 249,954 generated
  documents leak, and 0 of 15,000 streamed leak or revise (an unfinished line is
  judged with its tabs expanded to tab stops, like a complete one). Stated
  limit: `marked` 17.0.1 expands tabs as fixed four columns (also after list
  markers: `- \tx` is code to it, text to CommonMark). A lenient rule skips a
  line whose leading tabs make it indented code that way, but a tab after a list
  marker is not modelled: against `marked`, 38 of 49,979 adversarial documents
  leak one line without tab-after-marker prefixes, 707 of 49,993 with them.
- A paragraph that holds only link reference definitions (`[ref]: /url`, with
  a destination or title on the next lines; `definitionLength` follows the
  spec: a label of at most 999 source characters, escapes included, a bare
  destination whose parentheses are escaped or balanced, a title that may span
  lines but not a blank one) has no text: a setext underline
  under it is not a heading (`===` stays paragraph text, spec example 216), and
  its definition lines are not spoken. Paragraph lines are compared without
  their leading spaces and tabs, as CommonMark keeps them (`    [b]: /two`
  continues a definition list). While streaming, an unfinished line that may
  still be (part of) a definition (it starts with `[`, or the open paragraph's
  text after its definitions is empty or still starts with `[`, as after a bare
  `[ref]:`) is held, so a destination or title is never spoken and then
  withdrawn. Stated limit (cosmetic, not code): a complete `[ref]:` line whose
  destination only follows on the next line is spoken, final and streamed
  alike, because each complete line is decided once. A line is spoken from its
  content after
  all its quote and list markers, so nested list numbers are not read out.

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
- `voice_helper.py warm --start|--status|--stop|--restart|--set-idle` manages both. Starts are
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
  the server channel; the server half owns the helper child, so closing the
  dialog or window stops the microphone. No reference audio or transcript is
  uploaded.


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
| Live speech model | Silero VAD shipped with faster-whisper (`faster_whisper/assets/silero_vad_v6.onnx`); level gate if absent | `TUI_VOICE_VAD_MODEL` |
| Capture backend | pulse when a server is reachable, else ALSA | `TUI_VOICE_CAPTURE` (`pulse`/`alsa`) |
| Windows interop tools | Discovered from the live install | `TUI_VOICE_CMD`, `TUI_VOICE_POWERSHELL` |
| Microphone | automatic real-input selection | `TUI_VOICE_MIC` |
| Error log directory | `~/.local/state/tui-voice` | `TUI_VOICE_LOG_DIR` |

The paths are local. Speech never uses a cloud service, ADB, or Control Center
API. Optional Live Conversation sends only finalized text turns to the model
selected in OpenCode; `opencode_live.ts` classifies that model's endpoint as
local (loopback, or RFC1918/ULA behind `TUI_VOICE_LIVE_ALLOW_PRIVATE=1`) or cloud,
and the TUI and the Desktop Live tab show a cloud notice naming the model when
turns and replies leave the machine. Audio and speech processing stay local
either way.

## Error log

Both the plugin and the helper append JSON lines to
`~/.local/state/tui-voice/voice.log` (`$XDG_STATE_HOME` respected). The file rolls
to `voice.log.1` at 1 MB. Logged fields include the time, PID, level, message,
recording path, chunk counts, and a bounded traceback for helper failures.
`TUI_VOICE_LOG_DIR` overrides the directory.

### Log bounds and retention

Every rotated log uses the shape proven in
`plugins/opencode-goal-enhancements/src/rotation.ts`: rename the active file to `.1`, shift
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
