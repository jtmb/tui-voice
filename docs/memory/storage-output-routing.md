---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"storage-output-routing","title":"H-backed development output; preserve the existing voice runtime","tags":["storage","windows","wsl","artifacts","preservation"],"kind":"decision","updated":"2026-11-23","verified":"2026-11-23","sources":["tools/artifact_env.py","docs/STORAGE.md","HANDOFF.md","tests/test_artifact_env.py"]}
---

Use the existing checkout and the H-backed run root in `docs/STORAGE.md`.
All runs and caches share the 100,000,000,000-byte ceiling. Preserve 15 GiB
free on C and on H after the planned peak and metadata allowance. This
admission policy is not a filesystem quota.

Run development tools under `tools/artifact_env.py --reserve-bytes N --
command ...`. Native Windows validates a distinct fixed H volume and refuses
aliases/reparse points. It charges measured native files and the prior WSL
receipt plus a 15 GiB uncertainty reserve; this is not a new WSL measurement.
Reconcile material WSL output changes under authorized WSL before relying on
the carry-forward again. The WSL path still verifies the real `/mnt/h` mount
as H, not a bare Linux directory. Native Windows never starts WSL.

The wrapper isolates child cache/report/temp/AppData paths and runs package
managers offline. It does not install tools, copy a checkout, clean existing
work, migrate runtime files, or start services. Preserve speech models,
interpreters, existing helpers and sockets; do not route POSIX AF_UNIX test
sockets onto DrvFS.
