---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"portable-stack","title":"Speech stack config","tags":["configuration","portability","audio","debian","installer","multi-os"],"kind":"decision","updated":"2026-12-17","verified":"2026-12-21","sources":["voice_config.py","setup_stack.py","platform_deps.py","audio_backend.py","tests/test_stack_ownership.py","INSTALL.md","docs/ARCHITECTURE.md"]}
---

# Speech stack configuration

## Decision

The plugin never names another repository, user or drive in a default. `voice_config.py` resolves external paths: environment (`TUI_VOICE_SERVICE`, `TUI_VOICE_VOICE_DIR`, `TUI_VOICE_PYTHON`, the ASR/TTS interpreters, `TUI_VOICE_FFMPEG`, `TUI_VOICE_PLAYER`, `TUI_VOICE_MIC`), then `~/.config/tui-voice/config.json` (or `$TUI_VOICE_CONFIG`), then `~/.local/share/tui-voice/{service,voice}`. The helper, workers and TUI all resolve through it.

## Stack contract

`service` is a directory with `web_voice.py` and an optional `.venv`; `voice` holds models, `asr-worker.py`, `.asr-venv`, `.venv` and `neural-models.json`. Anything satisfying it works; no models ship here, and a missing stack is a named error with the config path, not an `ImportError`.

## Rules that came from real failures

- **Managed vs user-owned:** under `~/.local/share/tui-voice` (or `--root`) the plugin owns the stack; elsewhere it is the user's - never delete or pip-install without `--force --force-user-stack`, and `chmod` only folders it created.
- `.tui-voice-ready` is JSON `{requirements, python, installed}`, removed before `pip install` and written only after success.
- **Pin every transitive dependency:** an unpinned `av` broke transcription on four of five distros.
- **Python 3.10-3.13 only:** a pinned standalone `uv` fetches 3.12; musl, glibc < 2.28 and other architectures are refused with a reason.
- **A container on a WSL2 kernel is native Linux:** `.dockerenv`/`/run/.containerenv` decides, not `/proc/version`.
- One installer at a time (`stack.lock`).

## Consequences and verification

Audio follows the platform (DirectShow on WSL2; PipeWire/PulseAudio with ALSA fallback on Linux), and `platform_deps.py` installs allow-listed packages (only ffmpeg required, needs root or `sudo -n`, `TUI_VOICE_AUTO_INSTALL=0` disables). `setup_stack.py` provisions the pinned models and venvs idempotently. WSL2 alone does not verify multi-OS: repeat Docker runs on debian:12, ubuntu:24.04, fedora, archlinux, opensuse/tumbleweed and alpine (`doctor --install`, `--selftest`, a no-change second run, a fixture transcribe); capture and playback stay a WSL2/hardware check. See `INSTALL.md` and `docs/ARCHITECTURE.md`.
