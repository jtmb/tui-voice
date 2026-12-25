---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"readme-media","title":"README media provenance","tags":["readme","media","gif","provenance"],"kind":"decision","updated":"2026-12-15","verified":"2026-12-15","sources":["README.md","assets/readme/hero.png","assets/readme/demo.gif"],"origin":"observed-result","claims":[{"id":"readme-hero-media","type":"decision","evidence":["README.md","assets/readme/hero.png","assets/readme/demo.gif"]}]}
---

# README media provenance

## Decision

The README hero media is `assets/readme/hero.png`, with
`assets/readme/demo.gif` as the "See it in action" animation. Both were
recaptured in a throwaway Desktop profile with made-up data (commit
`ae805ba`, under the plugin-readme house style). The legacy
`docs/media/gameplay.gif` is no longer referenced by the README and is
not kept as the hero media.

## What it actually shows

`hero.png` shows OpenCode Desktop in the made-up `acme-web` project in a
throwaway profile: the prompt "Plan the spring sale" answered
"Fixture complete.", with the Voice pill above the composer.
`demo.gif` shows the Voice pill menu opened and closed beside a fixture
reply, then Voice settings opened from the pill to the Voices tab and
the Cloned voices view with the made-up Acme Demo Voice. The menu was
only opened and closed: no dictation or Live conversation was started
and no microphone was used.

## Constraints

- Do not invent UI states, transcripts, or settings values. If a state was not
  captured, leave it out and say so; a real dictation turn is **not** in the
  demo media.
- Keep speech local: a demo must never introduce a cloud STT/TTS path.
- Re-capture in a throwaway profile with made-up data after any footer,
  pill, or settings change so the media cannot drift from the shipped UI.

## Provenance

Recaptured under D3 in a throwaway Desktop profile against the loopback
fixture model; the legacy TUI gameplay GIF is unreferenced by the
current README and no longer carries the hero-media claim.
