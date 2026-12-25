# Settings

On Desktop, open **Settings → Voice**, or run `/voices`. On the stock 2.6
Psychoscript page the Voice page has titled sections: **Getting started** (the
first-visit guide), **Read aloud** (read-aloud switch, reading voice, local
playback, local clones), **Speech models** (idle unload and **Free memory
now**), **Live conversation** (status, with End Live only while Live is on)
and **Shortcuts**; the earlier Voice pill
bundle used Voices, Dictation, Read-aloud, Live, and Keybinds tabs.
Microphone tuning is still configured in the TUI.

## Desktop Live tab

| Row | Default | Choices | Effect |
| --- | --- | --- | --- |
| Live conversation | Off | On/Off | Starts hands-free conversation in the open chat, or stops the current run. In another chat in the same window, Live shows status and offers **Return to chat** and **Turn Live off** while the original tab remains available. Live is Off after every restart. Same as the Voice pill row and `Ctrl+Alt+L`. |
| Where your words go | Not checked | — | After Live starts: "This machine" for a local endpoint, or "Cloud · provider/model" when finalized turns and replies leave the machine. |
| Speak Live replies | On | On/Off | Live's own reply sound (`liveMuted`). Never changes read-aloud. |
| Pause before sending | 0.8 s | 0.5, 0.8, 1.2, 2 s | How long you stay quiet to finish a spoken turn (`liveSilence`, clamped to 0.2–5 s). Live sends the finished turn as **Steer**, so it can reach the next model step while the chat is still working. |

While Live is On, the Voice footer beside the original message box shows a short,
read-only preview of your newest recognized words. The preview never edits the
draft or submits words. Once OpenCode accepts the finished turn, Live clears
its preview. The turn appears in chat on delivery, not in the ordinary queue.

Both values are stored in the Desktop `prefs` store beside read-aloud. The Live
shortcut is the `live` row on the Keybinds tab (default `Ctrl+Alt+L` on both
surfaces); OpenCode's own Settings → Shortcuts still wins.

## TUI

Open with `Ctrl+Alt+S`, or **Ctrl+P → Voice: Settings**. The dialog is centered,
native-sized (`large`), themed by the active OpenCode theme, and closes with
`Esc`.

## Rows

| Row | Default | Choices | Effect |
| --- | --- | --- | --- |
| Input | Automatic | Local capture inputs | Explicit microphone |
| Speech threshold | -35 dB | -25, -30, -35, -40, -45 | Sustained (RMS) noise gate, calibrated like the old peak gate; never stops recording |
| Input gain | +6 dB | 0, 3, 6, 9, 12, 15, 18 dB | Boost a quiet input |
| Test microphone | — | action | Records 2 s and shows RMS/peak |
| Read replies aloud | Off | On/Off | Local Kokoro read-back; footer speaker Replies control toggles this too |
| Read-aloud voice | Heart | 54 Kokoro originals and 10 local blends | Kokoro preset for read-back |
| Test read-aloud | — | action | Plays a sample in the selected voice's language; mute/unmute resumes it |
| Unload voice models when idle | 30 min | Off (never), 5, 10, 15, 30, 60 min | Frees the loaded Whisper/Kokoro models after this long without dictation or read-aloud; they reload on the next use |
| Unload voice models now | — | action | Stops loaded Whisper/Kokoro models immediately when Live, dictation and read-aloud are idle; they reload on the next use |
| Reset to defaults | — | action | Restores the defaults below |

Fixed Japanese and Mandarin auditions use Kokoro v1.0 phonemes generated
offline with Misaki 0.9.4 (`Cutlet` and the v1.0 Mandarin `ZHG2P`). The sample
text and phonemes are paired in `stack/voice-samples.json`. Auditions still
synthesize locally in the selected voice; no recording, extra dictionary,
or runtime download is needed. This does not replace the installed
phonemizer for arbitrary replies.

Defaults: manual on/off recording, automatic mic, **−35 dB**, **+6 dB**, read-aloud
**Off**, **Heart**, models unload after **30 min** idle.

## Voice model loading and unloading

The recognizer and the read-aloud voice stay in memory between uses so that the
next turn starts at once. After the idle time you choose they unload (about
200 MB for recognition and 470 MB for read-aloud).

When you press the microphone and the recognizer is not loaded, the plugin says
so: *"Microphone on. Loading the voice model: keep talking, your words will
appear when it is ready."* followed by *"Voice model ready."* (about 2 s here).
Recording starts immediately and nothing you say is lost; the words appear as
soon as the model is in memory. If the fast worker cannot start, you get a
warning and dictation continues on the slower fallback.

Changing the setting applies at once to models that are already loaded. A
recognizer from an older stack that cannot change its limit in place is stopped
and comes back with the new limit the next time you dictate. Read-aloud reloads
its voice the same way, without a message, so the first reply after an unload
starts a moment late.

`TUI_VOICE_WARM_IDLE` (seconds) still sets the limit when you have never chosen
one in the dialog; a choice made in the dialog wins.

Desktop Voice Settings has the same auto-unload choices (Off, 5, 10, 15, 30 or
60 minutes) and an **Unload now** button. In Desktop 2.6.5 they travel through
the plugin RPC `tui-voice.desktop` (`request` op `set-idle` / `unload`) to the
same helper; the window fetches the per-process RPC token from the server's
loopback broker, while the earlier native source build used
`/api/voice-desktop` (the window falls back to it when RPC is absent).
Changing the limit saves it and updates running workers, and unloading stops
both workers only when no Live session, dictation, reply or preview is active.
Both surfaces use the same local helper and load no cloud speech model.
The stock 2.6.5 page keeps long-running model data in this single page and
does not require the companion composer patch; see
[Desktop 2.6.5 plugin installation](NATIVE-INSTALL.md#opencode-desktop-265-plugin-current-stock-app).

## Tuning missing words

Dictation stays on until the microphone/F9 is pressed again. Pauses and long
turns never auto-stop it. Legacy saved `seconds`/`silence` values are ignored;
their controls have been removed.

1. Run **Test microphone**. `silent`/`quiet` means gain or device selection is the
   problem, not transcription.
2. The default is now **+6 dB**. Raise **Input gain** to 9–12 dB for a very
   quiet input. Avoid clipping on loud speech.
3. Raise **Speech threshold** toward −25 dB to ignore noise, or lower it toward
   −40/−45 dB for quiet speech. This only affects recognition, not recording state.

The virtual Steam Streaming Microphone is silent on this WSL2 machine. Automatic
selection prefers a real hardware microphone (the Focusrite Analogue input there,
a hardware source on native Linux); use **Input** if that is not the microphone you
speak into.

## Keyboard

| Key | Action |
| --- | --- |
| `↑` / `↓` | Move between settings |
| `←` / `→` | Change the selected value |
| `Enter` | Choose / cycle / run the selected action |
| `Esc` | Close the dialog |

Changes apply to the next dictation turn. There is no separate Save button. The
footer `🔊` / `🔇` button toggles read-aloud and stops current playback
without opening settings.
