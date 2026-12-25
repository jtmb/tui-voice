---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-lock-open","title":"Lock retries EPERM","kind":"tested-lesson","updated":"2026-12-18","verified":"2026-12-18","tags":["voice","read-aloud","lock","windows","eperm","concurrency","tested-lesson"],"sources":["src/read_aloud_file.ts","tests/read_aloud_prefs.test.ts"],"origin":"tested-lesson","review":{"basis":"tested-lesson","reference":"tests/read_aloud_prefs.test.ts: the injected EPERM regression failed before the retry and passed after it; the real cross-process lock test passed (2026-12-18).","reviewedAt":"2026-12-18"},"claims":[{"id":"win-lock-open-eperm","type":"tested-lesson","status":"active","scope":"Windows read-aloud shared-file lock in the async writer","evidence":["src/read_aloud_file.ts","tests/read_aloud_prefs.test.ts"]}]}
---

# Windows lock open retries transient EPERM, and a persistent denial stays io

Real Windows concurrent writers intermittently reported `EPERM` when opening
`read-aloud.json.lock`. A pending delete of the lock file is a possible cause,
but it is unproven.

## Rule

`acquireLockAsync` retries only a Windows `EPERM` whose `syscall` is `open` and
whose `path` is that lock file, and only while the existing lock deadline is
still open. Every other open error, and the same denial after the deadline,
stays `io`. The retry never reclaims or deletes the lock: reclaim remains the
stale-lock path (`EEXIST`, then age), so a live writer's lock cannot be stolen
on `EPERM`. The synchronous compatibility form is unchanged and still never
waits.

## Why

Exclusive creation can fail transiently while another process removes the
lock; treating that as a real filesystem error made ordinary contention fail a
write. Retrying without a deadline, or deleting the lock on `EPERM`, would hide
a genuine permission denial or break mutual exclusion.

## Evidence

The injected regression failed before the retry and passed after it; the real
cross-process test passed. `tests/read_aloud_prefs.test.ts` holds both cases:
one transient `EPERM` is retried and the commit succeeds, while a persistent
denial returns `io` and leaves the existing record untouched.
`src/read_aloud_file.ts` is the bounded implementation.
