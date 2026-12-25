---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-live-stream-ownership","title":"Live keeps its original tab's reply stream across chat navigation","kind":"tested-lesson","updated":"2026-12-18","verified":"2026-12-18","tags":["desktop","voice","live-conversation","speech"],"sources":["gui/init.js","src/desktop_channel.ts","tests/desktop_overlay.test.mjs","docs/DESKTOP-CONTROLS.md"],"origin":"tested-lesson","claims":[{"id":"live-stream-ownership","type":"tested-lesson","evidence":["gui/init.js","src/desktop_channel.ts","tests/desktop_overlay.test.mjs","docs/DESKTOP-CONTROLS.md"]},{"id":"stale-summary-discarded","type":"tested-lesson","evidence":["gui/init.js","src/desktop_channel.ts","tests/desktop_overlay.test.mjs"]},{"id":"synthetic-not-native-proof","type":"observation","evidence":["tests/desktop_overlay.test.mjs","docs/DESKTOP-CONTROLS.md"]}]}
---

# Live keeps its original tab's reply stream across chat navigation

A route change used to cancel Live even while the chat that started it stayed
open. Now the original local tab remains the owner: `ownerTab` identifies that
exact server/directory/session tab, `retained` accepts it while another chat is
routed, and `liveOwner` lets only that entry capture and speak. Switching chats
does not send cancel; closing or replacing the tab does.

Inside that ownership one reply claim covers the whole reply, including the gaps
between sentences. The claim is renewed every second and a reply ID is claimed
once, so a repeat or a second window cannot synthesize it. The shared
`speechText` formatter defines the settled prefix: only text beyond the recorded
prefix is appended, and a rewritten prefix stops playback instead of replaying.

A summary response is stale once its stream was interrupted or replaced;
`cursor !== stream` drops it unspoken. Interruption is reported on the next frame
and stops local audio, and a replaced tab cancels the owner.

Evidence is the synthetic Desktop host test `tests/desktop_overlay.test.mjs`
(2 of 2 passing) with the source above. This is synthetic host coverage, not
rebuilt-Desktop verification.
