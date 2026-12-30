---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-pending-cleanup","title":"Pending cleanup","kind":"decision","updated":"2026-12-26","verified":"2026-12-26","tags":["desktop","voice","terminal","live"],"sources":["src/native_live.ts","opencode_live.ts","tests/desktop_channel.test.mjs","tests/opencode_live.test.ts","native/voice-host.test.ts"],"claims":[{"id":"voice-pending-cleanup","type":"decision","status":"active","evidence":["src/native_live.ts","tests/desktop_channel.test.mjs","native/voice-host.test.ts"]},{"id":"terminal-cancel-needs-proof","type":"tested-lesson","status":"active","evidence":["opencode_live.ts","tests/opencode_live.test.ts"]}]}
---

# Live End reconciles only its acknowledged pending message

The native binding lacked the controller's pending cleanup hook. End now
uses a separate bounded cleanup signal because capture is already aborted.
Only the pinned session's acknowledged user item can be withdrawn. A 204
can also mean delivery won the race, so check both inbox and exact history
before reporting cancellation. Never repeat uncertain speech or stop the
model. The isolated routing fixture parks an unrelated item alongside Live's.

## The terminal adapter follows the same rule (card my41zvq3-cv-2erlew, 2026-12-26)

- **Cause.** `cancelPending` in `opencode_live.ts` returned `cancelled` as soon as `session.inbox.cancel` answered without an error. On the terminal path (no `admissionTransport`) nothing checked the result. A message consumed just before the answer was reported as withdrawn, and the terminal controller restores words on `cancelled`, so delivered words could go back into the draft.
- **Rule.** After a successful answer, the adapter re-reads the inbox, then exact history (`session.message.get` by the minted ID). The answer is:
  - `cancelled` only when the ID is gone from the inbox and history gives a genuine missing-message answer (`MessageNotFoundError` or 404);
  - `gone` when history holds the ID as a user message (delivered);
  - `unknown` when the ID is still listed or a read fails or is unavailable.

  It never interrupts the chat and never touches another pending item.
- **Proof.** `tests/opencode_live.test.ts` "a successful cancel answer returns the words only when the exact id is proven withdrawn" fails on the previous source (the delivered case returned `cancelled`). Evidence: `docs/planning/evidence/audit-fixes-20261226/terminal-cancel-confirmed/`.
