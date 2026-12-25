---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"desktop-window-build-contract","title":"2.5 build contract","tags":["voice","desktop","build","updater"],"kind":"lesson","updated":"2026-12-21","verified":"2026-12-21","sources":["gui/init.js","gui/plugin.toml","tools/install_desktop_release.py","docs/TESTING.md","HANDOFF.md"],"origin":"tested-lesson","claims":[{"id":"no-build-contract-on-2-6","type":"observation","evidence":["gui/init.js","gui/plugin.toml","docs/TESTING.md"]}]}
---
# The legacy Desktop window build contract was removed with the 2.5 bundle

The Desktop 2.6 window (`gui/init.js`, manifest `gui/plugin.toml`) provides no
`tui-voice.build` contract. The 2.5 window provided
`Contract.define("tui-voice.build")` with `{ build }`, stamped into the bundle
by the Vite plugin `tools/gui-build-stamp.mjs`, and the Veyra updater compared
that report with the bundle in Git.

That bundle, its stamp, the Solid renderer sources (`src/gui.tsx`,
`src/gui_renderer.tsx`, `src/voice_library.tsx`) and their tests were removed
on 2026-12-21 (card 12.5, DoD 1), and no 2.5 rollback copy remains. The 2.6
release is installed from a pinned release whose `receipt.sha256` covers
`release.json` and every file hash
(`tools/install_desktop_release.py`), so verify that receipt instead of a
window build report.

If a build report is added again, keep the provider optional and window-only:
a host without `Contract` or `ctx.provide`, or one that refuses the token,
must load the voice surface unchanged.

Evidence: `gui/init.js`; `gui/plugin.toml`; `tools/install_desktop_release.py`;
`docs/TESTING.md` (the legacy build section); `HANDOFF.md`.
