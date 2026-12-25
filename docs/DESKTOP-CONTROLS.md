# Desktop Voice controls (2.6 development builds)

**Stock Desktop 2.6.5 activation (2026-12-20).** The installed plugin now
loads its Psychoscript window (`gui/plugin.toml`, `gui/init.js`) and server
half (`src/index.ts`, RPC `tui-voice.desktop`). In the stock 2.6.5 app the
Settings → Voice page, commands and shortcuts, message-menu actions and
the `window.overlay` contribution load. Channel requests use the RPC with a
loopback-issued per-process token; the window falls back to the native
`/api/voice-desktop` route in the source build. The inline composer microphone
and waveform buttons, the reserved Live space and composer-anchored orb
placement described below depend on `native/desktop-composer.patch`; a
stock build does not include that patch and uses shortcuts and Settings
instead. [Buttons in the message box](NATIVE-INSTALL.md#buttons-in-the-message-box-windows)
builds and installs a Desktop that has it. The stock plugin server context also lacks `session.active`,
`session.inbox` and `session.message`; Live reads whether the chat is working
from the session's `time.busy`/`time.idle` markers, while pending cancellation and history
confirmation return `"unknown"` and can warn to check the original chat.
Physical audio and end-to-end Live remain unverified on stock 2.6.5.
See [Desktop 2.6.5 plugin installation](NATIVE-INSTALL.md#opencode-desktop-265-plugin-current-stock-app).

Stay in the current chat. There is no Voice side panel or button row
below the composer. Ctrl+Alt+V toggles manual dictation. Ctrl+Alt+L
toggles Live. The animated blue-white orb belongs only to active Live.

### What the two buttons show

| State | Microphone | Blue button |
| --- | --- | --- |
| At rest | microphone; hover, press and keyboard focus answer | still waveform |
| Opening the microphone | spinner | hidden |
| Recording | red stop square with a slow halo | hidden |
| Writing the words | spinner | hidden |
| Live connecting | greyed out | spinner; pressing it again cancels |
| Live listening | mutes the microphone | bars breathe |
| Live thinking | mutes the microphone | light travels along the bars |
| Live speaking | mutes the microphone | bars move quickly |
| Microphone muted | solid red, crossed out | bars hold still, dimmed |
| Live ending | greyed out | spinner; it takes no press |

Pointing at the blue button during a call turns the bars into a stop square,
because that is what a press does. With reduced motion everything
holds still, the ring of a wait too, and the words above the message box say
what is happening.
These states follow the
voice controls of OpenAI's Codex app: a cancel while it connects, a stop while
it runs, a spinner while it ends, and a solid red muted microphone.

Send, Stop and the blue button share one place, so while the agent works or
words are typed the blue button is hidden. Ctrl+Alt+L still starts and ends Live
then, also in a chat that is working, and Settings can end it. What you say goes
to the running reply at once; if that reply ends without reading it, the chat
starts on it by itself. After you press Stop,
Voice starts nothing for you; OpenCode's own Stop may still read a message that
already waits.

On a new Git chat, Desktop normally uses Ctrl+Alt+L to cycle the working
location. With Voice enabled, the default yields to Live only when the
pressed keys match the available Live command. Rebinding Live frees the
original shortcut. An explicit location shortcut takes priority. The
location picker remains available from the draft.

If the microphone stops unexpectedly, Voice withdraws End Live immediately
and shows recovery advice. If Desktop cannot open the compact window, the
original chat keeps its controls.

The text above the orb reports listening, microphone mute, thinking
while the current chat streams an assistant turn, reply
preparation, playback or pause even with reduced motion. When reply sound
is enabled, Live requests a short rising tone before capture and a
falling tone on explicit End. Both are generated locally. Muting reply
sound suppresses the tones; manual dictation does not request them.
The start tone indicates a request, not microphone permission. The
Listening label waits for the capture acknowledgement.

The floating speaker distinguishes enabled but idle (one wave), playing
(two waves), muted with no pending reply (cross), and paused with a
resumable reply (pause bars). Hover to see the action before clicking.

Starting dictation during a cue disconnects the tone immediately, before
the audio context finishes closing. Ending Live during its opening tone
cancels the pending microphone request. If no output device is available,
the cue is skipped and the visual status still works. Once the tone is
disconnected, a slow audio driver cannot delay listening by holding its
output open. Repeated End messages play only one closing tone per call.
Turning reply sound off during the opening tone silences it immediately.
It does not cancel Live or mute the microphone.
Desktop checks the selected chat and audio document before dispatch.

While Live is on, the small orb sits above the message box. The patched
session composer reserves space for it above everything that stands on the
message box, so the Goal and Subagents tabs, the queue and the to-do list
stay where they were, and the transcript scrolls clear of the status and orb.
The space stays stable during focus changes and disappears on
End. Manual dictation and idle chats reserve no space. The Voice overlay
uses the measured bounds of the composer and its tabs, not the center of the window, so
opening the sidebar or adding lines to a draft moves the cloud with the
input without moving the audio document to another window. When the
Desktop window loses focus, the audio document stays mounted in the chat.
A compact always-on-top window shows a visual-only cloud with return,
microphone and speaker controls. It has no audio capture channel.
When the pop-out closes, its buttons stop accepting actions even if
another pop-out opens immediately. A delayed Mute press cannot turn
the microphone back on after mute has taken effect. Focus
return restores the in-chat orb. Microphone mute stops the device track
and the recognition worker. It keeps the call and reply playback in
the original chat. Unmute requests a fresh track and starts a new input
turn. End during that request prevents a late microphone from staying open.
Speaker mute affects reply playback separately. This uses the native
`windows` capability, not a second web session or a second microphone.

Use the [offscreen layout test](TESTING.md) for focus routing. It
records the original window, the compact window after focus loss, and
the result of tapping Return without sending another focus event. The
older `VOICE_TEST_FLOAT` foreground fixture is not a minimized test.
It must not be launched under the current minimized-only rule.

Stock 2.6.3 can focus the editor but failed the unassisted window-return
test. `native/desktop-return.patch` is a proposed host extension, not
part of the server installer. It accepts `@voice-parent` only from
tui-voice with a focused `voice-call` window and derives the destination
from its owning app. Until the main window reports focus the controls
stay open. A successful patch check does not verify native activation;
one separately authorized visible real left click on a disposable 2.6.4
build did verify Windows foreground return and pop-out dismissal
([evidence](planning/evidence/rust-pwa/windows-return.md)).

`native/desktop-composer.patch` adds opt-in controls to the existing
composer, including a new chat before it has a session ID. The packaged plugin supplies the microphone and waveform
icons and hidden actions. A separate End action exists only during
confirmed Live. A stale Start action cannot send the draft or end a call.
The host keeps its own Send and Stop handlers. No host patch is
installed by the plugin or verified by a stock Desktop command test.
Send or Stop replaces the blue waveform, even during Live. The mic
stays in place. Use Ctrl+Alt+L or Settings → Voice → End Live to end a
call while the waveform is hidden. A stale waveform click after typing
on Home must not create a session. The microphone can create a local
session for dictation and carries the draft across without submitting.
Only isolated builds are authorized. Offscreen render tests cannot
verify unassisted foreground Return; the separate visible real-click
test above did.

The cloud drifts even in silence. Input volume stirs its edge without
enlarging the circle. While Desktop plays a reply, a local 50 ms volume
envelope drives the faster cloud and swelling circle. The document does
not receive reply samples. Reduced motion keeps the image still. For isolated
Live command tests, `VOICE_TEST_MOTION=animate` or `reduce` selects the
corresponding CSS branch in the disposable test copy only. The capture
compares 25 points in two frames and resizes the window during Live.
This checks visible changes, not the display's frame rate.

The audio document sends each 100 ms Desktop frame as one Base64 string
instead of crossing the plugin boundary with thousands of numbers. The
local listener checks the encoding and the 29–3,227 byte decoded size
before passing the original bytes to the draft or Live controller.
This encoding is not encryption. Use matching GUI and server builds.
If two frames are already waiting they share one request. Both are
validated before forwarding; the ten-frame limit remains in force.

When capture stops unexpectedly, the in-chat notice distinguishes
denied microphone access, a disconnected device, an offline connection
and a failed speech request. The window receives a category, not the
driver error or server response. Dismiss clears the notice without
turning capture back on. Check the original chat before retrying a
request whose delivery could not be confirmed.

Voice settings, Ctrl+Alt+S and `/voices` target Settings → Voice.

The composer’s **+** menu and file previews belong to Desktop. Use
native Send to include a selected file. Live sends its own text request
and does not collect pending attachments or include microphone audio.

## Local playback

Open a completed assistant reply’s menu in a local chat. **Copy reply
for sharing** copies its public text, including line breaks. It does not
publish a link. **Read reply aloud** uses your selected local voice.
Use **Stop reading** on that reply to stop. End Live first so two
readers cannot speak at once.

**Helpful** and **Not helpful** are private marks on that reply, not
provider feedback. The menu offers the opposite choice and **Remove
rating** after you mark a reply. Desktop saves the chat and message
identifiers and the mark locally, not the reply text.

`native/desktop-reply.patch` lets the native menu confirm an individual
completed assistant message even when Desktop groups several messages
in one timeline turn. It checks the selected message's public text both
when opening the menu and when choosing an action. Without that host
extension, Voice only offers actions for exact completed timeline matches.
If history is still loading or a read fails, those fallback actions stay
hidden. Voice can still start, and checks again on the next timeline
update or background Live refresh without switching chats.

Settings → Voice has a Read replies aloud switch (off initially), the
packaged Kokoro voice catalog and a Preview button.
**Unload voice models when idle** chooses 5, 10, 15, 30 or 60 minutes,
or **Off (never unload)**. The default is 30 minutes. The choice is
saved in the Desktop store after the local helper confirms it, and the
helper saves it for later workers and updates any running warm ASR and
TTS workers in place. A worker that rejects an in-place update is
stopped and restarts with the new limit on next use.
**Free memory now** (its button is **Unload now**) stops the warm ASR and TTS
workers immediately and reports whether models were unloaded or none
were loaded. It is disabled while Live, dictation, read-aloud or a
preview is active; an unload request that arrives during active
capture or playback is refused without touching the workers. Both
controls stay local and neither starts capture or a model call.
The first time you open Voice Settings, a guide explains interruption,
voice choices, chat instructions and privacy. Continue dismisses the
guide without starting capture. Show guide brings it back outside Live.

Select the current voice name to browse. The picker shows the language
or local clone label and the position in your library. Use Previous,
Next or the list to change voices. Changes save immediately. Done
closes the picker and stops a preview without stopping a normal reply.
Desktop does not report a Settings close event. While a Settings preview
is active, Voice requests a page refresh every 400 ms. If the page stops
rendering, Voice stops that preview and releases the reader. A stalled
window can therefore end a preview early. This check does not apply to
the separate preview command, reply playback or Live.
Outside a Live call, Ctrl+Alt+M toggles the same switch. Mute pauses the active
clip; Resume continues it. An explicit preview while read-aloud is off
does not enable automatic speech. Stop discards playback. Changing chat
or voice discards the old player. The preview and reply reader use the
same local helper, not OS synthesis.

On a writable local connection, saved clones appear in Reading voice.
Refresh reloads the PC's library. Only the display name and selection ID
reach Settings. Stop playback before choosing Remove, then confirm Delete
clone to delete the recording. A locked file leaves its entry in place.
Successful removal resets the selected clone to Heart. Preview of a
missing clone fails rather than silently reading in another voice.

For the isolated reply test use `VOICE_TEST_REPLIES=1` and set
`VOICE_TEST_THEME=light` for the light variant. The default run uses
the isolated profile's default theme.

Opening a chat does not start the microphone. The Settings page is grouped
into titled sections: Getting started (first visit only), Read aloud,
Speech models, Live conversation and Shortcuts. Live conversation shows a
Status row, with an End Live button only while Live is on, and Shortcuts
shows the current Desktop key assignments. Change the assignments in
Desktop Shortcuts. With no saved clones, Local clones says that clones
recorded in the terminal Voice settings appear there. Live is never saved as an enabled preference.
The reading selector lists packaged voices and available local clones.
During Live, Settings shows microphone time in minutes and seconds.
The count starts when capture is confirmed, pauses while the microphone
is muted and resets on End. This is not a model quota or a billing meter.
Desktop reports when model usage is unavailable rather than estimating it.

The window watches assistant turns in the selected local chat. During
Live the original local tab owns capture and reply playback. Switching
to another local chat keeps the same audio document if Desktop still
reports that exact tab, session and directory. The Return control targets
that tab. Closing or replacing it stops Live; a remote destination or
missing tab identity cannot inherit capture. The server still checks
the original committed model before dispatch. The other chat's composer
does not supply the Live model or receive dictated text.

During Live, the original chat's growing reply goes to the local shared
`speechText` formatter. A settled sentence can play before completion.
An unfinished word, link or decimal is not a sentence boundary. One
summary request runs at a time; newer snapshots replace the waiting one.
One playback claim covers the reply, including gaps between sentences.
Only newly settled text is appended. Rewriting an already spoken prefix,
interrupting playback or losing the original tab discards the rest rather
than replaying it. Outside Live, read-aloud still waits for completion.
The server requires the active Live handle for summaries and retains the
16 KiB request limit: oversized snapshots stop this reply's speech.
This path has synthetic host coverage, not rebuilt Desktop verification.
It requests one short phrase at a time over the authenticated Desktop
endpoint (120 UTF-16 units maximum). A phrase may produce multiple WAV
clips. Each is assembled from the helper's blocks and passed in sequence
to Desktop's player. The paired web preview still accepts no custom text.
Desktop windows sharing a server claim playback before requesting speech.
The server remembers the last 512 claimed reply IDs until it restarts.
Only the holder can synthesize, renew or release that claim. The window
renews every second, including while paused. Stop and disposal release it
and cancel outstanding synthesis. Six seconds without renewal expires it.
Capture has a separate owner so manual dictation can overlap playback.
On Home or a new local draft, the dictation command creates a local
session and opens it before recording. It copies existing draft text into
the empty composer without sending it. The original draft tab is not
deleted. A second activation during setup cancels the pending start.
The command waits for the matching tab, directory and ready audio document.
Starting Live from Home or a new local draft uses the selected provider,
model and variant when creating the chat. A different selection during
startup prevents capture. Only finalized speech goes to the model; the
typed draft stays unsent. The Windows fixture tests Ctrl+Alt+M/V/L/S
through the Desktop window's keyboard handler, not global shortcuts or
a physical keyboard. A loaded page is not proof that audio is ready. Voice
waits for Desktop's message bridge and, when starting from Home or a new
draft, replaces a silent audio page once before capture. It never retries
the recording. The draft is copied independently of audio readiness.

In an existing chat, pressing the dictation or Live shortcut while audio
loads keeps one request for up to eight seconds. Pressing either shortcut
again cancels the wait. Changing chats or losing the original tab cancels
it too. Live also checks that the selected model has not changed. A denied
microphone request is never retried automatically.

If dictation stops with an error, a message above the composer suggests
checking microphone access. Tab to Dismiss and press Enter to return to
the editor. Dismissing does not restart capture or send the draft.
Use Ctrl+Alt+V to try again.

## Native reply regression (historical only)

**Retired, not executable instructions.** All Desktop launch, capture and
interaction recipes from here through the end of this document describe
earlier evidence only. Do not run them. Use `npm run check` locally and
[minimized capture](TESTING.md#minimized-desktop-tests-only) only on an
already minimized isolated instance. Leave visible interactions unverified.

For an isolated 2.6.3 run, set `VOICE_TEST_REPLIES=1` with the test
Desktop and capture script, without the speaker or microphone fixtures.
Run the guarded `native_check.py <bun> release-test <release>` check.
The test starts a loopback model fixture and submits two prompts through
OpenCode. It checks each native history for a user message, a completed
assistant message with the expected text and a successful idle record.
Both inboxes must drain. The Desktop speech endpoint must receive only
the selected answer, exactly once, including after revisiting the chat.
Inspect the five `reply-*.png` screen captures for the player controls.
This tests one window and does not measure sound at a physical speaker.

Add `VOICE_TEST_TWIN=1` and set `VOICE_TEST_DESKTOP_AUDIO` to
`tools/desktop_audio_fixture.js` for two disposable Desktop profiles on
one listener. Both must see the same reply, but only one can claim it.
The test checks competing captures, recognition, another recording at
shutdown and immediate native channel reuse after both processes exit.

Add `VOICE_TEST_TRANSFER=1` to keep the second profile running when
the first closes. The second tries dictation and preview before and
after shutdown. Each must be refused while occupied and accepted after
release. Only the original reply and the explicit new preview may reach
speech synthesis. Check `transfer-*-composer.png` for the preserved draft.

With those flags, add `VOICE_TEST_SHARED=1` for the Windows single-process
variant. The capture driver opens File → New Window in the isolated app,
checks both handles belong to its process, closes the original window and
checks only the second handle remains. The second window opens the chat
after the reply, then requests dictation and preview before and after close.
Inspect `shared-*-composer.png` for the owner, refusal, recording and draft.

## Live controller integration (isolated host)

Live starts off. Only a native Desktop host that supplies a Live binding
enables the Live command. The window supplies its own routed
session and directory, not a destination from the document. A rejected
binding cannot fall back to dictation. Both modes share one capture slot.
Only Live feeds the existing conversation controller. Speech start signals
the window to stop local playback, not the model. End Live cancels capture
and detaches the controller; manual Finish cannot submit a Live turn.

Run `VOICE_TEST_LIVE=1` with REPLIES, synthetic Desktop audio and the
capture script (no twin flags). The isolated host accepts only its fixture
chat and directory. The local cold recognizer stands in for the worker
transport. The test uses real native prompts with loopback model responses
and the Desktop timeline reader. The native factory takes an authenticated
local request function, not a prompt callback. `src/native_live.ts` uses
the shared steering adapter with the chat's saved model and variant. It
checks the directory and provider catalog, refuses workspace overrides,
never changes the model, and requires readable idle status at start and
again before dispatch. End cancels unfinished checks and never interrupts
running model work. For a waiting message, Live checks its acknowledged
ID against the original session's inbox and withdraws only that user item.
The native server can return 204 even when delivery won the race. Live
therefore checks the inbox again and looks up the exact history ID before
treating withdrawal as successful. Unknown results do not trigger a retry.
These separate reads do not provide an atomic server-side condition.
`localTransport` accepts the native listener's HTTP loopback address and
authorization, refuses redirects and never uses the tunnel address. The
window reads `Composer.Model()` itself. Live refuses a selection that
does not match the saved provider, model and variant. A later change or
loss of the routed composer cancels capture on the next frame.

After admission the native adapter checks history every 500 ms for up
to three minutes. It follows up to 32 pages of 32 messages, newest first,
matching the acknowledged user ID and its nearest following idle boundary
even across pages. A repeated cursor or exhausted page budget fails the
check rather than guessing which reply finished. This is not streaming.
`VOICE_TEST_MULTI=1`
with the Live fixture repeats the speech, then switches the native
composer to `alternate` instead of pressing End. `VOICE_TEST_ROUTING=1`
with `VOICE_TEST_REPLIES=1` uses a silent playback sink and two synthetic
chats, then parks two messages without waking a runner. It checks that only
the acknowledged Voice message disappears. Switching chats is distinct
from losing window focus: the latter keeps capture on the same chat.
Installed registration and continuous capture across chat navigation
remain unverified. Phone Live is outside the Desktop scope.
### Editing during dictation

Finished words append to the latest draft, not the text that was present
when recording started. On hosts with the 1.22 selection API, a caret
inside the draft or a selected range stays in place. A caret at the end
follows the appended words. The host reports a sorted range, not the
direction of selection. Older hosts place the caret at the end. Voice
does not send the draft.

### Unexpected Live stop

Desktop shows one dismissible “Live stopped” message above the composer
with microphone and model checks, or with the server half's own reason when it
gave one, for example that the chat last used another model or that the model
provider refused. Starting another capture clears it. Ending Live yourself
returns to idle without a failure notification. No audio or transcript is
included in the notice, and a page of the audio document can never write a
reason into it. A press that cannot act says why in a short message.

## Reply sound in a Live call

Every Live call starts with its voice on, also when read-aloud is off. During a call the speaker button in the small window
and `Ctrl+Alt+M` mute only that call: the saved read-aloud choice does not change, and the next call speaks again. The
**Read replies aloud** switch in Settings is only for replies outside a call. (`soundOn` in `gui/init.js`; until 2026-12-24
Live followed the read-aloud switch, so with it off a call was answered in text only.)
