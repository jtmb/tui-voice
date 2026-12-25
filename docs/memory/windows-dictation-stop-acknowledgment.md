---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"windows-dictation-stop-acknowledgment","title":"Drain dictation stop data","tags":["voice","dictation","windows","vulkan"],"kind":"tested-lesson","updated":"2026-12-17","verified":"2026-12-17","origin":"tested-lesson","sources":["voice_helper.py","stack/asr_worker.py","tests/test_windows_dictation.py","tests/test_asr_vulkan.py"],"claims":[{"id":"preserve-stop-acknowledgment","type":"tested-lesson","evidence":["voice_helper.py","tests/test_windows_dictation.py"],"review":{"basis":"tested-lesson","reference":"Voice PR #8: one packet with token and stop receives the acknowledgment on native Windows loopback"}},{"id":"blank-audio-is-not-a-transcript","type":"tested-lesson","evidence":["stack/asr_worker.py","tests/test_asr_vulkan.py"],"review":{"basis":"tested-lesson","reference":"Voice PR #8: synthetic Vulkan response test discards the blank audio marker"}}]}
---

# Drain Windows dictation stop data after sending its acknowledgment

Closing the Windows loopback stop connection while client bytes remain unread can reset it and discard the successful acknowledgment. Request the stop after the authenticated handshake, send the acknowledgment, close only the write side, then drain incoming bytes for a bounded interval. Do not wait for a second command before stopping: the handshake may already have received it in the same packet.

The Vulkan worker removes Whisper's blank-audio marker rather than typing it into the draft. The focused Windows loopback and fake-response checks verify those two behaviors without exercising a microphone, native Vulkan, or Desktop.
