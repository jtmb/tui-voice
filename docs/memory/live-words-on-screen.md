---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"live-words-on-screen","title":"Live words beside composer","tags":["voice","live-conversation","desktop","tui","captions","decision"],"kind":"decision","updated":"2026-12-24","verified":"2026-12-24","sources":["live_controller.ts","live_conversation.py","live_caption.ts","tests/live_caption.test.ts","tests/test_live_conversation.py","src/desktop_channel.ts","gui/init.js"],"origin":"user-instruction","claims":[{"id":"live-phrase-caption","type":"decision","evidence":["live_controller.ts","live_conversation.py","live_caption.ts","tests/live_caption.test.ts","src/desktop_channel.ts","gui/init.js"]}]}
---
# Live shows phrase-level speech beside the composer, never inside its text

**Owner request (2026-12-06):** show what is being said while the model is thinking - "the user needs to see that their message is being received".

**Cause and Desktop decision:** Live used to send a turn only after its final transcript, so nothing appeared while a reply ran. The Desktop fix shows one read-only controller view for the original chat and connection; it never writes Live words into the message box, and typing, Enter and edits stay independent.

**Owner decision update (2026-12-06):**
- Show recognized words phrase by phrase from Live's partial events, not speculative guesses. The TUI requests `--partials` only when the optional caption slot is registered, mounted for the current session and on that route; a host without or rejecting the slot keeps Live working without captions.
- In the TUI the caption mounts at `session.composer.top`, outside the editable prompt and separate from the footer, session-scoped and never on another route.
- The controller publishes one view with "saying", "queued" and "sending" status and removes words after model admission; if newer speech is held, only it remains. On Off or recovery the caption clears before unsent words return to the original draft.
- A helper that ends after showing words but before final text returns the last partial to the draft once (`captureClosed`).

**Owner decision (2026-12-24):** Live shows the words beside the blue bubble while the person is still speaking and then sends them by itself; the microphone writes them into the message box instead (see dictation-writes-while-speaking). On Desktop 2.6 no Live words appeared at all, because nothing listened to the controller's view: `src/desktop_channel.ts` now passes them to the window's poll and the overlay shows them.

**Lessons (Reviewer rounds):** a shared editable surface needs a host-owned span - the first version wrote into the user's box and guessed when the user had cleared it (host insertion is at the caret, a remounting composer reads empty, and Enter on a visible preview could send the words twice). And do not add speculative work to the serial shared worker: an interim "glimpse" held up finals, so keep phrase-level partials instead. Since 2026-12-24 the phrase still being spoken may be read early on Desktop, within the limits in desktop-live-preview-uses-quiet-cuts.

**Limits:** a host without the optional TUI slot runs Live without captions. The TUI behavior is source- and fixture-backed, not a runtime check; the upstream slot source establishes placement, not runtime behavior. An older Desktop main must be refreshed to the renderer's `liveSpeechProtocol`.

Evidence: `tests/live_caption.test.ts`, `tests/test_live_conversation.py`.
