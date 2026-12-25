---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-draft-entry","title":"Draft entry tab","kind":"tested-lesson","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice","dictation","tabs","home"],"sources":["gui/init.js","gui/document.mjs","tests/desktop_overlay.test.mjs","native/voice-host.test.ts","docs/planning/evidence/rust-pwa/entry.log"],"origin":"tested-lesson","claims":[{"id":"home-new-have-no-routed-session","type":"observation","scope":"Desktop home and New tab","evidence":["gui/init.js","docs/planning/evidence/rust-pwa/entry.log"]},{"id":"activation-opens-its-own-session","type":"tested-lesson","scope":"Desktop draft entry","evidence":["gui/init.js","tests/desktop_overlay.test.mjs","docs/planning/evidence/rust-pwa/entry.log"]},{"id":"ready-gates-on-exact-tab-trusted-idle","type":"tested-lesson","scope":"Desktop draft entry","evidence":["gui/init.js","gui/document.mjs","tests/desktop_overlay.test.mjs"]},{"id":"native-proof-is-command-dictation","type":"tested-lesson","scope":"Native Desktop entry probe","evidence":["native/voice-host.test.ts","docs/planning/evidence/rust-pwa/entry.log"]}]}
---

# Voice draft entry opens its own local session, then waits for that exact tab and a trusted idle document

On Desktop, home and a fresh New tab have no routed session
(`home:false:...`, `new:false:...` in `entry.log`), so draft entry cannot be
keyed to one. `activateDraft` owns that transition for an explicit activation
(the dictate command, the toolbar or the Live shortcut): it posts a local
`/api/session` with the composer's directory, opens the returned session in a
tab, and starts capture only after the app has entered it.

The ready loop (80 tries, 100 ms apart) accepts only the exact tab it opened:
the routed chat is that new local session in the same directory, the active tab
is the opened target carrying that session id, and the composer is delivering,
not composing, in the same directory. The capture document must also be trusted
(`about:srcdoc`, state ready) and report phase `idle`; Live additionally needs
`canLive` and a committed model selection. `gui/document.mjs` answers a `ready`
control with its phase, so the loop can probe a document that has not reported
yet. Existing composer text is kept and the dictation is appended to it.

Native proof is command dictation: the entry probe runs `tui-voice.dictate` on
home and again on a new tab, with no model replies and no Live, so the logged
keybinds are only a listing and a physical chord press or a Live run is not
proof. `entry.log` records `draft:true:true` after each run (a routed session,
and the composer holding the dictated phrase), start/finish pairs, four empty
histories and inboxes, 11 pass and the typecheck exit 0.
