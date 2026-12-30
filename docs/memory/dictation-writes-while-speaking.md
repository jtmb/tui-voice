---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"dictation-writes-while-speaking","title":"Dictation writes while speaking","tags":["voice","dictation","desktop","decision"],"kind":"decision","updated":"2026-12-24","verified":"2026-12-24","sources":["src/browser_conversation.ts","src/native_draft.ts","gui/composer-controls.js","tests/desktop_helper_capture.test.mjs"],"origin":"user-instruction","claims":[{"id":"dictated-words-appear-live","type":"decision","evidence":["src/browser_conversation.ts","src/native_draft.ts","gui/composer-controls.js","tests/desktop_helper_capture.test.mjs"]}]}
---

# The microphone writes into the message box while the person speaks

**Owner (2026-12-24):** pressing the microphone "doesn't write what you're saying in real time into the text box. The old plugin used to do this."

**Cause:** the helper sent the words about once a second, but `src/browser_conversation.ts` dropped every event except the final one, and the window's poll carried no words. This was lost when Voice moved to Desktop 2.6; no test covered words arriving before the end.

**Fix and rule:** the `listen` poll carries the current words. `dictationDraft` in `gui/composer-controls.js` writes them after the text already typed and corrects its own span in place. It never sends, and it keeps the user's edits. Any new route between helper and window must pass partial words, not only the final text.

**Limit:** after an edit in the middle of a phrase, a word the recognizer then corrects can appear once more.

Evidence: `tests/desktop_helper_capture.test.mjs`, `tools/helper_capture_smoke.mjs`.
A cleaned marker and a missing final both yielded empty text. Carry an explicit retraction flag only for the marker so the composer can remove its remaining suffix without losing edits.
