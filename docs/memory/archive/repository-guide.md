---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"repository-guide","title":"Repository guide","tags":["project","entrypoints","commands"],"kind":"guide","updated":"2026-11-30","verified":"2026-11-30","sources":["README.md","INSTALL.md","setup.md","AGENTS.md","rules.md"]}
---

# Repository guide

## Purpose

A standalone OpenCode TUI plugin for local voice dictation into the message draft and local read-aloud of completed replies.

## Start points

- `tui.tsx` is the plugin entrypoint; `voice_helper.py` provides microphone, transcription, and speech helpers; `tts_worker.py` is the persistent local Kokoro worker.
- Read `rules.md` for the product contract, `INSTALL.md` and `setup.md` for installation, and `docs/README.md` for the documentation index.
- `README.md` is a user-facing product page, not a manual. Keep install steps and reference material in `INSTALL.md` and `docs/`.
- Voice uses one global registration: global plugin discovery for Desktop, or global discovery or one `cli.json` entry for terminal-only use. Do not install it inside a project or use both forms. Check discovery and the actual client separately.

## Authority

This guide is an orientation aid. Current project instructions, README/INSTALL files, and canonical documentation take precedence when details change.
