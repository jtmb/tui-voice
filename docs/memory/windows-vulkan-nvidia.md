---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"windows-vulkan-nvidia","title":"Vulkan transcription on NVIDIA Windows","tags":["windows","gpu","nvidia","vulkan"],"kind":"decision","updated":"2026-12-03","verified":"2026-12-03","sources":["stack/asr_worker.py","voice_helper.py","tests/test_asr_vulkan.py","tests/test_windows_dictation.py","INSTALL.md"]}
---

# Vulkan transcription on NVIDIA Windows

- The same optional Vulkan backend serves AMD and NVIDIA; NVIDIA needs no CUDA.
- Prove GPU use with `server.log`, `nvidia-smi` and a timed transcript. A
  `device: vulkan` status alone does not name the GPU.
- whisper.cpp marks silence as `[BLANK_AUDIO]`; never dictate that marker.
- The Windows stop channel must read all of the request before it closes, or
  Windows resets the connection and the stop looks failed.
- Read-aloud stays on the CPU on Windows.
