# Voice inside OpenCode Desktop

Design contract for `mxs8y363-0-vmnf48`; implementation status and live
verification are recorded in [CURRENT-WORK](CURRENT-WORK.md) and
[Native installation](NATIVE-INSTALL.md#opencode-desktop-265-plugin-current-stock-app).
Stock OpenCode Desktop 2.6.5 loads the plugin's Psychoscript GUI and
server RPC (`tui-voice.desktop`); the inline composer controls and
composer-anchored layout still need the companion host patch, and the
2.6.5 plugin server context does not expose `session.active`,
`session.inbox` or `session.message` (Live confirms idle from the
session's `time.busy`/`time.idle` markers; pending cancellation and history
confirmation return `"unknown"`).

The 2026-12-18 owner correction cancels mobile installation, pairing,
home/away testing and tunnel rollout. Older plans and evidence describing
those surfaces do not define the Desktop release.

1. This PC runs native OpenCode v2 and the existing speech engines.
2. Capture and speech playback stay on this PC.
   No cloud speech, audio to the chat model, saved calls or remote PC capture.
   Final text may reach the selected remote chat model.
3. Rust owns the browser interface and native bridge. Reuse the Python
   speech stack, TypeScript conversation core and required host adapters.
4. The original interface uses elapsed time and real connection/usage facts,
   not an invented quota. Use existing voices and OpenCode instructions;
   the reference images describe features, not artwork to redistribute.
5. The microphone stays beside one action in the composer. Send and
   Stop always replace the waveform, including during Live.
6. Desktop uses the existing chat, not a Voice side panel. Show the orb
   as an overlay only while Live is on. No buttons or strip below the
   chat bar. Preserve the chat layout, draft, shortcuts and native Settings.
   This 2026-12-18 owner correction supersedes the earlier panel decision.
   Match the supplied ChatGPT orb reference with flowing blue and white
   clouds, audio-responsive motion and a reduced-motion fallback.
   Center the small Live orb just above the composer. When Desktop loses
   focus, switch to a floating return, microphone, orb and speaker group
   for that same Live session. Restore the in-chat orb on focus return.
7. Only the local writable Desktop connection may use the Voice channel.
8. Only if the target release lacks suitable hosting, a narrow authenticated
   native OpenCode source extension for installed Voice assets is authorized.
   Preserve artifact sandboxing, request protections and existing permissions.
   This does not authorize publishing or overriding shared restart controls.

Live starts off. Manual dictation edits a draft, never sends. Suspension and
disconnect stop capture without replaying speech on reconnect. Offline cache
is limited to the versioned shell, never chats, recordings or credentials.
