# Backlog

## Known limits

- Footer button mouse activation is not automatically verified. The keyboard
  shortcuts (`Ctrl+Alt+V`, `F9`, `/dictate`) are the reliable path.
- Physical speech accuracy, perceived latency, echo, and the best gain/threshold
  values for the owner’s room are not measured. Warm-worker startup and per-turn
  CPU timings are measured; GPU acceleration is unavailable in this WSL host.
- Dictation queued behind a running model reply is implemented but not physically
  repeated end to end.
- Read-aloud and dictation can overlap if the user speaks during playback.
- The settings dialog is custom JSX and depends on host dialog sizing/theming.

## Possible follow-up

- **Verify dictation and read-aloud in packaged OpenCode Desktop.** The plugin
  now ships a Desktop renderer. Local tests cover draft-only insertion,
  navigation isolation, and Voice settings. Actual microphone capture,
  playback, and shortcuts in the packaged app still need separate verification;
  see [Testing](TESTING.md#checks-that-cannot-be-run-non-disruptively).
- Evaluate a Windows-side DirectML helper for Kokoro/Whisper on the AMD GPU.
- Add a small automated harness for `voice_helper.py` VAD/args and settings
  persistence.
- Add a one-key “stop read-aloud” action.
- Add a preview button for the selected read-aloud voice.
- Add a compact level meter while listening using the helper’s RMS data.
- Document and test non-Focusrite microphones.
