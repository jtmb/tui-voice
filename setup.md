# Set up tui-voice

This is the executable checklist for an agent. It sets up Voice and its local
speech stack. The terminal interface (TUI) and Desktop use the same helper.
The owner controls microphone access and any alternate model source. Local
speech needs no account or API key.

[INSTALL.md](INSTALL.md) has more detail about the audio helpers and speech
stack. For Arch and Ubuntu, follow [Linux setup](#linux-setup-arch-and-ubuntu).

On stock OpenCode Desktop 2.6.5, Voice loads from global discovery as a
Psychoscript GUI plus the plugin's server half (RPC `tui-voice.desktop`).
Follow [Desktop 2.6.5 plugin installation](docs/NATIVE-INSTALL.md#opencode-desktop-265-plugin-current-stock-app)
for the release install (`tools/install_desktop_release.py`), reload and
verification; that path needs no native server patch.

To get the microphone and Live buttons **inside the message box** on Windows,
follow [Buttons in the message box](docs/NATIVE-INSTALL.md#buttons-in-the-message-box-windows).
It builds the installed OpenCode version with three small patches, keeps a
backup of the stock app and can be undone with one command. An OpenCode update
removes the buttons until it is repeated.

For the opt-in Rust Voice extension, use a separate **isolated** source
build of the native server 2.6.3. Follow
[Native Voice installation](docs/NATIVE-INSTALL.md) for the exact
revisions, preflight checks, application and rollback. Do not load the
earlier Voice pill alongside the native composer controls. Ordinary
speech stack setup does not patch Desktop or restart a shared server.

## What this changes

| Change | Where |
| --- | --- |
| Registers the checkout once | global OpenCode `plugins/` for Desktop or TUI, or one global `cli.json` entry for a TUI-only checkout outside discovery |
| Installs the verified Desktop 2.6.5 plugin release and `gui/release.js` | `<data home>/tui-voice/release` and the plugin's `gui/` directory via `tools/install_desktop_release.py` |
| Installs ffmpeg if missing | the plugin's `tools/` directory (Windows) or the distribution's package (Linux/WSL2) |
| Downloads speech models and creates three virtualenvs | `%LOCALAPPDATA%\tui-voice\{service,voice}` (Windows) or `~/.local/share/tui-voice/{service,voice}` |
| Writes a setup log | `~/.local/state/tui-voice/setup.log` (or the Windows state root) |
| Writes voices and their metadata | the plugin data directory, only if cloning is used |

The stack is about 500 MB of models and roughly 1.7 GB on disk once the
virtualenvs exist. A stack the owner provides is never deleted or pip-installed
into unless they pass `--force --force-user-stack`.

## Prerequisites

| Requirement | Check | Expected |
| --- | --- | --- |
| Windows 11 x64, WSL2 or native Linux | the host OS | one of these; Windows ARM64 and Alpine are refused for speech |
| OpenCode TUI with TUI plugin support | the TUI version | verified on v2.2.6 |
| Python 3.10–3.13 | `<python> --version` | a version in range |
| A working microphone and speakers | `<python> voice_helper.py devices` later | at least one input |
| glibc 2.28+ on x86_64/aarch64 (Linux) | `ldd --version` | 2.28 or newer |

The installer probes for a compatible Python and can fetch a pinned CPython 3.12
through `uv` when the host only has a newer one. `<python>` means `python` on
Windows (or `py -3`), and the Python 3 interpreter on PATH elsewhere.

## 1. Inspect (read-only)

```sh
<python> voice_config.py --json
<python> setup_stack.py
git -C . status --porcelain
```

Expected: `voice_config.py` prints the resolved directories and interpreters and
no `config_error`; `setup_stack.py` prints what is missing without installing
anything; the tree is clean.

## 2. Dry run (no writes)

1. Follow [the Voice registration rule](rules.md#placement). Use exactly one:
   Desktop uses global discovery; TUI-only use may use discovery or one global
   `cli.json` entry for a checkout outside discovery. Never register Voice
   per project. Check for old registrations, including legacy project-local
   ones, and show the owner what would be removed or added.

2. Show the owner the commands and download size, and get approval before
   changing any registration. Keep OpenCode closed for setup; do not open,
   reload or restart it or run live checks without separate owner approval.
   Do not ask about models unless the owner wants to use their own stack.

## 3. Apply

For global discovery, run from the approved Voice checkout. If it is already
in the global plugin directory, no link is needed. Otherwise, on Linux or WSL2
link it (do not copy it) and do not overwrite any existing link or directory:

```sh
voice_dir=$(pwd -P)
config_dir=${XDG_CONFIG_HOME:-"$HOME/.config"}/opencode
mkdir -p "$config_dir/plugins"
ln -sT "$voice_dir" "$config_dir/plugins/tui-voice"
```

On Windows use a junction, which needs no administrator rights:

```powershell
$pluginDir = Join-Path $HOME '.config/opencode/plugins'
New-Item -ItemType Directory -Path $pluginDir -Force
New-Item -ItemType Junction -Path (Join-Path $pluginDir 'tui-voice') -Target (Resolve-Path .)
```

For TUI-only use outside discovery, skip the link. Back up global `cli.json`
and merge one checkout directory path into its `plugins` array. Relative paths
resolve from `cli.json`. Do not add a server or project config entry.

Install the speech stack and wait for it to finish:

```sh
<python> setup_stack.py --install --selftest
```

Expected: the command prints `ready`; the self-test imports the speech engines
and synthesizes a sample without playing it. On Linux and WSL2 the distribution
package installer may need root or passwordless `sudo`; if neither is available
it stops and prints the exact command to run.

For an approved live check of a newly added TUI plugin path, use a fresh TUI
process. `/reload` is not enough; do not restart the shared service for a
terminal-only change.

## 4. Verify

```sh
<python> voice_config.py --json
<python> voice_helper.py devices
```

Expected: both stack directories with no `config_error`; at least one input
device listed and the first one is the automatic choice.

- **Global discovery:** with owner approval, run `opencode plugin list` and
  expect one Voice entry. In Desktop 2.6.5, after installing the release
  and reloading the server location and the window (View → Reload), check
  that `/api/plugin` reports `tui-voice` with `server`, `tui` and `gui`
  features active and that **Settings → Voice** shows the Voice page;
  then run the RPC checks in
  [Desktop 2.6.5 plugin installation](docs/NATIVE-INSTALL.md#opencode-desktop-265-plugin-current-stock-app).
  The inline composer buttons require the companion host patch and are
  not expected on a stock build.
- **Terminal-only `cli.json`:** inspect the file for one Voice checkout entry
  and check that the checkout is not also discovered. With owner approval,
  confirm a fresh TUI outside the checkout shows one Voice footer panel.
  Do not use the server's `opencode plugin list` for this route.

In an owner-approved TUI check:

- The rounded footer panel shows a status circle, a microphone and a speaker.
- With microphone permission, `F9` turns the circle amber and inserts
  recognised words into the message box while speaking.
- `F10` toggles read-aloud and stops current playback. Test audible playback
  only with owner permission.
- Dictation never sends the message; the draft stays until the owner sends it.

If a step fails, read [docs/TROUBLESHOOTING.md](docs/TROUBLESHOOTING.md) and the
log at `~/.local/state/tui-voice/voice.log`.

## 5. Roll back

1. Remove only the added discovery link or the entry from the global `cli.json`.
   If a checkout was placed directly in the discovery folder, move it out
   instead of deleting it. Preserve the checkout.
2. For terminal-only rollback, confirm the Voice entry is absent from
   `cli.json`; check that the footer is gone in a fresh TUI only with owner
   approval. For global discovery, check that the link or directory is gone
   and follow the [reload and verification steps below](#linux-setup-arch-and-ubuntu)
   only with approval.
3. Optionally remove `~/.local/state/tui-voice/` (logs). Remove the plugin data
   directory only if the owner wants the models and virtualenvs gone; setup can
   reinstall them.

Changing the registration method means removing the old one, never leaving both.

## Linux setup (Arch and Ubuntu)

1. **Prerequisites.** Use [OpenCode V2](https://opencode.ai/docs/); check
   `opencode --version`. The terminal plugin was previously verified on V2.2.6.
   On an up-to-date Arch system use `sudo pacman -S --needed git python`.
   On Ubuntu use `sudo apt update` then `sudo apt install git python3 python3-venv`.
   The local speech installer requires glibc 2.28 or newer on x86_64 or aarch64
   (`ldd --version`, `uname -m`). The speech environments use CPython 3.10–3.13.
   If the distro only ships a newer Python, keep that for the setup command; the
   installer can use `uv` to fetch CPython 3.12 for the private environments.
   It does not downgrade system Python.
2. **Inspect without installing.** From the Voice directory
   (`plugins/tui-voice-gui` in the monorepo), resolve a local interpreter and
   stop if it is missing or cannot print a Python 3 version. Keep these
   commands in the same shell:

   ```sh
   VOICE_PY=$(command -v python3 || command -v python)
   "$VOICE_PY" --version
   "$VOICE_PY" voice_config.py --json
   "$VOICE_PY" voice_helper.py doctor
   "$VOICE_PY" setup_stack.py
   ```

   Check the resolved paths and that there is no `config_error`. Before
   applying, note any existing user-owned stack and check the global config
   and discovery paths for duplicates. The managed install uses about
   500 MB of model downloads and 1.7 GB of disk space. Do not force or
   replace an owner-provided stack.
3. **Install local speech.** Keep the user's working PipeWire or PulseAudio
   session; the helper can fall back to ALSA. Let the
   [dependency installer](INSTALL.md#dependencies-are-detected-and-installed-for-you)
   choose the packages. `ffmpeg` is required on both distros; the optional
   audio tools are Arch `libpulse` or Ubuntu `pulseaudio-utils` for `pactl`,
   and `alsa-utils` on either. Use `--all` on `doctor --install` only if
   optional helpers are needed. If the helper cannot get package-manager
   privileges, it prints the exact install command; elevate only that
   package command, not the speech stack.

   ```sh
   "$VOICE_PY" voice_helper.py doctor --install
   "$VOICE_PY" setup_stack.py --install --selftest
   "$VOICE_PY" setup_stack.py --verify
   ```

   Expect `ready` and no missing or invalid files. The setup imports both
   engines and synthesizes silently; it does not exercise your microphone
   or speakers. The managed stack defaults to `$XDG_DATA_HOME/tui-voice`
   or `~/.local/share/tui-voice`. Leave GPU setup, cloned voices and Live
   Conversation off unless the owner explicitly chooses them.
4. **Build only in an inactive checkout.** Terminal-only setup needs no
   Node.js build. On Desktop 2.6.5, build and install the verified release
   with `tools/build_voice.py` and `tools/install_desktop_release.py` as in
   [Desktop 2.6.5 plugin installation](docs/NATIVE-INSTALL.md#opencode-desktop-265-plugin-current-stock-app);
   do that in the active checkout only when the owner approved installation.
   To run the local Node checks from source, use Node.js 24 LTS and npm
   (`node --version`, `npm --version`). On Arch use
   `sudo pacman -S --needed nodejs npm`; on Ubuntu use
   `sudo apt install nodejs npm` after refreshing package lists. If the distro
   version is too old, use [Node.js downloads](https://nodejs.org/en/download).
   Run from the Voice directory in a separate preflight checkout that is not
   registered or discovered by the running app:

   ```sh
   npm ci
   npm run check
   ```

   The check runs the Node, Python and Rust suites and removes its temporary
   state. It does not build, install or replace the Desktop plugin; the
   legacy `dist/gui-experimental.cjs` Vite/Solid bundle is no longer part of
   this plugin.
5. **Use exactly one registration.** For Desktop, use the official Linux
   OpenCode download (Ubuntu `.deb` or Arch AppImage for your architecture) and
   **global discovery only**. [OpenCode V2](https://opencode.ai/docs/plugins)
   discovers the approved checkout or its link under
   `$XDG_CONFIG_HOME/opencode/plugins/` (default `~/.config/opencode/plugins/`).
   Use the link commands above from that checkout if needed, not from the
   preflight copy. This also registers the TUI part. For TUI-only use outside
   discovery, the alternative is one directory entry in global
   [`cli.json`](https://opencode.ai/docs/cli/plugins), relative to that file if
   not absolute. Never use both, add a server `opencode.json(c)` or project
   plugin entry for Voice, or register it on a remote server.
6. **Verify locally.** Resolve the installed helper interpreter and check it
   prints a version before running the device check:

   ```sh
   HELPER_PY=$("$VOICE_PY" voice_config.py --python)
   "$HELPER_PY" --version
   "$HELPER_PY" voice_helper.py devices
   ```

   Expect at least one input on a machine with a microphone. For global
   discovery only, run `opencode plugin list` with owner approval and expect
   one `tui-voice` registration. If a reload is needed, get approval and warn
   first: it rebuilds every loaded location and may cancel other chats'
   pending permissions or forms. Run
   `opencode api post /api/location/reload` (expect HTTP 204) and check
   `opencode plugin list` again, even if reload reports an error. Announce a
   restart and use `opencode service restart` only if reload did not refresh
   the server-loaded plugin and the owner approves the needed restart; then
   recheck the list.

   For the terminal-only `cli.json` route, check for exactly one Voice
   checkout entry and no discovery registration. With owner approval, verify
   the footer in a fresh TUI outside the checkout. Do not use the server's
   `opencode plugin list` or restart the shared service for this route.

   In an approved TUI check, expect one microphone and one speaker control.
   With the owner's microphone permission, start and stop dictation using
   `F9` (or **Dictation**'s configured shortcut); expect text in the draft and
   no send. `F10` (or the configured read-aloud toggle) changes the speaker
   state. On Desktop, check **Settings → Voice** if separately approved;
   test the microphone or audible playback only with owner permission.
   No model call is needed to check installation.
7. **Rollback.** Unlink only the link created for this setup or remove only
   the `cli.json` entry you added. If you placed a checkout directly in the
   discovery folder, move it out without deleting it. Preserve the checkout
   and remove only a disposable preflight checkout you created. For the
   terminal-only route, check that the Voice entry is
   gone from `cli.json`; with owner approval, check that the footer is gone
   in a fresh TUI. For global discovery, with owner approval, verify removal
   with `opencode plugin list` and reload with the same warning if needed.
   Preserve shared audio packages, settings, and any user-owned stack. Keep
   the managed models and logs by default.

**Limit:** the [recorded Arch and Ubuntu 24.04 container checks](HANDOFF.md)
covered installing the helper and transcribing a fixture, not physical
microphone or speaker use. Packaged Linux Desktop behaviour and native
audio on these distros are unverified. The downloadable Windows Vulkan
transcription helper and Windows audio backends are not Linux steps.

## What this does not do

- It does not upload audio, use a cloud speech service or create an account.
- It does not install a GPU stack: Vulkan ASR and cloned voices are separate,
  optional scripts named in INSTALL.md.
- It does not prove that the packaged Desktop plugin, microphone or playback
  works on a specific machine.
