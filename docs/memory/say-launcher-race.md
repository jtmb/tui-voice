---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"say-launcher-race","title":"Re-exec containment","tags":["voice","windows","live-conversation","barge-in","defect"],"kind":"lesson","updated":"2026-12-21","verified":"2026-12-21","sources":["voice_helper.py","tests/test_capture_job.py","docs/ARCHITECTURE.md"],"origin":"tested-lesson","claims":[{"id":"say-launcher-contained","type":"tested-lesson","evidence":["voice_helper.py","tests/test_capture_job.py"]}]}
---

# A stopped sentence could still play: taskkill /T missed the re-exec child

**Defect at cause (2026-12-04, D7 Desktop Live acceptance):** on Windows `voice_helper.py say` runs as a launcher that re-executes itself in the stack interpreter as a child. Main ends a `say` with `taskkill /PID <launcher> /T /F`, but `/T` snapshots the process tree: when the stop lands while the launcher is creating its child (first 100-200 ms), the child survives, synthesizes and plays the sentence after the stop.

**Fix (after review):** the `say` launcher joins a kill-on-close job before it starts its child; if Windows refuses, audible `say` is not started (a stop could miss it), while silent `say --no-play` still runs. `warm`, `transcribe` and `clone` stay uncontained so warm workers remain in the owner's job. Breakaway is requested only when Voice contained the process itself, because Windows applies breakaway up the job chain.

**Proof:** `tests/test_capture_job.py` `LauncherContainmentTest`: a killed `say` launcher takes its child; refused containment starts nothing; a `warm` worker survives its launcher; one inside a separate outer kill-on-close job dies with it. Mutations fail them; a real-stack run played 0 of 12 kills with containment vs 1 of 8 without.

**Lesson:** on Windows, never rely on `taskkill /T` alone for a process that may be spawning children at that instant; contain the parent in a kill-on-close job before it creates any child, and give long-lived helpers an explicit breakaway.

**Test lesson:** test cleanup must never signal a bare PID - a fixture's PID can name an unrelated process once it ends. Pin the process (Windows handle, Linux pidfd), prove its identity from a unique per-run token, end it only through that reference, and treat a failed check as a failure, never as "ended".
