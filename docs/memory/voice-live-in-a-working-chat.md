---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-live-in-a-working-chat","title":"Live starts and speaks in a working chat","kind":"tested-lesson","updated":"2026-12-23","verified":"2026-12-23","tags":["voice","desktop","live","defect","steer"],"sources":["src/native_live_ctx.ts","src/desktop_channel.ts","src/native_draft.ts","opencode_live.ts","gui/init.js","tests/desktop_plugin.test.mjs","tests/desktop_helper_capture.test.mjs","docs/ARCHITECTURE.md"],"origin":"tested-lesson","claims":[{"id":"busy-chat-is-allowed","type":"tested-lesson","status":"active","scope":"Desktop Live through the plugin context","evidence":["src/native_live_ctx.ts","opencode_live.ts","tests/desktop_plugin.test.mjs"]},{"id":"unread-turn-is-woken-once-with-its-own-id","type":"tested-lesson","status":"active","scope":"Desktop Live through the plugin context","evidence":["src/native_live_ctx.ts","tests/desktop_plugin.test.mjs"]},{"id":"every-refusal-carries-its-reason","type":"decision","status":"active","scope":"Voice window and server half","evidence":["src/desktop_channel.ts","gui/init.js","tests/desktop_helper_capture.test.mjs"]}]}
---

# Live starts and speaks in a working chat

Cause of "Live doesn't work" (2026-12-23): the plugin half refused every chat whose agent was working, with an empty 409, so the button seemed dead in exactly the chats the owner uses. The window also returned silently in several other cases.

Live now starts while the agent works. A finished turn goes out at once with `delivery: "steer"` and `resume: false`. If the running reply succeeds without reading it, the exact same message ID is sent once more with `resume: true`; for a known ID the server returns the first message, waiting or read, and only wakes the chat (OpenCode 2.6.6 source, `packages/core/src/session/session.ts`, and its own test), so nothing doubles. After a Stop that Live has heard of, nothing is woken. Only a state that cannot be read refuses.

A refusal is a `LiveAdapterError` in plain words, any other start failure one fixed sentence. It travels as `reason` in the 409, listen and cancel answers to the window. No press may end without an answer. Live never switches the model.

This replaces "requires idle status" for the plugin context only. The source-build transport `src/native_live.ts` keeps its idle rule.