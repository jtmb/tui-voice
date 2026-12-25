---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-idle-unload","title":"Idle unload, busy guard","kind":"tested-lesson","updated":"2026-12-19","verified":"2026-12-19","tags":["voice","desktop","tui","settings"],"sources":["gui/init.js","src/desktop_channel.ts","src/voice_workers.ts","src/voice_unload.ts","tui.tsx","tests/desktop_overlay.test.mjs","tests/desktop_channel.test.mjs","docs/DESKTOP-CONTROLS.md"],"claims":[{"id":"voice-idle-choices","type":"tested-lesson","status":"active","evidence":["gui/init.js","tui.tsx","src/voice_workers.ts","tests/desktop_overlay.test.mjs","tests/voice_idle.test.mjs","docs/DESKTOP-CONTROLS.md"]},{"id":"voice-unload-busy-guard","type":"tested-lesson","status":"active","evidence":["src/desktop_channel.ts","src/voice_unload.ts","gui/init.js","tests/desktop_channel.test.mjs","tests/desktop_overlay.test.mjs","tests/voice_unload.test.mjs","docs/DESKTOP-CONTROLS.md"]}]}
---

# Auto-unload setting and unload-now button

`gui/init.js` stores the Desktop choice as `idleMinutes` (`"5"`, `"10"`,
`"15"`, `"30"`, `"60"`, `"off"`) and sends `{op:"set-idle", minutes}` over
`/api/voice-desktop`. The store and displayed choice change only after the
helper confirms the limit: a failed request, failed save or unavailable
local server leaves both and the workers unchanged, while `saved:true` with
`ok:false` persists because `idle.json` was written. `src/voice_workers.ts`
converts minutes to seconds (0 for Off) and runs
`voice_helper.py warm --set-idle`, which saves the limit for later workers
and updates running ASR/TTS workers in place (or stops an older worker to
restart with the new limit). The TUI has the same six choices (`Off`, 5,
10, 15, 30, 60 min) and an unload row that runs `warm --stop`.

The Desktop unload-now button sends `{op:"unload"}`; the TUI uses the
tested `unloadVoiceModels` helper in `src/voice_unload.ts`. The channel
refuses while a Desktop capture owner, playback reader or in-flight
operation exists, and each window refuses while Live, dictation,
read-aloud, playback or preview is active. The helper also reports whether
workers were running, so "No voice models were loaded." is distinct from
"Voice models unloaded." This protects active speech instead of killing a
worker mid-request.
