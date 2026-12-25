---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"config-bom-fallback","title":"A BOM in config.json made voice fall back to the default microphone","tags":["voice","config","windows","defect"],"kind":"lesson","updated":"2026-12-04","verified":"2026-12-04","sources":["voice_config.py","tests/test_voice_config.py","INSTALL.md"],"origin":"tested-lesson","claims":[{"id":"bom-fallback-fixed","type":"tested-lesson","evidence":["voice_config.py","tests/test_voice_config.py"]}]}
---

# A BOM in config.json made voice fall back to the default microphone

**Defect at cause (2026-12-04, found during the D7 Desktop Live acceptance run):**
`voice_config.load` read `config.json` as plain UTF-8, so a file saved with a
byte-order mark (Windows PowerShell 5 `Set-Content -Encoding utf8`, older
Notepad) failed `json.loads`. The loader then used defaults only, silently
dropping `mic`, `ffmpeg` and the stack paths: capture opened the **default
system microphone** instead of the configured one. In the isolated D7 run this
opened the real microphone for about 10 s; the recognizer path was also lost, so
nothing was transcribed or sent, and no audio file was kept.

**Fix:** read the file as `utf-8-sig` (a BOM is accepted, plain UTF-8 unchanged).
`tests/test_voice_config.py` `test_a_byte_order_mark_keeps_the_configured_microphone`
fails without it (mutation checked).

**Lesson:** a config fallback that changes *which microphone records* is a
privacy-relevant failure, not a cosmetic one. Test fixtures that rewrite
`config.json` from PowerShell 5 must write UTF-8 without a BOM
(`[IO.File]::WriteAllText(path, text, new UTF8Encoding($false))`), and a D7
run must confirm the resolved `mic` before capture starts.
