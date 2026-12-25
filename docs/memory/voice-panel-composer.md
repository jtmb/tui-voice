---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-panel-composer","title":"Target the native composer","kind":"decision","updated":"2026-12-19","verified":"2026-12-19","tags":["desktop","voice"],"sources":["docs/PANEL-COMPOSER.md","gui/init.js","tests/desktop_overlay.test.mjs","docs/DESKTOP-CONTROLS.md","docs/planning/evidence/rust-pwa/caret.log","docs/planning/evidence/rust-pwa/caret-review.md"],"claims":[{"id":"panel-composer-route","type":"decision","status":"active","evidence":["docs/PANEL-COMPOSER.md"]},{"id":"voice-draft-caret","type":"tested-lesson","status":"active","evidence":["gui/init.js","tests/desktop_overlay.test.mjs","docs/DESKTOP-CONTROLS.md","docs/planning/evidence/rust-pwa/caret.log","docs/planning/evidence/rust-pwa/caret-review.md"]}]}
---

# Desktop dictation targets the routed native composer

The current Desktop build has one editor, not a panel draft. Keep completed words in the window until the original local session and
directory are active and the composer is editable. Desktop 2.6.3 reports
Active behind Settings but drops SetText there. Wait for Delivery to
return a mode, then append to the latest draft without submitting.
The delayed chat-switch and Settings tests preserved edits and left
both histories and inboxes empty. SetText has no acknowledgement.

SetText replaces the text and moves the caret to the end. Read the current UTF-16 range at delivery and restore a mid-draft caret or selection after the write on hosts offering the selection API. An end caret follows the appended words. The host returns sorted offsets only. Two simulated editing cases failed before restoration; all three passed after it.
