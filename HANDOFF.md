# tui-voice handoff

## 2026-12-22 — both Desktop buttons were dead; the local helper records now (card `mxycf2pp-92-gw94qs`)

- **Report.** "the voice plugin is not working at all, neither live voice or
  dicatation the buttons don't even work."
- **Cause.** Desktop 2.6 draws the Voice page on `about:blank`, which has no
  `navigator.mediaDevices`. The page was the recorder, so no press could work,
  and several refusals returned without a message. Earlier checks used a
  stand-in microphone inside the page and never a real press.
- **Fix.** `voice_helper.py` records, as before Desktop 2.6. See
  [Who records](docs/DESKTOP-VOICE-CHANNEL.md#who-records-since-2026-12-22).
  A line above the message box shows that dictation is recording.
- **Installed** on the owner's PC: release `voice-release-6lb_l1_t`, receipt
  `d74fe189…9892`. Voice `status` answers `capture: "helper"`.
- **Evidence.** Repository root
  `docs/planning/evidence/vf-voice-helper-capture-20261222/`.
- **Limit.** The owner's real microphone was not opened.

## 2026-12-21 — card 12.5 DoD 1 review findings: dead legacy sources, read-aloud GUI test, panel smoke

- **Finding 5 — dead legacy sources removed.** `src/gui_main.ts`,
  `src/read_aloud_sync.ts`, `src/main.ts`, `src/ipc.ts`,
  `src/keybind_sync.ts`, `src/live_desktop.ts`, `src/speech_progress.ts`,
  `src/stall_guard.ts`, `src/desktop_draft.ts` and `src/pending_buffer.ts`
  were reachable only from the removed Desktop 2.5 window/main process or
  their own tests. They were deleted with `tests/desktop_speech.test.mjs`,
  `tests/live_desktop.test.ts`, `tests/stall_guard.test.ts` and
  `tests/pending_buffer.test.ts`; the pending-buffer cases were removed from
  `tests/live_dictation.test.ts` and the `gui_main` source checks from
  `tests/read_aloud_prefs.test.ts`. `tui.tsx`, `src/index.ts`,
  `src/native_request.ts`, `rust/` and `gui/` retain every module they use.
- **Finding 4 — read-aloud 2.6 GUI behaviour covered.** Added
  `tests/desktop_overlay.test.mjs` "read-aloud stays silent Off and speaks
  completed replies in the chosen voice". Through the vendored Psychoscript
  host stub it starts read-aloud Off, checks a completed reply is silent,
  turns it on with the Settings switch, chooses Velvet through the voice
  picker, verifies the next reply's `speak` uses Velvet and the stubbed
  `Audio.PlayBytesAsync`, then toggles Off with the `sound` command and
  checks the next reply is silent. No real audio device is opened.
  `docs/TESTING.md` now maps which tests cover dictation and read-aloud.
- **Finding 11 — panel smoke wired into the check.** `tools/panel_smoke.cjs`
  now builds a source-only fixture release when given no directory (and still
  accepts a private release directory for the native rehearsal), and
  `tools/check.mjs` runs it as the Panel leg. `tools/panel_document.mjs` is
  kept for the native `voice-host` check.
- **Docs.** `docs/ARCHITECTURE.md` removes the deleted legacy files and
  points Desktop 2.6 Live and read-aloud wiring at `gui/init.js` and the
  server half; `docs/TESTING.md` updates the check description, removes the
  deleted suites and adds the coverage mapping.
- **Evidence.** `npm run check` through
  `python -B tools/artifact_env.py --rust --reserve-bytes 5000000000 -- cmd /d /s /c "npm run check"`
  exited 0; output (Node, Python, Panel and Rust exit codes and counts) is in
  repository-root
  `docs/planning/evidence/vf-12-5-remaining-2-6-20261218/dod1-tui-voice-gui-r2.log`.

## 2026-12-20 — Voice activated in OpenCode Desktop 2.6.5 (card `mxvqfw3d-k-d9p6d1`)

The running Desktop 2.6.5 now loads the plugin's Psychoscript GUI and server
half. On 2026-12-21 (card 12.5, DoD 1) the legacy Desktop 2.5 build was
removed: `dist/gui-experimental.cjs`, `vite.config.ts`,
`tools/gui-build-stamp.mjs`, `src/gui.tsx`, `src/gui_renderer.tsx`,
`src/voice_library.tsx`, and the legacy-only `vite`, `vite-plugin-solid`
and `electron` devDependencies. Tests that loaded the bundle were removed
or converted to the 2.6 host stub/source probe; the old build notes below
are historical. `npm run check` (through `tools/artifact_env.py --rust`)
passed: Node 721 tests / 720 pass / 1 skipped, Python 454 run / 12 skipped,
Rust workspace and both WASM suites exit 0; evidence at repository-root
`docs/planning/evidence/vf-12-5-remaining-2-6-20261218/dod1-tui-voice-gui.log`.

- `package.json` exports `"."` → `src/index.ts` (server plugin id `tui-voice`,
  RPC `tui-voice.desktop` with `request` and `status`) and
  `"./gui-experimental"` → `gui/plugin.toml` (contract 1.21, entry `init.js`).
- `gui/init.js` calls `Server.RpcAsync("tui-voice.desktop", "request", ...)`
  and unwraps `{status, body}`, fetching the per-process token from the
  server's loopback broker with `Http.FetchAsync` and falling back to the
  native `/api/voice-desktop` route when plugin RPC is absent;
  `gui/composer-controls.cjs` was renamed to `.js` for the Psychoscript
  loader. Channel requests without the token return 403 `desktop-auth`.
- `src/desktop_runtime.ts` shares one channel/preview/worker runtime across
  locations; `src/voice_release.ts` verifies `receipt.sha256` and file hashes;
  `src/native_live_ctx.ts` binds Live through plugin `ctx.session/provider/
  model/event`, confirms stock-context idle from session `time.busy`/`idle`,
  and keeps read failures (other than a genuine 404) as `"unknown"`;
  `tools/install_desktop_release.py` verifies safe names/links, installs
  idempotently to `%LOCALAPPDATA%\tui-voice\release` and copies generated
  `gui/release.js` into `gui/`.
- Clean release built from committed commit `585aa3f8`:
  `voice-release-wjggiird` (`working_tree_modified: false`, receipt
  `59ce4144a48c129debde4a484cd2c101e9a0401529e3cff08ef35add5f98e730`);
  installed `gui/init.js` and `gui/release.js` match the source. The old
  release pin was verified before its directory was removed.

Verified live on 2026-12-20 (details in
[docs/CURRENT-WORK.md](docs/CURRENT-WORK.md) and
[docs/planning/evidence/rust-pwa/desktop-265-activation.log](docs/planning/evidence/rust-pwa/desktop-265-activation.log)):
`/api/plugin` listed `tui-voice` active with `server/tui/gui`; RPC `status`
returned `ready`, `releaseReady`, `pythonReady`, `helperReady`, `live` and
`desktopPort`; a request without the loopback token returned 403
`desktop-auth`, the broker refused `Origin`/`Sec-Fetch-Site`, and the
loopback-token request returned `{live:true}` and `{clones:[]}`; after
Desktop **View → Reload**, **Settings → Voice** rendered the local voice,
read-aloud, clones empty state, idle-unload, **Unload now**, Live rows and
four command shortcuts. Vision review and cropped dark-screen captures are
in [docs/planning/evidence/rust-pwa/desktop-265-vision.md](docs/planning/evidence/rust-pwa/desktop-265-vision.md).

Since 2026-12-21 the owner's PC runs a patched Desktop 2.6.6 with the message-box buttons; see
[Buttons in the message box](docs/NATIVE-INSTALL.md#buttons-in-the-message-box-windows).

Stated limits: stock Desktop does not include
`native/desktop-composer.patch`, so the inline composer microphone/waveform
buttons, reserved Live space and composer-anchored orb placement are absent
(use shortcuts `Ctrl+Alt+V/L/M/S`, message menu and Settings); the plugin
server ctx lacks `session.active`, `session.inbox` and `session.message`, so
Live confirms idle from session timestamps, event delivery drives
completion, and pending cancellation/history confirmation return `"unknown"`
and can warn "Check the original chat". Light-theme, error/loading,
narrow-width, live message-menu and active-Live overlay vision remain stated
limits; physical microphone, speaker and end-to-end Live were not exercised.
No push was performed.

## 2026-12-14 - "Read aloud failed: Voice is busy" fixed at the cause (card `mxo652fo-3i-tsonr8`)

The owner saw a Desktop toast "Read aloud failed — Local speech failed: Voice is
busy; wait for the current turn to finish" while a long reply was being read.
Cause: `say()` in `voice_helper.py` prepares the next two phrases in parallel
threads. When the warm speech worker is not running, both threads fall back to
one cold `WebVoice` engine, whose `speak()` refuses a second simultaneous caller
instead of waiting (`stack/web_voice.py`). `engine_lock` guarded only creating
the engine, not using it. Fix: the cold-path `speak()` now runs under that lock,
so the next phrase waits its turn. Regression test
`test_cold_fallback_prefetch_never_reports_voice_busy` reproduced the exact
message before the fix and passes after. Python suite 423 tests OK (12 skipped);
Node suite 691 tests, 688 pass, 0 fail, 3 skipped
(`docs/planning/evidence/read-aloud-busy-20261214.log`). Desktop spawns the
helper per reading, so the fix applies on the next read-aloud; it was not
re-observed in the owner's window.

## 2026-12-09 — Mute button and first turn fixed, verified in a real window; installed R20, owner confirmation pending

Two causes were found in a private Desktop with real clicks and screenshots:
- **No mute button.** The `live-mic` pill's visibility was decided once,
  while Live was still starting, and never re-checked. It now reads a
  `liveRunning` signal.
- **First turn lost.** The voice helper loaded the speech model (about 9 s
  cold) before it opened the recorder, while the window already said
  "hearing you". The recorder now opens first, the level gate covers the
  load, and the model takes over between turns.

Read-aloud chunks no longer split a sentence that fits, and "Dr." is no
longer treated as a sentence end. Results on the exact build: Mic on →
Mic muted (recorder stops) → Mic on (recorder restarts), and both spoken
turns delivered. Reviewer ACCEPT after four rounds. Installed
`desktop-voice-fix-r20-20261209` (`44B2E39D…6930`); the owner's Desktop
loaded it. The button has not been clicked in the owner's own app,
because that needs the real microphone. Evidence:
[ws-voice-live-mute-realapp-20261209](docs/planning/operations/ws-voice-live-mute-realapp-20261209.md).
Open: the owner's preflight timeout ("could not verify the chat in time")
was not reproduced; the preflight trace now ships, so `renderer.log` will
show its step timings if it recurs.

## 2026-12-09 — REOPENED: mute button not visible; Live first turn not sent

Owner reports no mute button in the real app and "Live could not verify the
chat in time. This message was not sent." The R10 closure below was based on
synthetic tests only and was premature. Plan with real-app acceptance:
[ws-voice-live-mute-realapp-20261209](docs/planning/operations/ws-voice-live-mute-realapp-20261209.md),
cards `mxdqaeny-e-0tm5ug` and `mxfsehln-4g-3hkad8`.

## 2026-12-07 — Live mic-mute button and full sentence endings (installed R10, not verified in a real window)

While Live is on in Desktop, a **Mic on / Mic muted** pill sits right after
the Live pill in the original chat. Muting closes the microphone; Live stays
on and keeps reading replies; unfinished words return to the draft; unmuting
listens again. Every spoken clip ends with a short silence (0.35 s after a
sentence end), so the last word is no longer clipped and periods pause.
Installed `desktop-voice-natural-r10-20261207`, loaded without a restart.
Not yet observed: a click in the shared app and the result by ear. See
[the evidence record](docs/planning/operations/ws-voice-live-mic-mute-20261207.md).

## 2026-12-07 — Natural read-aloud (installed R8)

Owner: read-aloud was slow to start and flat. Owner chose to keep the local
Kokoro voice and, while Live is on, to ask the agent for short spoken
replies. Headings, list items and paragraphs now end as sentences; ordinary
read-aloud starts with its first sentence (silent synthesis of a sample:
5.2 s → 0.27 s before the first words). After the owner rejected a file on
every spoken message, the reply style became one session instruction entry
(`tui-voice-live-reply-style`) added when Live starts and removed when it
stops. `desktop-voice-natural-r8-20261207` is installed and loaded by the
running Desktop without a restart. If the app, service or Desktop window
closes while Live is on, the note can stay in that chat until Live is next
turned on and off there. Listening quality and the
agent's actual reply style are not yet observed.
See [the evidence record](docs/planning/operations/ws-voice-natural-readaloud-20261207.md).

## 2026-12-06 — Desktop Live read-back

Installed `desktop-live-readback-r3-20261206`. Desktop starts reading the
first available sentence and can prepare the next one while the current
one is playing. Speaking over a reply drops pending audio without
stopping the chat. Ordinary read-aloud and terminal Live use their
existing playback paths. The served bundle and Desktop main's new
startup marker matched the exact tested build; Desktop and the service
were not restarted. The installed `npm run check` exited 0 and independent
review accepted the receipts. Tests used stand-ins, so no audible pause
length is claimed. See the [read-back evidence](docs/planning/operations/ws-desktop-voice-readback-gap-20261206.md).

## 2026-12-06 — Desktop Live steering follow-up

Installed `desktop-live-auto-steer-r1-20261206` sends finished Desktop Live
turns as native **Steer** at the next safe model step, not as queued
follow-ups. Preview is read-only, and the terminal still waits. Desktop's
own Stop may resume a pending steer despite Voice not asking for a wake;
the owner chose to keep that native behavior. Desktop loaded the new Voice
build without reopening or restarting the service. Check the verification
plan for the installed evidence and acceptance status:
[Desktop Live auto-steer](docs/planning/operations/desktop-live-auto-steer.md).

## 2026-12-06 — Desktop chat continuity and terminal captions

- Desktop Live stays in the chat where it was started, even when another
  chat is open in the same window. The bottom strip offers **Return to chat**
  and **Turn Live off** without showing the original chat's words elsewhere.
  Closing the original tab, losing its connection or losing its model stops
  Live. It does not change the chat's model or interrupt a running reply.
- The terminal shows held words above the message box when the host supports
  the caption slot. The words never enter the editable box during Live, and
  the footer is still one row. Manual dictation is unchanged and never sends.
- Installed `23BEF4FB…4738` and reopened Desktop. The fresh main startup entry,
  served file and installed file matched the isolated build, with the same
  background service running before and after. No shared chat or audio was
  exercised. See [F1–F4 evidence](docs/planning/operations/desktop-live-voice.md#active-parent-goal-follow-up--2026-12-06).

## 2026-12-06 — Live speech and chat-switch follow-ups

- Speech update `77B7B620…DD4C`, tested in a separate Desktop 2.4.3:
  first playback 2.730 → 1.719 s, median between-clip gap 2.928 → 0.082 s.
  Two batch boundaries still paused near two seconds. This was local synthesis
  timed by a silent player, not a listening test. The candidate uses the
  [matching speech protocol](docs/ARCHITECTURE.md) before starting Live.
  The same bundle was installed and Desktop reopened; the background service
  stayed running during that install. After a later restart, the live
  service returned the exact tested bundle. Playback through the loaded
  Desktop main was verified in the private window, not the shared one.
- The same fixture showed a spoken follow-up in the bottom strip during a
  reply. The message box stayed empty, and Live sent the follow-up after the
  reply. Full timing, relay and teardown evidence is in
  [the working plan](docs/planning/operations/desktop-live-voice.md).
- The installer-managed speech stack now has the corrected recognition
  adapter. Both disconnected-client tests passed with the installed file and
  a private fake recognizer. No shared worker had to be restarted.
- The [feasibility report](docs/planning/operations/ws-desktop-live-chat-switch-20261206.md)
  predates the continuity change above. The owner dropped the separate
  manual-dictation switch follow-up; dictation was not changed.

## 2026-12-04 — Desktop Live conversation

- **Owner decisions (2026-12-04, question tool):** Live runs in the Desktop app;
  turns go to the chat that is open (its agent and composer model); replies are
  read as a spoken summary (code, tables, file lists skipped with a cue);
  hands-free with barge-in; live acceptance in an isolated Desktop window, never
  the shared app. Plan and evidence:
  `docs/planning/operations/desktop-live-voice.md`,
  `docs/planning/operations/ws-desktop-live-d1-20261204.md`.
- **Supersedes** the 2026-11-22 A11 verdict ("rejected for Live on Desktop").
- **What changed:** `src/live_desktop.ts` (Desktop binding + window controller),
  `src/main.ts` / `src/ipc.ts` (`conversation` capture on the single microphone
  reservation, `live` turn event), `src/gui_renderer.tsx` (pill rows, `live`
  command, read-aloud gate, per-chat unsent words), `src/voice_library.tsx`
  (real Live tab), `src/keybinds.ts` (`live` is now a rebindable action on both
  surfaces, default Ctrl+Alt+L), `live_controller.ts` (spoken-summary cues, also
  used by TUI Live).
- **Review round 1 (2026-12-04)** requested changes; fixed: remote server =
  cloud, server-qualified chat keys, full model pin (variant/unavailable/prep),
  confirmed-only OFF with abandon fallback, bounded interrupt and speech,
  same-window supersede ends the old request, Read Last/preview refused during
  Live, line-based spoken summary (any fence length, indented code, unfenced
  diffs, pipe-less tables, bare file names, digit-start hold), real
  process-tree test, behavioural bundle tests.
- **Review round 2 (2026-12-04)** approved D2; fixed for D3–D6: confirmed-only
  OFF (bounded abandon, listeners always removed, unconfirmed close reported),
  speech timeout stops its playback, owned replies kept across 8 runs, quoted
  fences, pipe-less table headers and partial words/URLs never spoken, POSIX
  process-group teardown (verified for real in WSL Ubuntu).
- **Review round 3 (2026-12-04)** approved D6; fixed for D3–D5: helper exit ≠
  recorder exit (Windows job objects for the recorder and the re-exec'd stack
  helper; main waits for the recorder/group before releasing the microphone),
  fences inside list items, end-of-stream full stops wait, reply ownership keyed
  by server+chat+message. Real-helper crash probe: killing only the launcher
  ends the real ffmpeg recorder tree.
- **Local evidence (2026-12-04, after round 2, superseded by round 3 below in the plan):** Node 460 tests / 459 pass /
  0 fail / 1 skipped against the candidate build; Python 323 run / 10 skipped
  OK; source probe 27/27 plus the real-process test on Windows and on Linux
  (WSL, source and bundle mode); strict TypeScript 5.9.3 over 56 `.ts` files
  and the Desktop JSX graph exit 0. Candidate bundle 157,992 bytes, SHA-256
  `9e169cc217a6d66d1c98967e42865c63d6dd69007039ee89b58725a1e45ff5c0`.
- **Next:** D7 isolated-Desktop acceptance, then install the same bytes into
  `dist/`. See the plan for status.
- **Install (2026-12-04, later), recorded separately from D7:**
  `dist/gui-experimental.cjs` is now **163,812 bytes**, SHA-256
  `1a389962071ca817eb326d3386d158176d2eb48962e3440927ca52117a8f4d5f`. It was
  rebuilt from source byte-identical to the candidate used in D7; `node --check`
  exit 0. This shows the bytes on disk only: the shared Desktop was not
  reloaded and loads it on its next start. The previous 117,986-byte bundle is
  kept for rollback at
  `artifacts/temp/desktop-live/rollback-gui-experimental-63388e2e.cjs`
  (scratch, swept after 3 days).
- **D7 status: open, awaiting re-review.** The first D7 review asked for
  changes: the retained barge-in evidence showed the late-sentence failure, and
  the close left a worker that could not be stopped in an orderly way. The
  isolated rerun (plan "D7 rerun", run-d7c) shows these on the final helper and
  installed bundle:
  - barge-in stops speech, and no later sentence plays;
  - Off while the model streams interrupts the reply;
  - an orderly close leaves 0 processes.
  It is not accepted until the Reviewer approves. Also fixed under this plan:
  Windows `say` is contained in a kill-on-close job, so a stopped sentence
  cannot play late (memory `say-launcher-race`), and config files with a UTF-8
  BOM are read correctly (memory `config-bom-fallback`).
- **2026-12-05, post-close defect:** a bundle installed into a running Desktop reloads the window but not main, and an old main ran plain dictation under a "Live · listening" pill. The fix is a Live handshake: a read-only `status` capability check before anything starts, plus the `conversation` echo with held events. A mismatch refuses with "different versionsâ€¦ quit and reopen OpenCode", and nothing is captured. Live in the shared Desktop needs a full quit and reopen after any install. See the plan's "Post-close defect" section and memory `desktop-main-stale-after-install`.
- **2026-12-05, installed:** `dist/gui-experimental.cjs` is now SHA-256 `448dfbba3c6adc16cfd2d8136e85a5011b489793e7fe5adff49917427c20ba92` (166,387 bytes, Reviewer-approved, with the Live handshake). The previous bundle is kept for rollback at `artifacts/temp/desktop-live/rollback-gui-experimental-1a389962.cjs`. It takes effect only after OpenCode is fully quit and reopened; Live in the owner's own app is not yet confirmed.
- **Stated limits:** speech quality by ear and a real microphone are not
  claimed. D7 was not silent throughout: an earlier run opened the real
  microphone for about 10 s because of the BOM defect (nothing kept; fixed).
  Warm workers are Voice's shared model cache. They outlive a window until
  `warm --stop` or their 30-minute idle limit; whether Desktop quit should stop
  them is an owner choice.
- **Open owner question:** should an unreadable config file refuse capture
  instead of falling back to the default microphone? The Reviewer recommends
  refusing; unchanged until the owner decides.

## 2026-11-28 — status snapshot: what the local checks prove

- **Verified locally on 2026-11-28.** Voice Node suite over 26 files:
  **396 tests, 395 passed, 0 failed, 1 skipped**, exit 0. The skip is
  `dictation lifecycle: source renderer deadlines and stale RPCs are scoped
  to the exact turn`; it passes alone with `VOICE_DESKTOP_SOURCE_PROBE=1`
  (**1 of 1**, exit 0). Voice Python
  `-m unittest discover -s tests -p "test_*.py"`: **321 run, 10 skipped**,
  exit 0. The two added Node and two added Python tests cover the log caps
  below. Scheduled offline `npx --offline bun test`: **67 passed, 0 failed,
  305 assertions, 4 files**, exit 0; `bun run typecheck` exit 0. Strict
  TypeScript 5.9.3 over **50** `.ts` files, and the Desktop Solid JSX graph:
  both exit 0, no diagnostics.
- **Installed bundle.** `dist/gui-experimental.cjs` is **117,986 bytes**,
  SHA-256
  `63388e2e7e9e2a282a4523a2aa5d8861bcbcb368d6de1eeb4264852394cc2e2d`,
  and is **modified relative to HEAD** (HEAD blob 42,886 bytes). It does not
  match a commit.
- **Working tree is not clean.** `git status --short` gives **591** lines at
  the repository root and **87** scoped to this component at measurement
  time; the root count drifts while other lanes work (a later re-read the
  same day showed 609, scoped still 87).
- **Not verified, and not implied anywhere above:** the packaged Desktop;
  native dictation into the app; read-aloud audio; keybind behaviour inside
  the app; any assisted-Desktop run; the microphone. The owner's 2026-11-27
  direction (now the veyra-core root skill `skills/non-disruptive-testing/SKILL.md`) forbids taking over the
  shared Desktop or starting test chats, so these stay unverified until
  separately authorised. A local pass is never Desktop proof.
- **Log bounds (2026-11-28).** `voice.log` (all three writers), `setup.log` and
  `tts-startup.log` now rotate whole files at 1 MB, 2 MB and 1 MB respectively,
  each with one backup; `voice_helper.py` and `stack/asr_worker.py` keep their
  existing bounds. The table, retention and the shared rotation shape are in
  `docs/ARCHITECTURE.md` ("Log bounds and retention"). No blocker here.
- Next: no work is scheduled. The goal is paused by the owner and stays
  paused; the live items wait for that authorisation.
- **2026-11-29 — route back:** nothing here can be unblocked by an agent; the goal stays paused until the owner
  unpauses it, and the first work after that is the packaged-Desktop check, then the native-audio checks (dictation
  into the app, read-aloud audio, microphone, keybinds) listed as not verified above. The dated `Next:` lines in the
  2026-11-27 and 2026-11-26 sections below are historical, not current.

## 2026-11-27 — W5 Desktop read-last fallback

- Desktop now defaults **Read the last reply aloud** to Ctrl+Alt+Shift+U
  (Cmd+Option+Shift+U on macOS), leaving Swarm's default alone. Stored
  overrides, including the old chord or None, are not migrated; OpenCode
  native shortcuts still win.
- Next (historical 2026-11-27; superseded by the 2026-11-29 route back above):
  independently build and check the new candidate, then verify the
  actual Desktop shortcut only with owner approval. No installation or
  live check was done here.

## 2026-11-26 — W2 structural filter

- The TUI writer preserves classified Live recovery and coalesces pending
  `/voice-text` retries. Both Desktop draft paths can retract an owned
  preview after a marker-only final. Chat revisions now require the original
  SDK screen, visit and composer; both writers decline ambiguous text matches.
  Hidden chat finals retain that writer until the original owner returns.
  Nested manual markers no longer survive merely because outer prose does.
  Desktop stop and cancel now target a unique window-owned turn; guarded
  source tests use fake capture and deadlines, not a loaded renderer.
  The startup-to-stop handoff retains the stop deadline, and teardown
  fails closed if the old child cannot be confirmed closed.
  Keep prior candidates out of promotion. Next (historical 2026-11-26;
  superseded by the 2026-11-29 route back above): independently build and hash
  a fresh stamped Desktop bundle, typecheck, run the full Node suite, and obtain
  owner-authorized loaded-host Focusrite and TUI Live recovery evidence.

## 2026-11-22 — W11b owner amendment: Live conversation may use a cloud model

- **Owner decision (2026-11-22):** the Live conversation model may be the model
  selected in OpenCode, including a cloud/remote model. Whisper ASR and Kokoro
  TTS stay local and no audio is uploaded. The Live tab and the start notice name
  the selected provider/model when it is remote, so the user knows finalized
  turns and replies leave the machine. Manual dictation still never sends, Live
  still starts Off, and the single read-aloud writer gate is untouched.
- **Supersedes** W11's local-endpoint-only gate and the "no new cloud dependency"
  reading of W9 A12: `opencode_live.ts` now classifies the effective endpoint as
  `local` or `cloud` instead of refusing a remote or missing `baseURL`. An
  invalid URL still fails; model availability, variant, revalidation and the
  session/model-change checks are unchanged.
- **Harness descoped:** the deferred `tests/tui_sim/drive.py` smoke is no longer
  required; W12's real TUI run is the interactive verification.
- **Evidence:** Node 179 run / 179 pass / 0 fail / 0 skipped (shared tree with
  W5a's concurrent keybind lane; W11b did not edit it). Windows Python 313 run /
  303 passed / 10 skipped. `tsc` and `esbuild` gates exit 0.
- **Amendment:**
  `docs/planning/operations/ws-w11b-cloud-llm-amendment-20261122.md`.

## 2026-11-22 — Live Conversation (PR #7) consolidated, not yet integrated

- **PR:** https://github.com/jtmb/tui-voice/pull/7, branch
  `feat/live-conversation`. Head verified at W9 fetch
  **`8a7ea3ff9c976b52d1c81f3a26478a834bfce1d2`** (not advanced); exact base on
  `main` **`23522feb1b3561681b1a7cd37b239def65f72ec9`**; merge base equals the
  base. No local source was changed by this entry, and the working tree is
  **not** reset to the cloud base.
- **Scope:** the PR is a **TUI-only** change (`tui.tsx` plus the Python helper);
  the Desktop bundle `dist/gui-experimental.cjs` is unchanged and contains no
  Live code. W12 acceptance therefore runs in the TUI. Desktop Live would be a
  new feature, not an adaptation.
- **Review verdicts (W9, 12 areas): 8 accepted / 3 needs-adaptation /
  1 rejected.** Accepted: turn detection, V2 adapter, controller, mode
  lifecycle, Node Live tests, Python Live tests, worker/Windows transport,
  selected-local-model/no-cloud-dependency. Needs adaptation: contract docs
  (now amended in `rules.md` by W10), TUI wiring (SIGUSR1-only stop, PowerShell
  TTS outliving the helper, mute coupled to `readAloud`, whole-session
  read-aloud suppression, unresolved `dictation.finished`, W4 dialog overlap),
  and the Python helper/worker (cannot import on Windows: `fcntl`, `SIGUSR1`;
  AF_UNIX-only worker path). Rejected for Desktop: A11.
- **Cloud evidence is cloud, not measured here:** 48 TypeScript tests,
  205 Python run / 201 passed / 4 blocked (AF_UNIX), 13 new Live tests, v2.3.2
  TUI smoke with fake helpers. **Local W9 measurements:** Node 48/48, Live
  Python 13/13 after the local Windows shims, worker+transport 7/7 over
  loopback+token.
- **Next local steps:** W11 integrates the adapted PR into this checkout on top
  of the newer local work (conversation logic in the local helper, token
  transport, stop channel, TTS tree stop, `liveMuted`, narrowed read-aloud
  suppression, `finished` on cancel, Live tab, ported tests), keeping Windows
  Node 78/78 and Windows Python 285 passed / 10 skipped or better. W12 then
  runs the TUI acceptance sequence (real Focusrite, selected model, barge-in,
  OFF during pending work, mode/chat switch, final-word recovery).
  **Superseded 2026-11-22 by W11b:** the model may be cloud, so a loopback local
  provider is no longer required; the Live UI must show the remote notice.
- **Contract:** `rules.md` now distinguishes manual dictation (never sends),
  ordinary read-aloud (separate control), and Live Conversation (may submit
  finalized spoken turns only while explicitly On; turning it off, changing
  mode or switching chats stops stale activity and keeps unsubmitted words).

## 2026-11-21 — native Windows support (M1–M8)

Plan:
[docs/planning/operations/2026-11-21-windows-support-plan.md](docs/planning/operations/2026-11-21-windows-support-plan.md).

- Native Windows x64 now provisions and runs the local stack: three
  `Scripts\python.exe` virtualenvs, SHA-256-verified models, hash-refreshed
  adapters, the pinned ffmpeg 9.0.2 download (no admin), dshow capture,
  PowerShell `Media.SoundPlayer` playback, loopback+token worker IPC and a
  graceful dictation stop channel. WSL2/Linux paths and goldens are unchanged.
- Evidence: Windows unit suite **254 OK (9 skipped)**, WSL2/Kali **254 OK
  (3 skipped)**, Node `live_draft`/`read_last` **15/15**. Real runs: stack
  install + selftest + two idempotent reruns; `transcribe` through the win32
  re-exec; `dictate` stopped through the control endpoint with the full
  transcript returned and no orphan ffmpeg; warm TTS worker over TCP;
  `say --no-play`, resume and no-WAV cleanup; MIGraphX refusal.
- OS families exercised: **native Windows 11 x64** and **WSL2 (Kali)**.
  **Native Linux hardware was not re-run in this session**; the POSIX branches
  and their golden tests are unchanged and the Kali suite runs them.
  OpenCode Desktop still has no dictation/read-aloud surface (host limitation,
  not a plugin change).
- Owner-observable checks still worth doing: real speech quality, the footer
  and settings visuals, Desktop console-flash observation, and mute/resume by
  ear. Tests never play audible output: synthesis uses `--no-play`, and any
  playback-path check uses a silent `TUI_VOICE_PLAYER` stub.
- The `rules.md` wording amendment for native Windows (plan open question 1)
  remains an owner decision; `rules.md` is unchanged.

## 2026-11-20 — plan saved: last-word cutoff and read-aloud seek

- Owner reported two things: speech cuts off the last word (confirmed **both**
  read-aloud and dictation), and there are no rewind/fast-forward controls for
  read-aloud.
- No plugin code changed in this step. The agreed plan is saved at
  [docs/planning/operations/2026-11-20-last-word-and-seek.md](docs/planning/operations/2026-11-20-last-word-and-seek.md):
  ~250 ms trailing silence per read-aloud clip; a ~400 ms post-stop capture window
  and trailing silence before dictation transcription; one-sentence seek with
  F7/F8, mouse wheel over the speaker icon and `/read-back` / `/read-forward`,
  with the footer unchanged. Owner chose one-sentence steps and the keyboard+wheel
  controls.
- Also planned: the `rules.md` "ask questions only with the question tool" rule,
  and stopping the v0.3.1 re-exec test from writing into the real `voice.log`.
- Current `main` at this entry: `6102e35`. Nothing was released for v0.3.1+
  changes beyond the published v0.3.1.

## 2026-11-18 — voice-model loading notice and idle-unload setting

Owner request: tell the user when the voice model is loading after the mic is
pressed (so they are not "talking into the wind"), and add a setting to unload the
model after a period of inactivity.

- **Loading notice (`voice_helper.py`, `tui.tsx`):** `dictate` starts a
  `ModelLoader` thread next to opening the microphone. If the warm ASR worker is
  not answering it emits `model loading`, starts it, then `model ready` (or
  `failed`, with the reason, after which dictation continues on the slower cold
  path and does not retry for 60 s). Recording never waits: audio is buffered
  and decoded when the model is in. The TUI folds this into one toast ("Microphone
  on. Loading the voice model: keep talking, your words will appear when it is
  ready.") because a second toast would replace the first, then "Voice model
  ready." The loader also covers a worker that idled out mid-dictation.
- **Setting (`tui.tsx`, workers):** "Unload voice models when idle" in the dialog
  (new MEMORY section): Never, 1, 5, 10, 30 min, 1 hour; default 30 min (the old
  fixed value). A running worker takes the new limit through a new `set_idle`
  operation (`tts_worker.py`, `stack/asr_worker.py`); `voice_helper.py warm
  --set-idle SECONDS` sends it and, for an older worker without the operation
  (the owner's external ASR worker), stops it so it returns with the new limit on
  next use. Spawned helpers get `TUI_VOICE_WARM_IDLE` from the setting; without a
  choice the environment variable/default still applies.
- **Bug found on the way:** both workers only checked idleness when `accept()`
  timed out, so any client polling status more than once a second kept a model
  loaded far past its limit (a 3 s limit took ~10 s). The check now runs every
  pass (3.3 s measured, process exits).
- **Side effect fixed:** dictation used to start both workers; it now starts only
  the recognizer (the helper does that), and read-aloud starts only the voice, so
  dictating no longer loads the 470 MB read-aloud model.
- **Evidence:** 192 Python tests pass (15 new in `tests/test_model_loading.py`,
  including the real ASR worker loop). Real models on temporary sockets: recognizer
  loads in 1.9 s with `loading`→`ready`; `set_idle` on the old worker reports
  "restarts on next use" and a following dictation reloads with the notice; the
  new TTS worker updates in place and unloads at 3.3 s. Real TUI via
  `tests/tui_sim/drive.py`: `load` shows the loading toast, then "Voice model
  ready.", then the words; `idle` changes the row 30 min → 1 hour → 30 min and
  each choice reaches `warm --set-idle` (3600, 1800) with the confirmation toast.
- **Not done / limits:** no notice when read-aloud reloads its voice after an
  unload (the first reply starts a moment late); not tried with a real microphone;
  the sim shares the owner's saved settings, and an exploratory run left the row at
  10 min before it was put back to 30 min.
- Not released: on `main` after v0.3.1.

## 2026-11-17 — v0.3.1 released, issue #4 closed

- Published https://github.com/jtmb/tui-voice/releases/tag/v0.3.1 at `93559a4`
  (`package.json` 0.3.1 in that commit); the annotated tag peels to that commit
  locally and on origin; created as a draft, verified, then published; no assets.
- Gates on that commit: 175 Python tests, 15 Node tests.
- Issue #4 was closed as completed with a comment pointing at the release. It
  asks the reporter to reopen if it still fails on a real Arch machine with audio
  (only verified here with a stand-in stack in a real TUI).

## 2026-11-17 — issue #4: stale interpreter on first run (Arch/Omarchy)

Reported by the Omarchy laptop agent after following the Quickstart prompt:
`ModuleNotFoundError: No module named 'numpy'` on first run, continuing even after
the install finished, until the TUI was restarted.

- **Cause:** `tui.tsx` resolved the helper interpreter once at startup. With the
  stack not yet installed that is the system Python (3.14, no numpy); the venv
  interpreters that appear later were never picked up. Reproduced in a real TUI
  (`tests/tui_sim/drive.py late`: stack appears after launch → no text before the
  fix).
- **Fix:** `pythonPath()` re-resolves per use (1.5 s cache, reset when the install
  ends); the TUI refuses dictation/read-aloud with "still installing" while its
  own installer runs and prewarms the workers when it finishes;
  `voice_helper.py` switches into the stack's interpreter when launched with
  another one (real command line only, once, `TUI_VOICE_REEXEC`); and a missing
  stack now raises `StackNotReady` with the exact command instead of an
  ImportError traceback (`SystemExit` would be swallowed in a worker thread).
- **Instructions:** the README Quickstart prompt and INSTALL.md tell agents to run
  `setup_stack.py --install` and wait for `ready` before asking for a TUI restart,
  so a fresh install does not race the first launch.
- **Evidence:** `late` scenario now shows the full transcript without a restart;
  175 Python tests pass (8 new in `tests/test_stack_not_ready.py`); a stub venv
  makes `voice_helper.py say` switch into it, `doctor` never does.
- **Lesson:** a first draft put the switch inside `main()`, and tests that call
  `main()` exec'd into the real stack and started a real worker. It lives in the
  `__main__` block now; the two stray workers/sockets were stopped and removed.
- Not released: this is on `main` after v0.3.0. Issue #4 is left open.

## 2026-11-17 — v0.3.0 released

- Published https://github.com/jtmb/tui-voice/releases/tag/v0.3.0 at
  `c0540e3` (`package.json` bumped 0.2.0 → 0.3.0 in that commit). Annotated tag
  `v0.3.0` peels to `c0540e3` locally and on origin; the release was created as a
  draft, verified, then published; no assets.
- Gates on that exact commit: 167 Python tests and 15 Node tests pass.
- Notes: the six workstreams below plus the verification and the untested list
  (native Linux hardware audio, WinGet, aarch64, RHEL family).

## 2026-11-17 — typing during dictation no longer stops it; plugin is standalone

Owner report after the restart: if you type while speaking and then keep
speaking, nothing more is inserted until the mic is toggled off and on, and long
turns "cut off".

- **Cause (reproduced in a real TUI):** `LiveDraft` set a permanent
  `edited = true` the first time the box no longer matched what it had inserted
  (typing before/inside the dictated text, or deleting). After that it wrote
  nothing, not even the final transcript. A replay of a 37 s monologue through
  `LiveTranscriber` returned 125 words for the 124 spoken, and the same monologue streamed
  into the TUI without edits reached the last word, so length alone does not cut
  off; the freeze is the only mechanism found. If it still happens with no edits,
  `~/.local/state/tui-voice/voice.log` and `tests/tui_sim/drive.py plain` are the
  place to start.
- **Fix (`live_draft.ts`, `tui.tsx`):** the writer never freezes. Typing before the
  region moves its anchor; typing after it or editing inside it hands the text
  to the user and dictation continues after it with only the words not yet shown;
  a sent/cleared draft is not resurrected. The "Draft edited" toast and the
  `edited` state are gone. `rules.md` now states this.
- **Evidence:** 10 Node tests (`tests/live_draft.test.ts`, 8 for the new
  behaviour); real-TUI runs of `tests/tui_sim/drive.py` (fake helper, PTY, `pyte`):
  before the fix `mid` froze after the edit and never inserted the final text;
  after it, `plain`, `type`, `mid` and `inside` all end with the last word and keep
  the typed text. 167 Python tests pass.
- **Known limit:** words already handed to the user are not revised later, so a
  Whisper correction to a word that was already shown (and then edited around) is
  not applied. Phrases are cut at 8 s without a pause, which can garble a word at
  a boundary in continuous speech (seen in the replay); not changed here.
- **Standalone:** removed every reference to the previous host project (docs,
  history, a test guard). The ASR socket default is now
  `$XDG_RUNTIME_DIR/tui-voice/asr.sock` (was a name from the old stack). A warm
  worker already running on the old socket idles out; the next start uses the new
  path. The owner's machine config at `~/.config/tui-voice/config.json` still
  points at an external stack; switching to the plugin's own stack is a separate,
  owner-approved step (`python3 setup_stack.py --install`, about 1.7 GB).

## 2026-11-17 — review fixes and the first real multi-OS run

A code review of `018992e..HEAD` found the installers had only ever been run on
WSL2. Fixing them and running the matrix surfaced three more defects.

### Fixed (file)
- `doctor` crashed with `NameError` on every native Linux host (`platform_deps.py`);
  `venv` is now probed with the interpreter that will build it, and Debian asks for
  `pythonX.Y-venv`; the apt refresh retry also works on WSL2.
- A failed/interrupted `pip install` no longer looks ready: the marker is JSON,
  removed before pip and written after it; managed venvs must match the pinned
  requirements (`setup_stack.py`).
- Stack folders can be named and placed anywhere; explicit `TUI_VOICE_*_PYTHON`
  replace the matching venv; `web_voice` gets `TUI_VOICE_VOICE_DIR` from the helper.
- User-provided stacks are never deleted or pip-installed into (needs
  `--force --force-user-stack`); `chmod 700` only on folders the plugin creates;
  permission errors become `SetupError`.
- One installer at a time (`stack.lock`, second run reports `busy`); install
  events go to `voice.log`; the TUI sends installer output to `setup.log` and
  toasts success or failure with an absolute fix command.
- `--selftest` failure no longer crashes text mode; `--models-from` verifies the
  hash before copying, tries every candidate, falls back to download;
  truncated downloads become `SetupError`.
- Alpine/musl, glibc < 2.28 and non-x86_64/aarch64 are refused with a reason
  (`platform_check`, `status().supported`); `doctor` reports `fix` and
  `download_bytes`; sizes in docs/toast now say ~500 MB models + packages.

### Found by the Docker matrix (not by review)
- A container on a WSL2 kernel was detected as WSL2 and tried WinGet
  (`audio_backend.detect_platform`); containers now count as native Linux.
- Fedora 45 (Python 3.15) and Arch (3.14) failed to build venvs without `uv`;
  `setup_stack.py` now downloads a pinned, SHA-256-verified standalone uv.
- Unpinned `av` drifted and broke every transcription on Ubuntu/Fedora/Arch/
  openSUSE (`open() got an unexpected keyword argument 'metadata_errors'`);
  `av`, `ctranslate2` and `tokenizers` are now pinned.

### Evidence (all containers `--rm`, repo mounted read-only, models via `--models-from`)
| OS | Python | doctor --install (root) | setup_stack --install | 2nd run | Transcribe fixture |
| --- | --- | --- | --- | --- | --- |
| Debian 12 | 3.11 | ffmpeg installed | ready | all `kept` | exact text |
| Ubuntu 24.04 | 3.12 | ffmpeg installed | ready | all `kept` | exact text |
| Fedora 45 | 3.15 → uv 3.12 | ffmpeg installed | ready | all `kept` | exact text |
| Arch | 3.14 → uv 3.12 | ffmpeg installed | ready | all `kept` | exact text |
| openSUSE Tumbleweed | 3.13 | ffmpeg installed | ready | all `kept` | exact text |
| Alpine 3.20 | 3.12 | ffmpeg installed | refused (musl), clear message | n/a | n/a |

- Real download (no `--models-from`) on Debian 12: ready, `--verify` hashes ok,
  `--selftest` passed (2 m 36 s including apt and pip).
- Non-root without sudo (Debian 12): `manual: true` with the exact
  `sudo apt-get install … ffmpeg` command.
- This host (WSL2): `doctor` leaves a user-provided stack byte-for-byte untouched;
  fresh root install, 2nd run all `kept`; two concurrent installs → one `busy`;
  a pip failure (dead index) leaves the stack not ready and a logged error, and a
  rerun recovers.
- Fresh TUI: owner stack → no toast; empty stack with auto-install off → warning
  with an absolute command; empty stack with auto-install on → "Installing local
  speech models (one time, about 502 MB…)" then "Local speech is ready", with
  `setup.log` and `voice.log` populated.
- 167 tests pass (`py_compile` clean).

### Not tested
- Microphone capture and playback inside containers (no devices): capture/playback
  were verified earlier on WSL2 only. WinGet install path, macOS, aarch64 hosts,
  Debian/Ubuntu `pythonX.Y-venv` install with a real non-default interpreter,
  RHEL/Rocky/Alma, Mint/Raspbian (mapped by `ID_LIKE`, not run).
- The TUI install toast was observed in a real TUI; mouse activation unchanged.

### Cleanup
- Removed: two 1.67 GB temp stacks on this host and the probe stack (1.69 GB),
  and the five images this run pulled (`debian:12`, `ubuntu:24.04`,
  `fedora:latest`, `archlinux:latest`, `opensuse/tumbleweed:latest`, ~1.33 GB).
  `alpine:3.20` and other projects' images were already present and left alone.

### Memory update (applied 2026-11-17 via repo_memory.py, reviewed)
Added to `docs/memory/portable-stack.md`: (1) managed vs user-owned stacks and the
JSON marker contract (written only after pip succeeds, must match pinned
requirements); (2) containers on a WSL2 kernel are native Linux; (3) every
transitive dependency of the speech stack must be pinned. Evidence: the section
above.

## 2026-11-17 — owner rules: multi-OS testing and deterministic dependencies

- `rules.md` now requires every change to be tested for multi-OS compatibility
  (Debian/Ubuntu, Fedora/RHEL, Arch, openSUSE, Alpine, WSL2), verified
  dependencies from a clean state, and provisioning only through the
  deterministic scripts (`platform_deps.py`, `setup_stack.py`: allow-list,
  pinned versions, SHA-256, argv-only, idempotent). New verification gates cover
  `doctor` and stack idempotency.
- Idempotency verified for real: a second `setup_stack.py --install` on the same
  root reported `kept` for 5 adapters, 6 models and 3 venvs, exit 0,
  `ready: true`; the 1.7 GB test root was removed.
- Not tested here: the non-Debian package managers and WSL2 model paths listed
  in the matrix. They remain named as unverified in this handoff.

## 2026-11-17 — self-provisioning speech stack

- A fresh checkout previously ended at "point it at your stack": users had to
  find ~600 MB of models and build three virtualenvs themselves, so dictation
  and read-aloud stayed dead after a correct install.
- `setup_stack.py` now provisions the whole stack: pinned Kokoro FP32 + voices and
  Whisper base.en manifests with SHA-256, the adapter sources in `stack/`
  (`web_voice.py`, `asr-worker.py`, `voices.py`, `neural-models.json`,
  `asr-models.json`), and `service/.venv`, `voice/.venv`, `voice/.asr-venv` with
  pinned packages. Idempotent; a user-provided stack is kept unless `--force`.
- CLI: `python3 setup_stack.py` (status), `--install`, `--selftest`,
  `--models-from DIR`, `--root DIR`, `--verify`, `--json`. Downloads are atomic
  with hash verification and bounded progress output.
- The pinned kokoro-onnx build supports CPython 3.10–3.13, so the installer picks
  a compatible interpreter, falls back to `virtualenv`/`uv venv --seed` (uv can
  fetch 3.12), and finally asks the distro for `python3-venv`.
- `doctor` reports a `speech` block; the TUI runs `setup_stack.py --install` in
  the background on first run when the stack is missing, with a toast, gated by
  `TUI_VOICE_AUTO_INSTALL`.
- Verified end to end twice on this host: `--models-from` copy and a real
  download (43 s, ~500 MB of models, every hash checked), then cold transcribe
  2.3 s, warm transcribe 0.85 s through the generated `asr-worker.py`, cold say
  2.1 s, warm say one chunk through the generated `voices.py`, and a clean
  `warm --stop`. Both 1.7 GB test roots were deleted afterwards.
- Tests: 125 pass (13 new in `tests/test_setup_stack.py`); `py_compile` clean;
  a fresh TUI client still starts with `doctor` at ~2.3 s and no toasts because
  both audio and speech are present here.
- Not verified: installations on Fedora/Arch/SUSE/Alpine hosts, WinGet model
  paths, or dictation through the new stack on WSL2 (capture itself was verified
  earlier). Download speed on slow/metered links is unknown.
- No release was cut.

## 2026-11-17 — OS-aware dependency installation

- Added `platform_deps.py`: reads `/etc/os-release` (WSL2 detected first), maps
  Debian/Ubuntu/Raspbian, Fedora/RHEL, Arch/Manjaro, openSUSE and Alpine to
  `apt-get`, `dnf`, `pacman`, `zypper` or `apk`, and checks only `ffmpeg`
  (required) plus `pactl`/`arecord` (optional, better device names).
- Installs are argv lists using each manager's non-interactive flags, run as
  root or through `sudo -n`; without privileges the exact command is returned.
  A failed first install triggers one metadata refresh and one retry. Nothing
  outside the allow-list is installed and nothing is upgraded.
  `TUI_VOICE_AUTO_INSTALL=0` disables the automatic path.
- `voice_helper.py doctor [--install] [--all]` exposes the report; `ffmpeg()`
  installs once and retries before failing, so a fresh Debian machine can
  dictate without reading a package table. The TUI runs `doctor` at setup and
  starts `doctor --install` in the background only when a required package is
  missing, with a toast while it runs.
- WSL2 maps to WinGet (`Gyan.FFmpeg`) and reports the manual build URL when
  `winget` is unavailable. `TUI_VOICE_FFMPEG` now fails loudly when it names a
  missing file instead of being silently ignored.
- Tests: 112 pass (17 new in `tests/test_platform_deps.py`); `py_compile` clean.
- Startup check confirmed with fresh TUI clients (pty probe, 110x32, plugin loaded
  from this checkout): `voice_helper.py doctor` was observed at ~2.0 s after
  launch and the ready toast rendered, with no dependency toast while ffmpeg is
  present. With `TUI_VOICE_FFMPEG` pointing at a missing file and
  `TUI_VOICE_AUTO_INSTALL=0`, the same check ran and the warning toast
  `Missing ffmpeg: run python3 voice_helper.py doctor --install` appeared; no
  package manager was invoked. The session running these checks still holds the
  pre-commit plugin code until it is restarted.
- Not verified here: a real package installation on Debian/Fedora/Arch/openSUSE/
  Alpine (this host already has ffmpeg, and running apt would change the WSL
  distro), and WinGet installation on Windows. Distribution mapping, command
  construction, sudo/manual fallback, auto-install disable and the retry path
  are covered by hermetic tests.
- No release was cut.

## 2026-11-16 — PR #3 review: portable stack, Debian audio

- Reviewed `shakiata`'s PR #3 (`feat/native-linux-audio`, +6671/−135). The
  platform split in `audio_backend.py` is sound and the WSL2 capture path is
  preserved, but it was not portable: `voice_helper.py`, `tts_worker.py` and
  `tui.tsx` still defaulted to a hard-coded checkout path, the WSL
  helpers assumed drive `C:` in fixed `/mnt/c/...` strings, and the PR carried a
  5,525-line session transcript (83% of the diff) into a public repository.
- Added `voice_config.py` as the single resolver: environment variable, then
  `~/.config/tui-voice/config.json`, then the plugin-owned
  `~/.local/share/tui-voice/{service,voice}`. No repository is named in a
  default. `voice_helper.py`, `tts_worker.py` and `tui.tsx` all use it, so the
  TUI, helper and workers cannot disagree about the interpreter.
- Removed every literal `/mnt/c` path from runtime code. WSL now resolves
  `cmd.exe`, `powershell.exe`, `%SystemRoot%`, `%LOCALAPPDATA%`, `%ProgramFiles%`
  and `where.exe` from the live Windows install, with `TUI_VOICE_CMD` /
  `TUI_VOICE_POWERSHELL` overrides and actionable errors when discovery fails.
- Debian hardening: PipeWire/PulseAudio is detected from `PULSE_SERVER` or
  `$XDG_RUNTIME_DIR/pulse/native` instead of requiring `pactl`, so capture
  (`-f pulse -i default`) and `paplay` work on minimal installs; `ffplay` from
  the mandatory `ffmpeg` package remains the last player; `TUI_VOICE_CAPTURE`
  can force `pulse`/`alsa`; `TUI_VOICE_PLAYER` accepts `{file}` anywhere in the
  command instead of only appending the path.
- Migration on this machine: wrote `~/.config/tui-voice/config.json` (0600)
  pointing `service`/`voice` at the existing local stack, so the owner's setup
  keeps working without any repository path in the plugin. `python3
  voice_config.py --json` resolves the service venv and both worker venvs;
  `voice_helper.py devices` still reports the Focusrite first and
  `warm --status` still answers from the running workers.
- Removed `docs/handoffs/2026-11-16-native-linux-port/session-export.md`; the
  handoff README remains and now describes the interpreter resolution it
  actually has. Updated INSTALL (Debian packages, config file, precedence),
  ARCHITECTURE (configuration + audio matrix + dependencies), TROUBLESHOOTING
  (missing stack, no `pactl`), RUNBOOK, TESTING, STORAGE, AMD_GPU, AGENTS,
  `docs/README.md`, and the two WSL-specific lines in `rules.md` (product
  behaviour unchanged).
- Tests: `python3 -m unittest discover -s tests -p 'test_*.py'` → 95 pass
  (76 before; new config suite plus backend coverage for dynamic Windows
  discovery, `{file}`, pulse-socket playback and capture override). `py_compile`
  passes on all helper modules.
- Not verified here: native Debian capture/playback on real hardware (no Debian
  host), live transcription against a Debian-installed stack, WSL `record`/`play`
  after the change (device discovery verified only), and a TypeScript typecheck
  (no `tsc`/`bun` in the checkout). The PR's own Linux evidence stands.
- No release was cut.
- Merged as PR #3 (`018992e`) and pulled to local `main`. Post-merge WSL
  verification: 95 tests pass; `devices` reports the Focusrite first; warm
  `transcribe` of the existing fixture returns `Turn on the living room lights.`
  (0.9322) in 0.7 s; warm `say --no-play` returns one chunk; `play` succeeds with
  a silent player; a 1 s `record` produced 16 kHz mono audio (deleted after the
  check). The running TUI still holds the pre-merge plugin code until it is fully
  restarted.

## 2026-11-16 — README product GIF

- Owner asked for a visual GIF built with the `game-readme` approach. The
  plugin has no game footage, so the product UI itself is the subject: a real
  OpenCode TUI session (110x32, truecolor, plugin loaded globally) was captured
  over a pty and replayed into frames.
- Capture used the existing background service and a throwaway session id; it
  pressed `ctrl+p`, typed `voice`, closed the palette, opened Voice settings and
  closed it. No dictation was started, so **no transcript and no listening
  state** appear — the GIF shows chrome and settings only.
- The owner asked for it to play automatically. The file was already a valid
  infinite-loop GIF, so the fix was motion: the second capture types `voice` one
  key at a time (a distinct repaint per key) and walks the palette and settings
  selection, and the renderer samples the real timeline every 100 ms instead of
  holding six still states. Identical consecutive frames merge into one hold.
- `docs/media/gameplay.gif`: 960x531, 9.2 s loop, 17 frames over the real
  timeline, 461,943 B. `docs/media/gameplay-poster.png` is the settings frame,
  81,463 B, and stays a still by design.
- README shows the GIF under the badges with a "Real capture" caption. No
  release was cut for this media commit.
- Renderer: no `asciinema`/`agg`/`ffmpeg` and no PyPI, so `render_tui.py` parses
  the emitted CSI/SGR subset into a character grid and draws it with Pillow
  16.61 px DejaVu Sans Mono (exactly 10 px per cell) plus Noto Color Emoji.
  Escape sequences that straddle read chunks are carried in a pending buffer;
  cross-fades were dropped because they produced double-exposure ghosts.
- Verified: the GIF carries a NETSCAPE2.0 loop block with count 0, six-plus GCE
  delays and `disposal=2`; the commit-pinned raw URL decodes as 17 frames at
  960x531; README local links and both `<img>` targets resolve; inspected the
  idle, typing, palette and settings frames at full size. `main`'s raw URL can
  lag a few minutes behind a fresh push because of edge caching.
- Tooling stays out of the repository in
  `/mnt/h/AgentArtifacts/projects/tui-voice/runs/storage-setup-20261114/`
  (`tools/capture_tui.py`, `tools/capture_live.py`, `tools/render_tui.py`,
  `tools/render_live.py`, `tools/render_demo.py`, plus `test-output/tui-live2.bin`
  and `-keys.json` as the published GIF's source stream). Removed 1,119,319 B of
  superseded captures, debug frames and H copies of the published media;
  artifact charge after cleanup 6,943,623,721 B of 100,000,000,000 B.
- Not captured, by design: dictation typing into the composer and read-aloud
  playback. A truthful version needs a real spoken turn the owner is willing to
  publish.

## 2026-11-16 — production README and INSTALL guide

- Owner asked for a production, mass-consumption README that is **not**
  documentation, plus a top-of-README line pointing agents to an `INSTALL.md`
  that asks whether the plugin should be installed locally or globally.
- `README.md` is now a product page: centered logo/title/tagline, release and
  privacy badges, an agent callout to `INSTALL.md`, a feature grid, a short
  flow example, privacy statement, and an install CTA. Install commands,
  settings tables, dependencies, troubleshooting and status were removed from
  the README; they live in `INSTALL.md`, `docs/`, and this handoff.
- New `INSTALL.md` carries the installation guide. It starts with an owner
  decision (global vs local), then gives prerequisites, global `cli.json`
  setup, project-local `.opencode/plugins/tui-voice` symlink setup, environment
  overrides, first-run controls, verification, upgrade and uninstall. It states
  that only one scope should be enabled.
- Local discovery was checked with `opencode plugin list` from a throwaway
  project containing `.opencode/plugins/tui-voice` symlinked to this checkout:
  the list reported `.opencode/plugins/tui-voice` as `local`. The temporary
  probe directory was removed. No plugin scope, service or model was changed.
- Updated `AGENTS.md`, `docs/ARCHITECTURE.md`, `docs/README.md`, and the
  repository-guide memory note to point at `INSTALL.md` and to keep the README
  as a product page.
- No source, voice runtime, service, model or release change. No release was
  created for this documentation batch.

## 2026-11-16 — owner correction: microphone is an on/off toggle

- Owner observed dictation cutting off mid-speech and explicitly requested
  manual on/off. This supersedes all historical silence/maximum-turn behavior.
  `rules.md`, `AGENTS.md` and current usage/settings/runbook docs now say so.
- `voice_helper.py dictate` has no silence stop, ffmpeg `-t` cap or lifetime
  timer. `tui.tsx` no longer passes timing settings or applies the five-minute
  helper deadline. F9/the footer mic remains the graceful stop control.
  Removed misleading pause/maximum-turn settings; saved legacy values remain
  intact but are ignored. The separate two-second microphone diagnostic and
  `record` command keep their intentionally bounded behavior.
- Live phrase boundaries still bound individual ASR requests, not recording.
  Added a bounded audio backlog failure for genuinely stalled inference; the
  capture watchdog measures absence of PCM only, so silent input keeps it alive.
  These report failures, not normal automatic recording completion.
- Verification: **28 focused helper/streaming Python tests pass**, Ruff passes,
  full TSX bundle passes, `git diff --check` passes. New regression feeds a
  65-second silent pause between speech bursts (past the old 60-second cap),
  verifies capture remains on, then explicitly switches off and checks graceful
  `q` / final text. This is accelerated PCM coverage, not a 67-second hardware
  capture. No need to repeat the unchanged native-editor/CPU fixture tests.
- Checks used existing H routing, a fresh 2,000,000-B output estimate, 100-GB
  combined allowance and 15-GiB C/H reserves. Removed completed generated
  `build/manual-toggle-tui.mjs` (**40,588 B**); combined charge afterward
  **6,934,885,921 B**. No services/models/config permissions changed; unrelated
  edits and protected cleanup targets preserved.
- Next owner check in a fresh TUI: F9 on → speak → pause → keep speaking →
  F9 off. Words must keep updating and nothing is sent automatically.
- Released **v0.2.0** at `a7c97be` (merge of `origin/main` logo/README work).
  Published https://github.com/jtmb/tui-voice/releases/tag/v0.2.0 with notes and
  compare link to `v0.1.1`. `package.json` bumped 0.1.1 → 0.2.0. Verification on
  the tagged commit: 28 focused Python tests, 5 `live_draft` + 5 `read_last`
  Node tests, Ruff, and full TSX bundle all passed. Remote tag peels to
  `a7c97be`; `main` is clean and matches `origin/main`. Release notes file
  `receipts/release-v0.2.0-notes.md` is retained under the H run root; test
  bundles were removed after use.

## 2026-11-16 — live dictation and intermittent pickup repair

- Owner requested live text as speech is heard, fluent/performance improvements,
  and comparison with `/home/jdoe/repos/opencode-ghost`. Inspected its
  `src/composer.ts` and footer registration in `src/tui.tsx` read-only. Kept its
  useful pattern (footer-anchored composer lookup and native editor mutation),
  not its ghost-placeholder behavior; dictation is real editable draft text.
- New `live_dictation.py` runs one local ASR consumer alongside raw Windows
  ffmpeg PCM capture. Natural phrase commits / eight-second caps bound requests;
  preview snapshots are coalesced, not backlogged. No WAV files are created.
  `voice_helper.py dictate` emits starting/listening/partial/transcribing JSON
  events and a final result. Readiness now means PCM actually arrived; second
  press uses an explicit helper signal-handler handshake, not a 700-ms guess.
- `live_draft.ts` replaces only owned live text through native selection/insert
  methods, preserving existing draft, Unicode offsets, typed suffix and caret.
  `tui.tsx` registers per-session footer markers, streams revisions, and retains
  queued hypotheses while the composer is absent/busy. Removed synthetic stdin
  injection and repeated history/API polling. Switching chats cannot target a
  different chat's editor. Manual edits to owned text pause replacement rather
  than overwrite; `/voice-text` explicitly recovers the full last transcript
  for that chat (may duplicate the kept partial). Never auto-send.
- Actual intermittent failure reproduced: inherited
  `/run/WSL/1826573_interop` timed out / returned `UtilAcceptVsock ... accept4
  failed 110`. Existing `/run/WSL/1_interop` passed the same launch probe.
  `windows_env()` verifies/reuses an existing healthy bridge in helper-child
  environments only. No permission/WSL/service/runtime configuration changes.
  Known microphones skip repeated enumeration; discovery has a bounded retry,
  and stale automatic device choices can be rediscovered before any text arrives.
- Verification:
  - **27 focused Python tests** pass (existing helper + live streaming), Ruff
    passes. **5 live-draft + 5 replay Node tests** pass; full TSX bundles.
  - Existing CPU ASR worker, eight threads, real-time-paced 9.109-s fixture:
    first text **1.406 s**, about one update/sec, capture ended **9.219 s**,
    final text **9.912 s**. Ten hypotheses; requests **0.399–0.589 s**.
    Full expected fixture sentence returned; no raw audio file written.
  - Actual Focusrite two-second PCM capture succeeded after bridge repair.
    This was quiet input, not an owner-room spoken-accuracy test.
  - Fresh exclusively task-owned TUI loaded the actual plugin and registered
    dictate/recovery/replay commands. Host-native textarea assertions passed:
    live replacement, Unicode prefix, typed suffix/caret, footer lookup and no
    submit. Used the existing authenticated shared server, not a replacement.
  - Broader initial 49-test suite had three failure entries and three errors
    in TTS fixture checks: H/DrvFS test directories do not satisfy Linux uid/
    chmod safety requirements. Those unrelated tests/security guards were not
    weakened. Direct Node native probe lacked Bun FFI; the actual OpenCode host
    subsequently passed native checks. No misleading all-suite pass claim.
- All output used the existing H root and 100-GB / 15-GiB C/H admission checks.
  Initial `opencode --help` unexpectedly extracted an 8,524,432-B Bun library
  beyond its 1-MB estimate; subsequent native stages admitted 100-MB full peaks.
  After consumers exited, removed **8,673,540 B** of task-owned bundles, probe
  package, extracted library and Bun transform cache (exact paths in the new
  receipt). Final combined charge **6,934,885,022 B**; retained H run **24,415 B**.
  Retained compact results at
  `receipts/live-dictation-verification.json`, native assertion JSON under
  `test-output/`, and diagnostic log lines under `state/tui-voice/voice.log`.
  Existing storage receipts, protected cleanup exceptions and source remain.
- Updated product contract, README, testing guide and agent architecture map.
  Prior `/read-last` and storage/memory edits are preserved; branch is still
  `main`, behind origin by two commits, with uncommitted work. No pull, commit,
  release, model/provider change or unrelated service restart performed.
- Remaining owner checks: physical room/microphone accuracy, and live dictation
  during a real model reply end-to-end. Draft blocking/remount/ownership paths
  have regression coverage, but no model reply was sent for this test. Use a
  fresh TUI, press F9, speak several seconds, verify text appears while listening,
  then pause / F9 to finish and send manually.

## 2026-11-15 — `/read-last` command

- Added `/read-last` and palette action **Voice: Read last reply aloud**.
  `read_last.ts` refreshes current-session message data, selects the newest
  completed assistant text (no reasoning/tool output), and checks the route,
  mute state and speech generation after refresh. No session/empty history/mute
  produce explanatory feedback; refresh errors are logged and shown.
- `tui.tsx` reuses local `speakReply` with the selected voice, cancels old speech
  and resumes from the beginning. Replay queued behind dictation rechecks the
  session before playback. Mute remains authoritative; replay never changes the
  saved read-aloud setting. No service/model/provider changes or release bump.
- Verified five Node regression tests in `tests/read_last.test.ts`: selection
  and text-part joining; refreshed history; no-session/empty/muted feedback;
  route/mute/cancel races; refresh failure. Existing esbuild bundled the full
  TSX plugin successfully. No physical speaker/TUI invocation was tested.
- Checks used `tools/artifact_env.py --reserve-bytes 1000000`, the existing H
  root, 100-GB combined guard and 15-GiB C/H reserves. Combined charge after
  checks: 6,934,905,489 bytes. Only disposable test/plugin bundles were generated;
  they are removed after checking. Existing storage/memory edits, protected
  cleanup candidates and runtime/model data remain untouched.
- User check in a fresh TUI: run `/read-last` after a completed reply; confirm
  selected-voice audio, then F10 stop/resume. If muted, the command explains
  how to enable sound. Also available from the palette while a reply is running.

## 2026-11-14 — bounded storage/memory setup (coordinator follow-through)

Owner work is complete for this bounded setup; coordinator verification/closure
is still pending. No release, GPU, dependency, model, service or runtime work was
resumed. Existing checkout/HEAD remains `404e7121b1aacfd1502df5dbe0458638ee43046c`.

### Exact paths and configuration

- No previously declared H root was found in project/coordinator records.
  Declared the expressly authorized
  `H:\AgentArtifacts\projects\tui-voice\runs\storage-setup-20261114`
  (`/mnt/h/AgentArtifacts/projects/tui-voice/runs/storage-setup-20261114`).
- Added executable `tools/artifact_env.py` and `docs/STORAGE.md`; updated
  `AGENTS.md`, `MEMORY.md`, this handoff and added the source-backed version-1
  decision `docs/memory/storage-output-routing.md`. Changes remain uncommitted
  for coordinator review; no branch, tag or released file was replaced.
- Existing `opencode.json` already includes `/home/jdoe/repos/AGENTS.md` and
  `MEMORY.md`; preserved it and `docs/memory/README.md` byte-for-byte.
- Before a future tool invocation, use
  `tools/artifact_env.py --reserve-bytes N -- command ...`. It checks the H
  mount, aggregates all project runs plus known legacy output, and sets temp,
  Python bytecode, pytest/coverage, Ruff/uv/pip/npm cache and helper/plugin log
  destinations under the H root. Compiler/report output flags still need the
  explicit H destination. It neither installs dependencies nor copies caches.
- `XDG_RUNTIME_DIR`, AF_UNIX sockets, models/interpreters and existing processes
  are not changed. No physical quota/sandbox or cross-chat reservation lock is
  claimed; 50 GB remains an operating ceiling requiring coordinated writers.

### Coordinator source-review corrections (2026-11-14)

- Corrected `tools/artifact_env.py`, `docs/STORAGE.md` and the indexed storage
  decision; no unrelated source/config changes or inventory rerun.
- Child-only uppercase `NPM_CONFIG_CACHE` is
  `H:\AgentArtifacts\projects\tui-voice\runs\storage-setup-20261114\cache\npm`;
  `NPM_CONFIG_LOGS_DIR` is the same root's `logs\npm`. Conflicting inherited
  lowercase npm cache/log aliases are removed from the child environment.
- Build-only child `APPDATA` and `LOCALAPPDATA` use that root's
  `build-appdata\roaming` and `build-appdata\local`, respectively. Parent/user
  runtime AppData is not changed. `WSLENV` applies `/p` to these two settings,
  both npm paths, `TEMP` and `TMP`; unrelated entries are preserved.
- Before any destination creation or output-producing command, require C free
  space >= **16,106,127,360 B (15 GiB)** and H free space minus the declared
  additional peak and **65,536 B** metadata allowance >= **16,106,127,360 B**.
  These checks are separate from the combined 50-GB project budget.
- **10 focused checks passed**: valid child environment and actual Windows
  translation, parent/runtime/model/socket preservation, exact-floor acceptance,
  and C/H reserve rejection before inventory, destination setup or command
  execution. Actual free-space check: C **221,216,837,632 B**, H
  **424,965,324,800 B**, projected H after the 100,000-B check peak plus metadata
  **424,965,159,264 B**. No builds/downloads/restarts/deletions occurred.
- Updated the same `receipts/focused-verification.json` and
  `receipts/storage-report.json` on H. Their known growth is **4,916 B**;
  accepted H-run bytes plus those edits are **18,984 B**, and accepted combined
  charge plus receipt growth is **6,934,861,019 B**. These are arithmetic updates
  of the accepted snapshot below, **not** a refreshed filesystem inventory.
  Follow-up additional output ceiling: **100,000 B**, inside the original
  1,000,000-B setup peak ceiling. All failed-cleanup candidates remain untouched.

### Measurements and focused verification

- Snapshot: `2026-11-14T07:00:42Z`, `du -sb` apparent bytes (no link following).
  All H project runs currently total **14,068 bytes**; the largest observed
  checkpoint was also **14,068 bytes**. New-output peak ceiling for the entire
  setup was **1,000,000 bytes**, not an allocation target.
- Known project-generated output, including legacy paths: **943,275,624 bytes**.
  Conservatively charging the entire shared `~/.cache/uv` (**5,991,580,479
  bytes**) gives **6,934,856,103 bytes** current against **50,000,000,000**.
  Pre-setup charge plus the reserved setup peak: **6,935,842,035 bytes**.
- Models are not disposable output: the three pinned voice model/bundle files
  total **467,866,112 bytes** in the existing shared voice directory. Their
  size/mtime and manifest SHA-256 stayed unchanged; existing voice/service
  interpreters were not copied, installed into or migrated.
- Eight focused routing assertions passed: actual Python temp/write locations,
  H bytecode routing, Windows `TEMP`/`TMP` translation and a cross-OS write/read,
  non-H refusal and preservation of model/interpreter settings. Ruff passed for
  the new script; an oversized 50-GB additional reservation was rejected before
  launching its command. No application/model test suite or full build ran.
- Baseline/after SHA-256 checks preserved all 20 application/source/config
  files outside the two intentionally edited instruction/handoff files. No
  source/lockfile or deliberately versioned asset was deleted. Memory metadata,
  source links and existing OpenCode instruction entries were checked.
- Local receipts: `receipts/baseline.json`, `focused-verification.json`,
  `preservation-and-budget.json`, `storage-report.json` under the H run root.
  Only this run's completed write/bytecode probes were removed: **245 bytes**;
  exact paths/sizes are in `focused-verification.json`. No pre-existing data
  was deleted or moved (**0 bytes**).

### Concrete remaining gaps / retained paths

- Cleanup safety check could not inspect `/proc/469/fd` (`sd-pam`). Preserve the
  exact failed targets; no retry using another tool/identity. Repo caches:
  `__pycache__/` **193,761 B**, `tests/__pycache__/` **73,432 B**,
  `tools/__pycache__/` **7,926 B**, `.ruff_cache/` **1,270 B**.
  Synthetic fixtures under `%TEMP%` on Windows:
  `sd-04s-speech.wav` **192,044 B**, `sd-1s-speech.wav` **256,044 B**,
  `sd-gain.wav` **160,044 B**, `sd-gain2.wav` **160,044 B**.
  Combined retained cleanup candidates: **1,044,565 B**.
- `%LOCALAPPDATA%\tui-voice\gpu-remediation` on Windows (**931,844,838 B**)
  stays intact/uninstalled pending a separate coordinator disposition of the
  staged installer/recovery record. This setup does not revisit driver work.
- Existing `~/.local/state/tui-voice` logs/recovery (**48,560 B**) and
  `/run/user/1000/tui-voice/tts-startup.log` (**276 B**) are counted and retained.
  Active TUIs/helpers keep their existing output destinations. Speech progress
  and startup logs tied to Linux sockets need separate runtime work to redirect;
  no restart or migration was performed here.
- Existing esbuild cache `~/.npm/_npx/821a89c635d995f5` (**10,323,317 apparent B**)
  is counted, reused in place and not copied. Shared uv ownership is unresolved;
  its whole footprint is charged rather than asserting a shared-cache exemption.
- `/tmp/opencode` contained other projects' `rs-*`/`weapon-cal` work, no retained
  `tui-voice` output; untouched. No unrelated task/configuration was changed.

## 2026-11-13 EST — v0.1.1 CPU default moves to FP32

- Branch `codex/cpu-fp32-default`; `package.json` is `0.1.1`.
- CPU read-aloud now defaults to the already pinned FP32
  `kokoro-v1.0.onnx`, the same artifact used by explicit MIGraphX mode.
  INT8 remains available with
  `TUI_VOICE_TTS_MODEL=kokoro-v1.0.int8.onnx`.
- Reason: measured on the owner's runtime (8 threads, same text/voice,
  profiling disabled):
  - FP32 warm medians: 0.591 s short, 5.315 s medium, 15.18 s long.
  - INT8 warm medians: 3.159 s short, 26.466 s medium (about 5× slower).
- Verified: `warm --status` reports `CPUExecutionProvider` with
  `kokoro-v1.0.onnx` and digest `7d5df8ec…36a6c5`; `say --no-play` reports
  `warm_chunks: 1`; an explicit INT8 restart selects
  `kokoro-v1.0.int8.onnx`, and the default restart returns to FP32.
- 43 tests pass; `py_compile`, `ruff`, `esbuild`, and `git diff --check` pass.
- Release not created yet; this branch is the v0.1.1 candidate.

## 2026-11-13 EST — independent review fixes

- Dictation now uses an owned turn object reserved synchronously before the first
  await. Each turn owns its session, child, cancellation, and stop request, so an
  old close callback cannot clear a newer turn. Starting from home cannot create
  two concurrent recorders.
- A second press during microphone preparation is remembered and applied when
  the recorder starts; SIGUSR1 is delayed until the helper has installed its
  handler. A stop before capture is treated as a canceled turn, not an error.
- Recording silence handling fixed with real FFmpeg evidence:
  - the detector reports the start of silence immediately, so the configured
    pause is now applied once by the Python timer (`d=0.01`, not `d=silence`);
  - short utterances (0.4 s) now start the pause timer instead of recording to
    the maximum;
  - input gain is applied before silence detection, so the meter and detector
    use the same signal level.
- Read-aloud jobs carry a generation and a private per-job progress file under
  `$XDG_RUNTIME_DIR/tui-voice`. Muting while dictation is finishing cancels
  queued speech, and two TUI instances cannot read each other's resume chunk.
- Speech chunks are synthesized one ahead while the current chunk plays; real
  three-chunk output retained order and left no temp files. The whole-reply
  timeout now scales with remaining chunks and preserves a resume position.
- TTS worker: queued requests are bounded; disconnected clients are discarded
  before inference; idle-exit waits for active/queued work. Real test with
  `--idle-seconds 1` survived a long synthesis and then exited; a canceled
  queued request did not run (`requests=1`).
- Tests: 42 pass, including new cases for filter order, short-utterance silence,
  early stop, prefetch order, unique progress creation, and disconnected clients.
  `ruff`, `py_compile`, and esbuild pass. A fresh TUI double-press went
  listening → transcribing → idle with no recorder left and no cleanup warning.
- CPU benchmark recheck (8 threads, same runtime): INT8 warm 3.159 s short /
  26.466 s medium; FP32 warm 0.591 s short / 5.315 s medium / 15.18 s long.
  FP32 is about 5× faster on this host, but the CPU default remains INT8 pending
  an explicit product decision and a new release.

## 2026-11-13 EST — log-driven reliability fixes

- ASR/TTS worker thread overrides are now clamped to the ranges their CLIs
  accept (ASR 1–8, TTS 1–24). An out-of-range `TUI_VOICE_ASR_THREADS` previously
  made every warm-ASR start die with a bare `status 2`; reproduced with
  `TUI_VOICE_ASR_THREADS=16` and fixed. Invalid `TUI_VOICE_WARM_IDLE` values no
  longer break helper import.
- `warm --stop` is silent and idempotent when a worker is already gone; it no
  longer logs a false "warm worker unavailable" warning. `--stop` exits nonzero
  if a worker responds but does not stop, and `--restart` refuses to start a new
  worker after a failed stop.
- Read-aloud now fails loudly instead of silently doing nothing for markup-only
  replies or an exhausted resume offset. The old 40-chunk cap silently dropped
  the end of long replies (20k chars became 16,760); chunking now covers the
  whole reply up to a documented 400-chunk guard.
- Reply WAVs are removed in a `finally`, including playback failures, and a
  partial recording is deleted when the helper receives SIGTERM (session change
  or cancellation). Stale private WAVs from earlier runs were removed locally.
- Plugin: intentional helper cancellation is no longer logged as a dictation or
  read-aloud error. Dictation now tracks its own child instead of the global
  helper handle, so microphone tests, device listing, or read-aloud cannot be
  signalled by mistake. Queued drafts are kept per session, rechecked against
  the route after awaits, and retried when the reply ends. Control characters
  are stripped before insertion so a transcript cannot submit the prompt.
- Microphone arrows load the device list instead of cycling only "Automatic".
  The footer mic/speaker buttons no longer toggle twice on a press longer than
  500 ms, while still accepting either mouse-down or mouse-up-only hosts.
- A turn that is already transcribing survives a session switch and queues into
  its original session; only an in-progress recording is canceled.
- Verification: 33 standard-library tests pass, `ruff check` and `py_compile`
  pass, ASR starts with the 16-thread override at 8 threads, absent-worker stop
  is silent, CPU read-aloud and dictation fixtures pass, and a fresh tmux TUI
  showed `▐○🎙︎ │🔊︎▌`, opened Voice settings, toggled `🔊`/`🔇`, and quit with no
  plugin cleanup error.

## 2026-11-12 EST — AMD GPU attempt: blocked by the Windows driver

- Environment: Windows 11 26H2 (build 26300.9974), WSL 2.6.2.0, WSL kernel
  `6.6.87.2-microsoft-standard-WSL2`, Ubuntu 26.04 LTS, AMD Radeon RX 7900 XT.
  Windows display driver `31.0.14000.58004` (2022-12-02, Radeon Software
  `22.40.00.58`). `/dev/dxg` exists; `/dev/kfd` and `/dev/dri` do not (expected
  for WSL).
- TTS interpreter:
  the configured stack's `voice/.venv/bin/python`
  (Python 3.12.13). Installed the ROCm 10.1 pip stack there:
  `onnxruntime==1.29.0`, `onnxruntime-ep-migraphx==1.0.0+rocm10.1.0`,
  `migraphx==2.18.0+rocm10.1.0`, `migraphx-libs==2.18.0+rocm10.1.0`,
  `rocm==10.1.0`, `rocm-sdk-core/libraries/device-gfx1100==10.1.0`.
  `rocm-sdk targets` includes `gfx1100`. Kokoro remains `kokoro-onnx==0.6.1`
  and `numpy==2.5.4`. The venv is uv-managed and has no `pip` module, so the
  install used `uv pip install --python ...`.
- Downloaded FP32 `models/kokoro-v1.0.onnx` (model-files-v1.0, 310.4 MB) and
  added a locally computed integrity pin to the external `neural-models.json`:
  SHA-256 `7d5df8ecf7d4b1878015a32686053fd0eebe2bc377234608764cc0ef3636a6c5`.
  Existing INT8 (`ae315a…`) and voices (`bca610…`) pins are preserved and still
  enforced. This FP32 digest is a local integrity pin, not an independently
  published checksum.
- **No GPU session could be created on this host.** Every HSA/MIGraphX attempt
  fails before ONNX Runtime builds the graph:
  - `TUI_VOICE_TTS_PROVIDER=migraphx tts_worker.py --check` exits 139 (SIGSEGV)
    in `librocdxg` after repeated
    `[ReserveSvmSpace] ... fail to reserve gpu va ...` and
    `fail to reserve Local Heap Space!`.
  - `dmesg` reports `misc dxg: dxgkio_reserve_gpu_va: Ioctl failed: -75`.
  - `rocminfo` and `import migraphx` crash the same way.
  - `rocm-sdk test`: 19 tests, 2 errors (`amdflang --help` exit 255,
    `rocminfo` SIGSEGV).
- Cause: the installed December 2022 display driver predates AMD's Radeon WSL
  ROCm support. The earliest Radeon WSL matrix entry is ROCm 6.1.3 with
  Adrenalin 24.10.21.01 for WSL 2; current ROCDXG documentation pairs with
  Adrenalin 26.x. The host rejects the GPU virtual-address reservation the ROCm
  runtime requires.
- Smallest remaining action: on Windows, install a current AMD Adrenalin driver
  (prefer the "for WSL2" build), reboot, then rerun
  `TUI_VOICE_TTS_PROVIDER=migraphx tts_worker.py --check`. This needs an elevated
  (UAC) install and a desktop reboot; the Windows account is an administrator but
  the session is unelevated, and this unattended run must not take over the
  desktop.
- CPU remains the active backend and is verified:
  - Direct CPU benchmark, 8 threads, same fixed phrase, ORT profiling disabled:

    | Model | Load | First synthesis | Warm synthesis | Audio | Warm RTF |
    | --- | --- | --- | --- | --- | --- |
    | INT8 | 0.781 s | 3.057 s | 2.930 s | 2.572 s | 1.139 |
    | FP32 | 0.597 s | 0.558 s | 0.455 s | 2.411 s | 0.189 |

    The CPU FP32 export is faster than INT8 on this CPU/ORT build. This is a
    measured CPU result, not a GPU speed claim. `tts_worker.py --check` enables
    ORT profiling, which inflates its timings (INT8 warm 6.715 s).
  - CPU worker restarted under `onnxruntime==1.29.0`; `warm --status` reports
    `requested_provider: CPUExecutionProvider`,
    `model: .../kokoro-v1.0.int8.onnx`. `say --no-play` reports
    `warm_chunks: 1`; playback through Windows `SoundPlayer` exits 0 (audibility
    was not independently verified).
- Product/failure behavior verified:
  - An explicit GPU request against a running CPU worker fails with
    `TTS worker does not match the requested provider/model...` and exits 1; it
    never speaks with CPU.
  - `warm --restart --kind tts` with `migraphx` exits 1 and its error now
    includes the GPU-crash driver hint; `warm --status` leaves `tts: null`.
  - `warm --start/--restart` returns a nonzero exit code when any worker fails
    (new regression test).
  - Worker lifecycle still behaves: a worker started with
    `warm --start --kind tts --idle-seconds 3` exited on its own, after which
    `warm --status` reported `tts: null` and no `tts_worker.py` process remained.
    Two concurrent `warm --start` calls produced exactly one worker (the second
    reported `already running`).
  - `say --voice velvet --no-play` returned `warm_chunks: 1`, so local voice
    selection still works after the interpreter upgrade. TUI-level read-aloud,
    mute/resume, and a fresh-TUI restart were not re-run this session; the plugin
    code for those paths is unchanged, and earlier evidence is in
    `docs/TESTING.md`.
- A pre-GPU package freeze was captured at
  `/tmp/opencode/tts-venv-before-gpu.txt`. It is temporary: capture a new
  `uv pip freeze` before any retry, since `/tmp` may be cleared.
- Dictation remains intact: the short fixture returns
  `Turn on the living room lights.` (confidence 0.9322); a 37 s fixture returns
  `chunks: 2`; a corrupt WAV returns a clear error and appends an `error` line to
  `~/.local/state/tui-voice/voice.log`. `devices` still lists the Focusrite
  Analogue 1 + 2 first.
- 15 focused standard-library tests pass; `py_compile` and `git diff --check`
  pass. GPU inference, GPU timings, and hardware acceptance remain **unverified**;
  the PR stays draft.

## 2026-11-12 EST — long dictation and error logging

- Turns are no longer capped by the ASR stack's 32 s limit. `voice_helper.py`
  splits longer recordings into chunks under 28 s, cuts at the quietest point near
  the boundary so a word is not split, transcribes each chunk (warm, then cold),
  and joins the text in order.
- A 45.5 s recording was verified with `"chunks": 2` and a valid transcript; the
  previous code raised `ValueError: Audio duration outside finite budget`.
- Added a local JSON-lines log at `~/.local/state/tui-voice/voice.log`
  (`TUI_VOICE_LOG_DIR` override, 1 MB roll). The helper logs recordings,
  transcripts, worker-start failures, chunk failures, and full tracebacks; the
  plugin logs helper timeouts, spawn/exit failures, dictation, read-aloud,
  microphone selection, and microphone-test errors.
- Cached one cold `WebVoice` so chunked cold transcription does not rebuild the
  stack per chunk.
- Verified: a corrupt WAV returns a clear error and appends an error line; a valid
  2 s fixture logs `transcribed` with `chunks: 1`.

## 2026-11-12 EST — home/slash-new dictation and press-to-stop

- Pressing the mic from the home screen or after `/new` now creates a session,
  navigates to it, and starts recording. The old "Open a chat session first."
  refusal is gone.
- A second press while listening sends `SIGUSR1` to the helper. ffmpeg finalizes
  the WAV, the original flow transcribes everything recorded up to that point, and
  the draft is inserted normally. It no longer kills the helper and drops audio.
- Verified from home and `/new`: the first press opens a session and starts
  `voice_helper.py record --seconds 60 --silence 1.5`; a manual `SIGUSR1` stop
  returns a valid WAV JSON result.

## 2026-11-11 EST — dictation no longer cuts off mid-speech

- Raised the normal pause threshold from 0.4 s to **1.5 s** and the hard maximum
  from 4 s to **60 s**. The maximum is now a safety stop only; normal turns still
  end on a pause.
- Existing stored settings below 15 s / 0.8 s are migrated automatically on
  plugin setup, so the old 5 s cutoff does not persist.
- Raised the plugin record timeout from 45 s to 120 s so the helper cannot kill
  a long turn before the 60 s hard stop.
- Settings choices now expose 0.8–2.5 s pause and 15–90 s maximum.
- Verified in a fresh TUI: record runs with `--seconds 60 --silence 1.5`, and the
  settings dialog shows `1.5 s` / `60 s`.

## 2026-11-11 EST — compact footer panel

- Replaced the two separated footer buttons with one compact rounded panel that
  stays in the existing **one-row** footer: half-cell rounded caps, the status
  circle + studio microphone `🎙`, a recessed `│` divider, then the speaker.
- Kept the studio microphone (the handheld `🎤` read as a flashlight) and used
  the text-presentation form so it fits the one-row line. The status circle sits
  directly against the microphone; one cell is reserved after the microphone so
  the divider cannot clip it. The half-cell caps provide the end gutters.
- Explicitly rejected a three-row rounded border: the footer bar must not grow.
- State styling is the status circle only: blue `○` idle, amber `●` listening,
  cyan `◐` transcribing, red `✕` error. No tinted block.
- The panel hides while the settings dialog is open, returning an empty one-row
  spacer so the footer does not jump when the dialog closes.
- Verified in a fresh TUI at 80, 100, and 140 columns: `▐○🎙 │🔊▌`,
  `▐●🎙 │🔊▌`, and `▐○🎙 │🔇▌` keep the same columns and the footer stays
  one row.

## 2026-11-11 EST — persistent warm ASR and TTS workers

- Added `tts_worker.py`: one Kokoro `v1.0.int8` ONNX session stays loaded and
  serves bounded text chunks over a uid-owned AF_UNIX socket. It has
  `--start/--status/--stop/--run`, a 30-minute idle exit, and a threaded request
  loop so `status` answers even while a chunk is synthesizing.
- `voice_helper.py transcribe` now asks the existing warm Whisper worker first;
  `say` asks the warm TTS worker for each chunk. Any error or missing worker falls
  through to the unchanged cold service path.
- Added `voice_helper.py warm --start|--status|--stop [--kind asr|tts|both]`.
  Starts are serialized with a lock file, so a plugin reload cannot race a busy
  worker. The plugin prewarms at setup and before each dictation/read-aloud; the
  workers survive TUI restarts.
- Measured with the CPU-only worker configuration at that time:
  - Warm ASR fixture: ~0.6 s total helper run (cold ~1.5 s), same
    transcript/confidence.
  - Warm TTS short sentence: ~1.1 s (cold ~3.2 s); 8 CPU threads and a disabled
    ORT CPU arena keep it fast without retaining memory across turns.
  - Mute killed the active `say`; unmute started a new helper with
    `--start-chunk` and the warm worker request count increased.
- Historical GPU assessment (corrected 2026-11-12): the worker was hard-coded to
  `CPUExecutionProvider`. Missing `/dev/dri`, `/dev/kfd`, CUDA, or `nvidia-smi`
  did not establish that the Windows host's AMD RX 7900 XT was unusable in WSL.
  AMD's WSL compute interface uses `/dev/dxg`; see the GPU entry below.

## 2026-11-12 UTC — standalone plugin, native settings, footer button

- Owner keeps the plugin in the standalone repository `~/repos/tui-voice` and
  asked for global loading. `~/.config/opencode/cli.json`
  now contains `/home/jdoe/repos/tui-voice`; the old plugin directory was
  removed. `opencode plugin list` reports the new path. Load was verified from
  `/home/jdoe`, outside the repository.
- The voice button is back in the **prompt footer** after the owner explicitly
  rejected moving it. It uses mouse-down/up with a debounce, is focusable, and
  keeps `Ctrl+Alt+V`, `F9`, and `/dictate` as keyboard paths. A fresh TUI from
  outside the repo showed the microphone icon and `Ctrl+Alt+V` changed it to the Listening state.
- `Ctrl+Alt+S` opens a **centered, native-sized (`large`) OpenCode dialog** using
  `theme.surface("dialog")`, dialog border/background, and native
  `background.action.primary.focused` / `text.action.primary.focused` selected-row
  colors. It is no longer a full-screen plugin route.
- Settings cover pause duration, maximum turn, input device, silence threshold,
  input gain, microphone test, read-aloud On/Off, read-aloud voice, and reset.
  Read-aloud defaults On; voices are Heart, Velvet, English Rose, Dora.
- Added a footer 🔊/🔇 speaker icon next to Voice, with `Ctrl+Alt+M`
  and `F10` bindings. It toggles the read-aloud setting and terminates the active
  `say` helper process; the settings row stays in sync. Muting records the current
  speech chunk and unmuting resumes via `say --start-chunk`; verified with the
  **Test read-aloud** sample (process stopped, then restarted on unmute).
- Dictation no longer refuses while a reply is running. It records and transcribes
  immediately, then queues the draft until the message box returns and inserts it.
  `session.text.ended` drives read-aloud for completed assistant text in the
  current session.
- Verified evidence:
  - Fixture transcript `Turn on the living room lights.` inserted into the message
    box without sending.
  - `voice_helper.py say --text "read aloud final check." --voice heart` was
    spawned for a disposable session reply.
  - Settings dialog opened, values changed with arrows, read-aloud toggled
    On/Off, `Test microphone` reported `Input level 87 · quiet · peak 1724`.
  - Silence auto-stop was tested with a synthetic recording; it stopped after the
    speech segment rather than waiting for the full limit.
  - `voice_helper.py devices` returns Focusrite Analogue 1 + 2 before the virtual
    Steam microphone; the Steam input is silent.

## Open work / limits

- Mouse-click activation of the footer button is not separately automated. The
  keyboard paths are the guaranteed acceptance path; the button now accepts both
  mouse down and up with a debounce.
- Physical speech clarity, missing words, room noise, and perceived latency were
  not physically qualified. Use **Input gain**, **Silence threshold**, and **Test
  microphone**; 6–12 dB gain may help a quiet Focusrite input.
- AMD GPU TTS is opt-in through MIGraphX in the existing WSL worker. The owner's
  Windows driver, WSL ROCm installation, and actual RX 7900 XT inference remain
  unverified. A Windows-side DirectML helper is not required by this path.
- Dictation during a running reply is implemented and code-reviewed, but a full
  physically spoken queue test during a live model turn was not repeated.
- Read-aloud and dictation can overlap if the user starts speaking during playback;
  headphones are recommended.
- Focused standard-library regression tests cover provider selection, model
  integrity, GPU fallback refusal, and singleton startup. Hardware and fresh-TUI
  verification still require the owner's environment.
- The settings dialog is custom JSX. Host dialog sizing/theming can change between
  OpenCode releases.
- The plugin provisions its own speech stack (`setup_stack.py`); use
  `TUI_VOICE_SERVICE` and `TUI_VOICE_PYTHON` to point it at a different one.
- Settings values may still reflect manual tuning from acceptance (for example,
  0.5 s / 5 s). **Reset to defaults** restores 1.5 s / 60 s / −35 dB / 0 dB /
  read-aloud On / Heart.

## Preservation

- No cloud STT/TTS, no audio upload, and no public upload of audio. Live
  Conversation may send finalized text turns to the model selected in OpenCode
  (local or cloud); the TUI says so when it is remote.
- No TV, ADB, or Control Center management was added.
- Temporary capture files are deleted after transcription.
- Git repository initialized locally with commits; no remote configured/pushed.

## 2026-11-12 EST — optional AMD GPU TTS

- Added explicit CPU/MIGraphX provider selection to the existing local Kokoro
  ONNX worker. CPU stays the default. GPU mode defaults to the FP32
  `kokoro-v1.0.onnx`; selected models and voices must be pinned in the external
  `neural-models.json`, and all existing manifest hashes remain enforced.
- GPU selection fails clearly if the AMD provider cannot load or an old CPU
  worker is still active. The helper does not substitute cold CPU TTS when GPU
  was explicitly requested. Restart with `warm --restart --kind tts` after
  configuration changes. Initial GPU compilation can take up to 300 seconds;
  use `tts_worker.py --run` to see startup errors in the foreground.
- `tts_worker.py --check` synthesizes a fixed phrase twice and reports session
  providers, per-provider executed-node counts/times, and synthesis timing. A
  GPU request fails the check if no GPU nodes execute. No playback or user
  recording is needed for that diagnostic.
- The actual worker holds a lock before model loading and throughout its
  lifetime, so muting/retrying during GPU compilation cannot load a second model
  on the same socket. Initialization errors are appended to the private
  `tts-startup.log` beside that socket.
- Validation here: 13 focused standard-library tests, Python syntax checks,
  and a source review. No ROCm runtime, Kokoro model, Windows audio device, or
  RX 7900 XT is connected to this development environment.
- [AMD setup and validation](docs/AMD_GPU.md) documents matching runtime routes,
  FP32 model preparation, the WSL `/dev/dxg` check, activation, and CPU rollback.
- **Hardware verification pending:** these changes do not establish that the
  owner's installed driver/runtime can run Kokoro or that GPU inference is faster.
  Run the documented check and normal read-aloud on the RX 7900 XT before marking
  GPU support verified. Whisper and the TUI controls retain their existing paths.
