# Desktop Voice dictation

## Who records (since 2026-12-22)

On OpenCode Desktop 2.6 the **local helper** (`voice_helper.py`) records
the microphone, not the page. Desktop 2.6 draws a plugin page on
`about:blank`. The browser engine gives such a page no microphone at all:
`isSecureContext` is false and `navigator.mediaDevices` does not exist.
Until this date the page was asked to record, so no press could work.

- The server half's `status` answers `capture: "helper"`. The window then
  sends `start` or `live` with `capture: "helper"` and polls `listen`
  about five times a second. `listen` answers whether the microphone is
  open, how loud it is (for the orb) and whether the capture ended and why.
  It never returns a device name or recognized words.
- `src/helper_pipe.ts` runs `dictate` or `listen --fast-preview` with
  `--levels`. The server ends a capture that nobody polled for 15 seconds.
- The page only draws the orb and plays the Live tones. A page that hangs or
  restarts costs the drawing, never the call, and it is redrawn.
- While dictation runs, a line above the message box says "Starting the
  microphone", "Recording. Press the microphone again to finish." or
  "Writing your words". The button itself looks the same as before.
- A press that cannot start always answers with "Voice could not start" and
  the reason.
- The helper has no echo cancellation. Use headphones for Live.
- No origin, token or permission check was loosened. A host that does not
  report `capture` still uses the page path described below.

## The page path (hosts without the helper answer)

The 2.6 window plugin owns the run handle. The embedded document can
request start, ordered PCM frames, finish or cancel. It never receives
server credentials or the private run handle. The window accepts messages
only from its active, ready `about:srcdoc` embed on a local writable
connection. It targets the local server explicitly. Closing the embedded document
cancels the run, including one that finishes opening after close.

OpenCode loads the server plugin once per location, but the channel, its
capture and playback are one shared runtime for the whole server process.
Each plugin instance holds it (`holdDesktopRuntime`), and the runtime closes
only when the last instance lets go, as the auth broker beside it already
did. OpenCode closes locations on its own: an idle project, or a change to
any watched plugin file, which rebuilds the locations one after another.
Before card `my51zxdy-1s-cfc9ru`, every instance released the runtime when
its location closed, so editing any plugin's source, or closing an
unrelated project, stopped a dictation in progress with "Check local speech
and the chat before retrying".

When every location closes, location reload waits for capture and playback
to close, including any close already underway. An expired capture grant cannot send more audio.
Its private cleanup handle can still wait for that worker to exit, never
cancel a newer worker. If cleanup fails, requests receive 503 until a
later reload confirms cleanup. That retry does not replay speech or
restore a previous key. A worker whose exit remains uncertain keeps its
reservation.

Desktop Live mute closes the local track, discards waiting frames and
waits for any write already in flight before releasing the worker.
The original window retains the private call key and checks in every
four seconds while muted. A missing check-in expires the muted call
after 15 seconds. This does not extend the grant's lifetime. Unmute
opens a new worker with the same run and the next turn number; old
callbacks are detached. Only the local document can request a device.

When you end Live, the server waits for any pending withdrawal to settle.
It returns known unsent words, including unfinished speech from before a
mute, only to the authenticated window that closed the call. That window
appends them to the original chat's editable draft, waiting if another
chat is open. It never retries the request or sends the draft. A lost
connection or closing the window can prevent recovery.

Recovery uses speech turn numbers, not the order in which cancellation
finishes. If the model may have received a request, Voice withholds those
words and warns you to check the original chat before trying again.
Later speech known not to have been sent can still return to the draft.

The optional native listener handles POST `/api/voice-desktop` using
OpenCode's native authorization. Browser-origin and paired-session
requests do not qualify. The server accepts no device selector, helper
path, arbitrary command or prompt. Capture occurs in the document after
the user clicks Dictate. It uses the same compiled encoder, capture
queue, Rust filter, local speech helper and draft registry as the web
app. The host must supply the Voice factory at startup; a stock native
server does not have this route. On stock Desktop 2.6 the Psychoscript window instead calls the plugin
server half's `tui-voice.desktop` RPC (`request` / `status`), which carries
the same JSON body and returns a `{status, body}` envelope. The server half
requires a per-process token issued only by a loopback-only broker
(`src/desktop_auth.ts`) before accepting a channel request, because plugin
RPC is reachable by any authenticated API caller; the window fetches that
token through `Http.FetchAsync` and the broker refuses browser-origin
requests. If the RPC route is absent (the native source build), the window
falls back to `POST /api/voice-desktop`. The plugin server context on 2.6.5
lacks `session.active`, `session.inbox` and `session.message`, so Live
confirms idle from the session's `time.busy`/`time.idle` markers and event
delivery drives completion, while pending cancellation and history
confirmation degrade to `"unknown"`; the window can warn to check the
original chat rather than confirm.

`tools/panel_document.mjs` uses a simulated device and Desktop services
against a real isolated native server. It does not establish whether a
packaged Desktop build exposes `about:srcdoc`, supports microphone access
inside the embed, or forwards the required requests. Do not loosen the
origin checks to accommodate an unverified host.

Desktop v2.6.3 `embeds/machine/validation.rs` assigns inline HTML the
display URL `about:srcdoc`. The underlying browser tab uses `about:blank`,
but the state machine retains the display URL. The original stand-in
confused the two. The panel smoke test rejects a plain blank page.

The Desktop encoder groups 100 ms (1,600 samples) per request. With
20 ms requests, the real window bridge fell behind the simulated live
input and cancelled before finishing. Keep the ten-packet queue bounded,
drain the final partial packet and never retry audio. Web capture still
uses 20 ms. The `desktop_batches_without_losing_tail` Rust test checks
two full frames followed by a 10 ms tail.

The Windows launch-and-click fixture is retired. Run `npm run check` for
local channel coverage. The synthetic device and timed clicks were test
inputs, not product behavior. Never ship them. Use only [minimized window
capture](TESTING.md#minimized-desktop-tests-only) for an already running
isolated instance. Local checks do not prove physical microphone permission.
