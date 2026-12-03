# Voice failure points, 2026-11-28

Scope: what the recorded checks prove, where this code can fail, and what this lane cannot see. No fix is made here; section 5 only gives an order.

## 1. Proven, and on what

All six rest on the 2026-11-28 handoff record (`HANDOFF.md:5-19`); the bundle facts were re-measured in this checkout today.
- Voice Node suite over 25 files: 394 tests, 393 passed, 0 failed, 1 skipped, exit 0.
- The skipped case alone with `VOICE_DESKTOP_SOURCE_PROBE=1`: 1 of 1, exit 0.
- Voice Python `unittest discover`: 319 run, 10 skipped, exit 0.
- Scheduled offline: 67 passed, 305 assertions, 4 files, exit 0; its `bun run typecheck` exit 0.
- Strict TypeScript 5.9.3 over 50 `.ts` files, and the Desktop Solid JSX graph: exit 0, no diagnostics.
- Installed bundle `dist/gui-experimental.cjs`: 117,986 bytes, SHA-256 `63388e2e7e9e2a282a4523a2aa5d8861bcbcb368d6de1eeb4264852394cc2e2d`.

## 2. Failure points in your own code

Worst first.

1. The manual marker filter guesses from text shape. `src/live_dictation.ts:131` accepts over-removal on purpose (`:75`), so a short aside such as "(version two)" disappears (`tests/live_dictation.test.ts:399`). A group the classifier reads as written code is opaque (`:183`), and the span skip at `:210-217` never visits a label inside it, so that label stays in the message box.
2. Live and manual use different matchers. Live runs a flat bracket regex plus `knownMarkerText` (`src/live_dictation.ts:350-351`); manual runs the structural scan. The same phrase can be removed on one path and kept on the other.
3. Only the settings page names the running build. `src/voice_library.tsx:7-8` reads the injected stamp and `:357` prints "Desktop build …". A screenshot of that line is the only way a user can identify the loaded bundle.
4. A queued final is pinned to one screen, visit and composer (`src/gui_renderer.tsx:684-689`). The composer has no editor ID. If the host swaps the editor behind the same three identities, the check passes and the final is dropped with "The original draft changed. The final was not inserted." (`:725-730`).
5. Capture teardown fails closed. If the old helper cannot be confirmed closed, the next dictation is refused (`src/main.ts:278`, `:538-546`) with "The previous microphone helper did not close. Close it in your system process manager, then retry Voice." (`:65`).
6. Build output follows an environment variable. `vite.config.ts:13-14` hands `TUI_VOICE_BUILD_DIR` to the SDK's `outFile`, and no `build.outDir` is set, so a caller's own output directory cannot move the file. `tools/artifact_env.py:329` points that variable at a shared build folder; a candidate that had passed its suite was overwritten there by a later build (recorded 2026-11-27).

## 3. Failure points outside your control

- Host keybinds are read-only: `src/keybinds.ts:4-5` notes there is no setter, and `:722-729` says there is no live enumeration, so the conflict table is an advisory snapshot and a user's own overrides are invisible.
- The host offers no range-replace on the composer (`src/live_dictation.ts:526-530`; `src/gui_renderer.tsx:702-705`). Any phrase correction replaces the whole text, which can drop mention chips and the caret.
- Sibling plugins can take the same chord. Voice moved its Desktop read-last default to `mod+alt+shift+u` (`src/keybinds.ts:108`) to leave Swarm's `mod+shift+u` alone, but chords a user already saved are not migrated (`docs/memory/desktop-read-last-reply-shortcut-default.md:7-12`).
- Ambient build routing. `TUI_VOICE_BUILD_DIR` decides which bundle `tests/desktop_speech.test.mjs:11-14`, `tests/gui_dictation_bundle.test.mjs:12-17` and `tests/read_aloud_sync.test.mjs:15-17` load, so a stale value silently changes the input under test.
- Permissions: this lane may create exactly one file, this one. The wider refusals are recorded in this workstream's own delegate reports (2026-11-27 and 2026-11-28), and they are why work was rerouted: a draft note at the repository-root `artifacts/temp/` was refused with `Permission denied: edit`, so the note was drafted inside the component before the reviewed memory write could run; the repository-root `docs/planning/operations/` path was refused with `Permission denied: edit` for a run sheet, which was then written under the component's own planning directory; the installed bundle `plugins/tui-voice-gui/dist/gui-experimental.cjs` could not be edited by the lane that runs builds, so the install was performed by the lane that owns `plugins/**`; and a window screenshot could not be written by the two lanes asked, because a hand file write is outside their role boundaries. These cost time, and in the build case an artifact was replaced during a routed step. They are observed in the delegate reports, not repository records.
- Framework: `.opencode/framework.json` does exist at the workspace root, and it deliberately records no lane test command and no repository verify command: lanes `plugins`, `scripts` and `skills` each carry `"test": null`, the top level carries `"verify": null`, and `needs` names exactly those five gaps (`lane.plugins.test`, `lane.scripts.test`, `lane.skills.test`, `test`, `verify`), each carrying a reason that no such command was detected. A lane that follows the manifest reports "not detected" rather than running a canonical check, so every test result quoted here comes from a command this workstream chose.
- Dirty checkout: the tracked bundle is modified. On disk it is 117,986 bytes; in `HEAD` (the last commit) the copy is 42,886 bytes. `git status --porcelain` from the workspace root listed 643 entries. The shipped artifact matches no commit, so any claim about "the build" is anchored to bytes and a hash, not to a revision. Hundreds of unrelated entries sit in the same tree, and a delivery commit here would need a scoped, deliberate staging decision.

## 4. Claims you cannot prove today

Each line names the one check that would close it.
- Native dictation into the app: one owner-approved turn with the real microphone in a fresh Desktop window.
- Read-aloud audio: one approved reply played through the real output device.
- In-app keybind dispatch and conflict warnings: press each Voice chord in the running app and watch the action fire.
- Any assisted-Desktop run: one authorized session that loads the installed bundle.
- The microphone: `voice_helper.py devices`, then one recorded phrase on the owner's hardware.
- W3 persistence across restarts: set read-aloud Off, restart the app, read the setting back.
- Scheduled-panel behaviour: open the panel once and watch it update on a real scheduled run.
- Installed terminal-interface smoke: launch the TUI from its installed path and use the footer once.
- The Unix pass: run the Python and Node suites on WSL2 or Linux against this revision.
- The delivery commit: a scoped stage and commit of the intended files, then the recorded check on that commit.

## 5. The first three things I would fix, in order

1. Anchor the shipped bundle to a commit, or stop shipping an uncommitted one. Until then no claim about the running app rests on a revision, and reviews compare hashes. Risk of not fixing: the artifact can be replaced again and no revision will show it.
2. Make build redirection refuse an accidental overwrite. A finished candidate was destroyed once already. Risk of not fixing: the next verified artifact vanishes the same way, after the tests that proved it.
3. Reduce the marker-filter guesswork and document the leak class honestly. Noise reaching the message box is the complaint that started this work. Risk of not fixing: users keep losing a legitimate short aside, and a label survives when an outer group reads as code.

None of this is a fix, a delivery, an acceptance result or a resume of the paused goal.
