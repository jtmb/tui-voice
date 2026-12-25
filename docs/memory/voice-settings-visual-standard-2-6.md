---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-settings-visual-standard-2-6","title":"Kanban settings","kind":"decision","updated":"2026-12-21","verified":"2026-12-21","tags":["voice","desktop","settings","visual-standard","kanban","ui"],"sources":["gui/init.js","tests/settings_page_look.test.mjs","tests/settings-appearance.mjs","tests/desktop_overlay.test.mjs","docs/DESKTOP-CONTROLS.md"],"origin":"user-instruction","claims":[{"id":"voice-settings-kanban-standard","type":"decision","scope":"Desktop 2.6 Voice Settings page","evidence":["gui/init.js","tests/settings_page_look.test.mjs","docs/DESKTOP-CONTROLS.md"]},{"id":"voice-settings-sections-and-buttons","type":"decision","scope":"Desktop 2.6 Voice Settings page","evidence":["gui/init.js","tests/settings_page_look.test.mjs"]},{"id":"voice-settings-no-unpressable-end-live","type":"decision","scope":"Desktop 2.6 Voice Settings page","evidence":["gui/init.js","tests/settings_page_look.test.mjs","tests/desktop_overlay.test.mjs"]},{"id":"voice-settings-clone-recording-tui-only","type":"observation","scope":"Clone recording entry points","evidence":["gui/init.js","src/settings_tabs.ts"]},{"id":"voice-settings-appearance-rendered","type":"observation","scope":"Desktop 2.6.6 off-screen render","evidence":["tests/settings-appearance.mjs"]}]}
---

# Desktop 2.6 Voice Settings follows the Kanban visual standard

The Desktop 2.6 Voice Settings page (`gui/init.js`, the `AddSettingsPage("voice")` render) follows the Kanban visual standard, the monorepo root note `docs/memory/plugin-visual-standard-kanban.md`.

- Sections are titled `settingsList` groups, in order: Getting started (first visit only), Read aloud, Speech models, Live conversation, Shortcuts. No section is called "Voice".
- Buttons are `neutral`, never `ghost`. Exactly one `contrast` button: Continue during the guide, Preview otherwise. Delete clone is `danger`.
- No row repeats its section title or only its button: "Free memory now" with an "Unload now" button, and shortcut rows without a "shortcut" suffix.
- End Live is drawn only while Live is on; a disabled button that can never be pressed is not shown.
- The empty clone state says that clones recorded in the terminal Voice settings appear there. Clone recording is TUI-only (`src/settings_tabs.ts`).
- Owner rules in `rules.md` are unchanged: orb-only Live surface, no side panel, and nothing on the page starts capture or preview without a press.

Why: the owner's 2026-12-21 request that ported plugins match Kanban. The old page had 13+ flat rows, ghost buttons and an always-disabled End Live.

Verification:

- `tests/settings_page_look.test.mjs` (2 tests) pins the sections, the contrast button, no ghost buttons, no repeats and no End Live while Live is off.
- End Live is drawn only while Live is on. `tests/desktop_overlay.test.mjs` ('Voice Settings draws End Live only while Live is on, and pressing it ends Live') starts Live through the window messages and presses it. The harness `live` state captures it with a stand-in Live entry, because the real entry is owned by an embed that cannot run off-screen (reviewer round 2).
- `tests/settings-appearance.mjs` renders 10 states x 2 themes off-screen on Desktop 2.6.6; the visual review evidence is the monorepo root's `docs/planning/evidence/vf-12-5-remaining-2-6-20261218/visual-standard/voice/review.md`.
- `npm run check` passes Node and Python. The Rust stage cannot run on this machine (no cargo); that is a stated limit, and the change touches no Rust.
