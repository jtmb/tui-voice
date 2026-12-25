---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"desktop-stop-can-resume-pending-steers","title":"Stop resumes Steer","tags":["voice","desktop","steer","stop","host-contract"],"kind":"lesson","updated":"2026-12-21","verified":"2026-12-21","sources":["opencode_live.ts","docs/ARCHITECTURE.md"],"claims":[{"id":"desktop-stop-resume-is-independent","type":"observation","scope":"Desktop host Stop behaviour documented for 2.6; the 2.4.3 Stop contract tests were removed with the 2.5 bundle","evidence":["opencode_live.ts","docs/ARCHITECTURE.md"]}],"origin":"tested-lesson"}
---

# Desktop Stop can resume pending Steer independently of the original prompt

The Voice prompt's `resume: false` means the prompt does not wake execution.
It is not a permanent property of the pending message. OpenCode Desktop
2.4.3's native [Stop button](https://github.com/anomalyco/opencode/blob/4e517ca4987fd57daffef1b47dd16c31c165b114/packages/app/src/session/composer/adapter.ts#L57-L70)
makes a separate `session.interrupt` request with `resume: true`.
The [server](https://github.com/anomalyco/opencode/blob/4e517ca4987fd57daffef1b47dd16c31c165b114/packages/core/src/session/execution.ts#L181-L195)
checks after accepting the interrupt and can start the steers then pending.
The ordinary queued follow-ups are excluded. That same Stop logic appears in
the released 2.4.5 source.

The **Desktop 2.4.3 Stop contract** tests simulated admission before Stop,
before its inbox check completes, and after its inbox check. The first two
could resume under the host's own request without a second Voice send; in
the third, Off could recover the words if exact-ID withdrawal is confirmed.
They were local test cases interpreted against the tagged host source, not
packaged-app or installed Voice acceptance, and they were removed with the
2.5 bundle on 2026-12-21. Desktop 2.6 still documents that its native Stop
can resume a pending steer ([Architecture](ARCHITECTURE.md)); no current
Voice test imitates Stop, so treat this as a documented host contract, not a
tested guarantee.

Do not claim that `resume: false` on a prompt makes native Stop stay idle
or try to reverse the host's decision with a second chat-wide interrupt.
A strict guarantee needs a host contract that excludes that input from the
Stop-triggered continuation while still allowing normal ongoing model steps
to consume it. Keep speech barge-in and Off separate from the chat's Stop.
