# Voice embed colours

Both the chat orb and the floating orb need a transparent native surface.
`gui/init.js` converts the shared transparent surface to the eight-digit
RGBA string passed to Desktop. `tests/desktop_overlay.test.mjs` checks the
actual value received by both simulated embeds.

The native colour alone is not enough. `voice.css` sets the page background
on `:root`. The later Desktop-only `gui/orb.css` must match that selector's
specificity: `html` loses to `:root` and leaves an opaque square behind the
orb. Inspect computed backgrounds on both the document root and body, not
only the canvas. Host variables are optional; a separate embedded document
does not automatically inherit the chat's CSS variables or theme preference.

Change the document palette in `rust/web/voice.css`, not `gui/release.js`.
The host theme variables fall back to the original light and dark palette
when the embedded document runs without a theme. The gradient has separate
Voice colour variables. `tools/build_voice.py` reads the hashed stylesheet
and embeds it in both documents in `desktop_panel`.

Follow the guarded build and installation procedure in `NATIVE-INSTALL.md`.
Verify the release receipt before using the generated payload. Run
`node scripts/design-check.mjs` from the monorepo root **after** generation
so that the check covers the packaged stylesheet as well as the native view.
