---
{"version":1,"owner":"opencode-memory","scope":"repo","id":"voice-native-composer-actions","title":"Send/Stop replaces waveform","kind":"decision","updated":"2026-12-20","verified":"2026-12-20","tags":["desktop","voice"],"sources":["rules.md","native/desktop-composer.patch","tools/check_desktop_policy.py","tests/desktop_overlay.test.mjs","gui/composer-controls.js","tools/desktop_snap.py","docs/planning/evidence/rust-pwa/edge-review.md","docs/planning/evidence/rust-pwa/layout-edge.log"],"claims":[{"id":"voice-native-composer-actions","type":"decision","status":"active","evidence":["rules.md","native/desktop-composer.patch","tools/check_desktop_policy.py","tests/desktop_overlay.test.mjs","gui/composer-controls.js","tools/desktop_snap.py"]},{"id":"voice-composer-clearance","type":"tested-lesson","status":"active","evidence":["native/desktop-composer.patch","tools/desktop_snap.py","tools/check_desktop_policy.py","docs/planning/evidence/rust-pwa/edge-review.md","docs/planning/evidence/rust-pwa/layout-edge.log"]}]}
---

# Send or Stop replaces the blue Voice waveform even during Live

The earlier trailing End action put two icons beside the mic. Use one submit slot. The blue waveform is only for an empty idle composer with no enabled native action. Keep the microphone and let the Live shortcut and Settings end the call while the waveform is hidden. This replaces the earlier side-by-side layout.

Requiring a session ID suppressed both controls on Home. The host must also render them on a new draft. Validate the active local tab and recheck text before a waveform click can create a session. The microphone still preserves typed text. An exit-zero render alone is insufficient: check the actual action labels in every snapshot.

The earlier blue had a legible white glyph but only 2.76:1 contrast against the dark composer. Check both edges using linear Rune colors against the dark background and white. The new fill computes above 3:1 for both. Verify rendered pixels too.

The full-window overlay obscured streaming replies and missed the input center with the sidebar open. Only the Voice layer follows measured composer bounds; never reparent the audio document. Reserve the entire stack while End Live is registered: 80 points missed the gap, status and Return button. The 160-point dock passed paired offscreen renders of a bottom-filled transcript. Compare the complete area to the same reserved dock without the overlay; a flank-only test misses text behind the center and can misread Return as transcript ink.
