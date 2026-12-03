# Plan — native Windows support for tui-voice

Status: **not implemented** (saved 2026-11-21, at the owner's request, by a
planning subagent; no source, test or config file was changed).
Scope: add native Windows (win32, CPython 3.10–3.13) as a third supported
platform family next to WSL2 and native Linux, without regressing either.
Everything in this plan stays inside this plugin. No ad-hoc external scripts
or machine-specific configuration.

Read-only probes run while planning (on the Windows host, CPython 3.12.0,
`sys.platform == 'win32'`):

- `socket.AF_UNIX` **does not exist** in Windows CPython.
- `signal.SIGUSR1` **does not exist**; `signal.SIGTERM`/`SIGINT` constants do.
- `os.fchmod`, `os.getuid`, `os.geteuid`, `os.sched_getaffinity` **do not exist**.
- `os.execv` exists (different semantics: spawn + replace, not exec).

These are hard import/runtime failures, not style concerns; every affected
call site is listed in §1.2.

Owner rules that bind this work: `rules.md` (product contract — footer layout,
manual dictation, graceful second press, no cloud, deterministic provisioning,
multi-OS testing with named untested families) and the machine-global plugin
portability rules (no machine-specific absolute paths, no usernames in code,
no visible console windows from child processes on Windows, state under the
platform data directory with env overrides).

---

## 1. Current architecture and what is POSIX-bound

### 1.1 Process map

```
OpenCode TUI (Node, tui.tsx)
  ├─ spawn per turn ─► voice_helper.py <devices|record|dictate|say|play|warm|doctor>
  │                      ├─ spawn ─► ffmpeg capture (WSL2: dshow; Linux: pulse/alsa)
  │                      │            16 kHz mono s16le → stdout pipe (no audio file)
  │                      ├─ thread ─► LiveTranscriber (live_dictation.py)
  │                      │             one ASR request in flight, 8 s request cap
  │                      ├─ AF_UNIX ─► $XDG_RUNTIME_DIR/tui-voice/asr.sock
  │                      │            (stack/asr-worker.py, detached, idle-exit)
  │                      ├─ AF_UNIX ─► $XDG_RUNTIME_DIR/tui-voice/tts.sock
  │                      │            (tts_worker.py, detached, idle-exit)
  │                      ├─ spawn ─► player (WSL2: powershell SoundPlayer.PlaySync;
  │                      │            Linux: pw-play/paplay/aplay/ffplay/TUI_VOICE_PLAYER)
  │                      └─ cold import ─► SERVICE/web_voice.py (WebVoice fallback)
  ├─ spawn detached ─► voice_helper.py warm --start --kind asr|tts|both
  ├─ spawn detached ─► voice_helper.py doctor --install   (platform_deps.py)
  └─ spawn detached ─► setup_stack.py --install --json    (models, 3 venvs, adapters)

Control paths: TUI ──SIGTERM──► helper (timeouts, mute);
               TUI ──SIGUSR1──► helper `dictate` (graceful stop; sent only after
               the helper's 'starting' event handshake);
               helper ──'q' on ffmpeg stdin──► stops capture;
               helper ──shutdown op on worker socket──► worker exits.
```

Cross-process state:

| State | Location | Owner |
| --- | --- | --- |
| settings | OpenCode storage key `tui-voice` | `tui.tsx` |
| config file | `$TUI_VOICE_CONFIG` or `~/.config/tui-voice/config.json` | `voice_config.py` |
| stack (models, 3 venvs, adapters) | `$XDG_DATA_HOME/tui-voice` → `service/`, `voice/` | `setup_stack.py` |
| worker sockets + locks | `$XDG_RUNTIME_DIR/tui-voice/` (`asr.sock`, `tts.sock`, `warm.lock`, `*.lock`) | workers, helper |
| speech progress file | `$XDG_RUNTIME_DIR/tui-voice/speech-*.json` | `tui.tsx` / `say` |
| scratch WAVs | WSL2: Windows `%TEMP%`; Linux: `$XDG_RUNTIME_DIR/tui-voice/` | capture/playback, deleted after use |
| log | `$TUI_VOICE_LOG_DIR` or `~/.local/state/tui-voice/voice.log` | every Python module |

### 1.2 What is POSIX-bound and why

Classification: **import-time crash** (module cannot even be imported on win32),
**wrong branch** (runs but misbehaves), **runtime crash** (fails when the code
path executes).

| # | Item | Where (file:line, current) | Why it breaks on win32 |
| --- | --- | --- | --- |
| 1 | Platform detection has no Windows case | `audio_backend.py:56-71` `detect_platform()` | Reads `WSL_DISTRO_NAME`/`WSL_INTEROP`, then `/proc/version`; on native Windows both are absent → returns `LINUX`. Every downstream branch (ffmpeg discovery, capture args, playback, scratch) then picks the Linux path and fails. |
| 2 | `signal.SIGUSR1` registration | `voice_helper.py:158` | Import-time `AttributeError` on win32 (verified: no `SIGUSR1`). Also referenced at module level in `tests/test_helper_bugs.py:18`, `tests/test_tts_gpu.py:25`, `tests/tui_sim/fake_dictate.py:6` — those test modules cannot import on Windows. |
| 3 | Graceful dictation stop delivery | `tui.tsx:309-311` `child.kill("SIGUSR1")` | Node on Windows has no `SIGUSR1`; unsupported signals cannot deliver the graceful stop. The in-helper stop itself is portable (`'q'` on ffmpeg stdin, `voice_helper.py:139-153,479-488`) — only the delivery channel is not. rules.md requires the second press to stop gracefully and transcribe everything recorded so far. |
| 4 | AF_UNIX worker transport | `voice_helper.py:669`, `tts_worker.py:207,467`, `stack/asr_worker.py:81,165`, `tests/test_model_loading.py:221` | `socket.AF_UNIX` absent in Windows CPython (verified). The warm workers, `warm --status/--start/--stop`, `worker_request`, and the live worker-loop tests cannot run. |
| 5 | uid ownership/permission checks | `tts_worker.py:225-228,464`, `stack/asr_worker.py:155-163,186`, `audio_backend.py:522`, `platform_deps.py:168,250`, `setup_stack.py:142` | `os.getuid`/`os.geteuid` absent (verified). Socket-dir ownership guards, per-user lock/scratch dir names, and the root/sudo privilege probe all crash. |
| 6 | `os.fchmod` | `tts_worker.py:237,633` | Absent on win32 (verified); `--start` and `worker_lock` crash. |
| 7 | `stat.S_ISSOCK` cleanup guards | `tts_worker.py:464,575`, `stack/asr_worker.py:162,236` | Windows `st_mode` never carries the socket bit; stale-endpoint cleanup would mis-detect. (Moot if the Windows transport is not a filesystem socket — see §2.6.) |
| 8 | venv interpreter layout `bin/python` | `voice_config.py:125,136,145`, `setup_stack.py:234,273,476,599,627` | Windows venvs use `Scripts\python.exe`. The helper, worker, status and selftest resolution all point at nonexistent paths, so `python()` falls back and the stack looks missing. |
| 9 | Windows-host helpers are WSL-only | `voice_helper.py:161-195` `windows_env()`, `windows_temp()`, `run()` at `:202` (env for any `*.exe`), `audio_backend.py:96-157` `wslpath`/`cmd.exe`/`where.exe`/`_windows_variable` | On native Windows every child ends in `.exe`, so `run()` would demand a "Windows interop bridge" that does not exist. `_windows_variable`'s `wslpath` translation is WSL-only, but its WinGet-Links ffmpeg discovery glob and the dshow/powershell argv are exactly what native Windows needs. |
| 10 | Data/state/runtime roots are XDG-shaped | `voice_config.py:50-64`, `voice_helper.py:90-92,623-639`, `tts_worker.py:147-153`, `stack/asr_worker.py:50-52`, `tui.tsx:13-15` | `XDG_*` is unset on Windows; the fallbacks (`~/.local/share`, `~/.cache`, `~/.local/state`, `/tmp`) work only accidentally. The machine-global rule requires the platform data directory (`%LOCALAPPDATA%`) with env overrides, and `tui.tsx` literally defaults to `/tmp`. |
| 11 | Distro package provisioning | `platform_deps.py:43-75,166-179` | `FAMILIES` maps only Linux managers; `_privilege_prefix` calls `os.geteuid()` and `sudo`. Native Windows needs its own family, and must not need admin. |
| 12 | uv bootstrap has no Windows archive | `setup_stack.py:68-74` `UV_ARCHIVES` | Only `*-unknown-linux-gnu.tar.gz` is pinned. The no-compatible-Python fallback cannot work on Windows. |
| 13 | `platform_check()` treats non-Linux as supported silently | `setup_stack.py:159-183` | `sys.platform != 'linux'` → `None` ("supported"). The pinned wheels do publish win_amd64 builds, but this must be verified and stated, mirroring the musl/glibc refusal pattern. |
| 14 | Re-exec into the stack interpreter | `voice_helper.py:574-586` `os.execv` | `os.execv` exists on Windows (verified) but does not replace the process in the POSIX sense; argv/console semantics differ and the exit code path must be designed. |
| 15 | Detached worker start | `tts_worker.py:636`, `stack/asr_worker.py:274` `start_new_session=True` | POSIX-only setsid; Windows detachment needs `creationflags` (`DETACHED_PROCESS`/`CREATE_NEW_PROCESS_GROUP`), and CPython ignores `start_new_session` on win32 — must be verified and gated. |
| 16 | `/proc` reads | `audio_backend.py:44-48` (`/proc/version`), `tts_worker.py:161-168`, `stack/asr_worker.py:95-102` (`/proc/self/status` for RSS) | `/proc/version` feeds detection (covered by #1); the RSS reads already degrade to `None` gracefully — diagnostic only. |
| 17 | Console window flashing (machine-global rule) | every `subprocess.Popen`/`spawn` in the Python stack and `tui.tsx` | On Windows, children (ffmpeg, powershell, pip, python) can flash console windows when the parent has no console (e.g. the desktop app). The machine rule requires `CREATE_NO_WINDOW`/`windowsHide` on every spawn, both direct and nested. |
| 18 | `shutil.which('cmd.exe')`, `wslpath` probes | `audio_backend.py:98,112,148,454` | Only meaningful under WSL2; must stay gated to `PLATFORM == WSL2` after Windows becomes its own family. |

Portable already (no change needed): `live_dictation.py` (threads + struct),
`fcntl_compat.py` (msvcrt path, already shipped), WAV framing helpers
(`_frame`/`_recv_exact`/`send_frame`/`recv_frame` are stream-based, not
AF_UNIX-based), `wav_chunks`, `chunks`, model SHA-256 verification,
`platform_deps.check`/`ensure` report shape, `live_draft.ts`, `read_last.ts`
(verify only), the `stack/web_voice.py` cold path and `stack/voices.py`
(verify only), and `os.sched_getaffinity` fallbacks in
`voice_helper.py:63-66` / `stack/asr_worker.py:38-41` (guarded by
`AttributeError`).

### 1.3 Product contract touchpoints

`rules.md` names WSL2 + native Linux as the matrix and says warm workers are
"local AF_UNIX helpers". Adding Windows therefore needs an owner-approved
wording amendment (§8 open question 1): platform matrix gains native Windows;
"AF_UNIX" becomes "local IPC helpers (AF_UNIX on POSIX, an equally local
transport on Windows)". Nothing else in the contract changes; every footer,
dictation, read-aloud, privacy and deterministic-provisioning rule applies
verbatim to Windows.

---

## 2. Platform-abstraction design

Style constraint: the codebase is stdlib-only, function-per-concern, env-first
configuration. The design adds **one new module** and **narrow seams**; it does
not introduce a framework or a class hierarchy.

### 2.1 New module `host_platform.py` (stdlib only, single source of truth)

```
family()            -> 'windows' | 'wsl2' | 'linux'   (os.name == 'nt' → 'windows',
                                                       WSL env → 'wsl2', else 'linux';
                                                       container-on-WSL stays linux)
user_token()        -> str   (os.getuid() where it exists; else sanitized
                              getpass.getuser(); used ONLY for per-user dir names)
data_home()         -> Path  (POSIX: $XDG_DATA_HOME|~/.local/share — unchanged bytes;
                              win32: $LOCALAPPDATA; env override unchanged)
config_home()       -> Path  (POSIX: $XDG_CONFIG_HOME|~/.config — unchanged;
                              win32: $APPDATA)
state_home()        -> Path  (POSIX: $XDG_STATE_HOME|~/.local/state — unchanged;
                              win32: $LOCALAPPDATA)
runtime_dir()       -> Path  (POSIX: $XDG_RUNTIME_DIR|~/.cache — unchanged;
                              win32: $LOCALAPPDATA/tui-voice/runtime, per-user)
venv_python(dir)    -> Path  (dir/bin/python on POSIX; dir/Scripts/python.exe on win32)
spawn_flags()      -> int    (subprocess.CREATE_NO_WINDOW when os.name == 'nt' else 0)
windows_hide()      -> bool  (True when os.name == 'nt'; for Node parity docs)
```

`audio_backend.detect_platform()` keeps its name and tests, gains the `WINDOWS`
family and the `os.name == 'nt'` check **first**, and delegates the directory
answers to `host_platform` so there is exactly one place per decision.

### 2.2 Audio: one "Windows audio family", two host adapters

`WSL2` and `WINDOWS` share everything that is true of Windows audio, and differ
only in how they reach the Windows host:

| Concern | Shared implementation | WSL2 adapter | Native Windows adapter |
| --- | --- | --- | --- |
| device enumeration | `_dshow_devices` argv and parsing (`audio_backend.py:198-215`) | child env = `windows_env()` interop repair | child env = `None` |
| capture argv | `['-f','dshow','-rtbufsize','64M',…,'-i','audio='+device]` (existing WSL2 branch) | unchanged | unchanged |
| ffmpeg discovery | override → `ffmpeg.exe` via PATH/`where.exe` → WinGet Links/packages globs (`audio_backend.py:160-185`) | `_windows_variable` via cmd.exe + `wslpath` | read `%LOCALAPPDATA%`/`%ProgramFiles%` directly from the environment; plus the plugin-provisioned dir from §2.4 |
| playback | powershell `SoundPlayer.PlaySync` argv (existing WSL2 branch, `audio_backend.py:482-489`) | path translated with `wslpath -w` | path used as-is |
| scratch dir | private per-user dir | Windows `%TEMP%` via `windows_temp()` (unchanged) | `%TEMP%` via `tempfile.gettempdir()` |
| stop of capture | `'q'` on ffmpeg stdin (unchanged) | unchanged | unchanged |

Concretely, in `audio_backend.py` the branch condition
`if PLATFORM == WSL2` becomes `if PLATFORM in (WSL2, WINDOWS)` for the shared
rows above, and the WSL-only helpers (`windows_path`, `windows_cmd`,
`_windows_variable`, `powershell` discovery through cmd.exe,
`_where_exe`) stay gated to `PLATFORM == WSL2`. The existing golden test
`test_wsl_dshow_arguments_are_unchanged` must keep passing byte-identically.

### 2.3 Dependency provisioning (no admin, deterministic)

`platform_deps.py` gains a `windows` family with the same report/plan/install
shape as the Linux ones:

- Requirements on the windows family: `ffmpeg` (required) — `pactl`/`arecord`
  are not applicable, exactly like today's WSL2 reduction
  (`test_wsl_only_checks_ffmpeg` pattern).
- **Primary provisioning: pinned archive download**, mirroring the existing
  `bootstrap_uv` pattern in `setup_stack.py`: one fixed URL + exact byte size +
  SHA-256 recorded beside the uv pin, downloaded into
  `data_home()/tools/ffmpeg-<version>/`, hash-verified, atomic replace,
  idempotent rerun. No admin, no shell string, argv-only.
- Fallback (manual mode, when download is refused/offline): name the exact
  winget command as the manual fix, reusing the WSL2 wording; `TUI_VOICE_FFMPEG`
  keeps pointing at any user-supplied build.
- `_privilege_prefix()` is POSIX-only and stays so; the windows family has no
  privilege step at all (this is a feature, not a gap — record in doctor text).
- `_install_lock` / `install_lock` directories use `user_token()` instead of
  `os.getuid()` — POSIX path strings must stay byte-identical
  (`f'tui-voice-{os.getuid()}'` → `f'tui-voice-{user_token()}'` where
  `user_token()` returns `os.getuid()` on POSIX).
- Windows-only wrinkle to design in: downloaded `ffmpeg.exe` must be reachable
  as an absolute path; `audio_backend.ffmpeg()` gains the provisioned dir as a
  discovery candidate, before raising.

### 2.4 Model/venv layout

- `setup_stack.py`: every `directory / 'bin/python'` becomes
  `host_platform.venv_python(directory)` (five call sites, §1.2 #8).
- `create_venv` gets a Windows branch: `-m venv` works on CPython for Windows
  (ensurepip is bundled), `virtualenv`/uv fallbacks remain; `uv venv --seed`
  path needs the Windows uv archive pinned in `UV_ARCHIVES`
  (`x86_64-pc-windows-msvc` zip, SHA-256, zip unpack instead of tar.gz —
  refactor `bootstrap_uv`'s two unpack branches).
- `platform_check()` gains a Windows branch that says **supported** for
  win_amd64 after the M4 wheel verification, and refuses with the exact reason
  for unsupported cases (e.g. win32-on-ARM before wheels are verified), keeping
  the musl-style "refuse with an explanation" contract.
- Existing stacks: nothing moves. POSIX layout and paths are untouched; a
  Windows install creates `service/`, `voice/` fresh under `%LOCALAPPDATA%`.
- Adapter refresh: `write_adapters` currently keeps existing files
  (`setup_stack.py:408-419`). Because `stack/asr_worker.py` must change for the
  transport seam, add a content-hash comparison: a managed stack rewrites an
  adapter when the shipped source differs (still idempotent: the second run
  changes nothing). User-provided stacks are never touched, as today.

### 2.5 Runtime dirs, locking, state

- Sockets/locks/progress file move under `host_platform.runtime_dir()/tui-voice/`
  on Windows; on POSIX the `$XDG_RUNTIME_DIR` paths are unchanged.
- `fcntl_compat` already carries the msvcrt path; replace `os.fchmod(fd,…)`
  with `os.chmod(path,…)` (a no-op on win32, real on POSIX where the current
  behaviour is kept) — `tts_worker.py:237,633`.
- Ownership checks (`st_uid != os.getuid()`) become POSIX-only guards; on
  Windows the security boundary is the per-user `%LOCALAPPDATA%` ACL plus the
  transport token (§2.6). Keep a loud refusal if the runtime dir is not inside
  the user's profile.
- Log dir default on Windows: `%LOCALAPPDATA%/tui-voice/state/voice.log`;
  `$TUI_VOICE_LOG_DIR` override unchanged (open question 2 records the
  rules.md wording this implies).

### 2.6 IPC transport seam (the one genuinely new subsystem)

`socket.AF_UNIX` does not exist on Windows CPython (verified). The framing
layer is already transport-agnostic (length-prefixed JSON over
`sendall`/`recv`), so only socket creation, endpoint naming, liveness probes
and cleanup differ. Proposed seam — a tiny module `worker_transport.py`:

```
server_bind(name)    -> listening endpoint   (POSIX: AF_UNIX bind at runtime_dir,
                                              chmod 0600, uid checks — unchanged)
client_connect(name) -> connected socket     (POSIX: AF_UNIX connect)
describe(name)       -> str for status/CLI   (POSIX: the path; win32: the endpoint id)
alive(name)          -> bool                 (a status ping)
close(name)          -> cleanup              (POSIX: unlink socket file)
```

- **POSIX implementation is exactly today's behaviour** — same paths, same
  modes, same uid guards; `tts_worker.py`/`asr_worker.py`/`voice_helper.py`
  call the seam instead of `socket.socket(AF_UNIX, …)` directly.
- **Windows recommendation: loopback TCP** (`127.0.0.1`, ephemeral port,
  port + random token written to a file in the per-user runtime dir; client
  presents the token in the first frame). Rationale: pure stdlib (named pipes
  need ctypes/win32 API emulation), binds to loopback do **not** trigger the
  Windows Firewall prompt, and `select`/`MSG_PEEK`/`settimeout` semantics all
  carry over. The token replaces `SO_PEERCRED`, which is already optional in
  both workers (`peer_uid` returns `None` today on kernels without it).
- **Alternative: named pipes** (`\\.\pipe\tui-voice-…` with a current-user
  security descriptor) — stronger native access control, but needs a ctypes
  `CreateNamedPipe` server to stay stdlib-only. Deferred as hardening; the seam
  isolates the choice.
- rules.md's "local AF_UNIX helpers" wording is amended to keep the *intent*
  (local-only, per-user, optional); see open question 1.

### 2.7 Dictation stop control channel

- POSIX: unchanged — the TUI sends `SIGUSR1` after the `'starting'` handshake.
- Windows: the helper's `'starting'` event gains the control endpoint
  (`{'event':'starting','control':'<endpoint>'}`); the TUI sends a one-word
  `stop` control request through `worker_transport` (or a tiny dedicated
  control listener reusing the same seam) which calls `request_stop()`. The
  in-helper stop mechanics (`'q'` to ffmpeg stdin, buffering of an early stop)
  are already portable and shared.
- `signal.signal(SIGUSR1, …)` registration is gated to POSIX
  (`hasattr(signal, 'SIGUSR1')`), so `voice_helper.py` imports on win32.
- Hard-stop paths (timeouts, mute) already use `SIGTERM`; on Windows
  `Popen.terminate()` is a hard kill — acceptable for those paths, and the
  graceful path above covers the contract-critical case.

### 2.8 TUI (Node) seams in `tui.tsx`

- `helperPython()`: probe candidates in order — `$TUI_VOICE_PYTHON`, then
  `voice_config.py --python` executed with candidate interpreters
  `python3`, `python`, `py` (each probed with a `-c` no-op so the Windows
  Store alias, which exits nonzero, is rejected); the resolved
  `Scripts\python.exe` of the stack venv then wins once it exists, exactly
  like the POSIX flow.
- `SPEECH_DIR` / `LOG_DIR`: mirror `host_platform` defaults (win32:
  `%LOCALAPPDATA%`; POSIX: `$XDG_RUNTIME_DIR`/`$XDG_STATE_HOME` with today's
  exact fallbacks). No new env var; overrides unchanged.
- Every `spawn` gains `windowsHide: true` (Node cross-platform option; no
  POSIX effect) — machine-global rule; also verify `detached: true` +
  `unref()` behaviour for installers/workers on win32.
- Dictation stop dispatch per §2.7; `kill("SIGTERM")` retained for hard stops.

### 2.9 Module change map

| Module | Change | Size |
| --- | --- | --- |
| `host_platform.py` (new) | family, tokens, homes, venv paths, spawn flags | ~120 lines |
| `worker_transport.py` (new) | bind/connect/describe/alive/close per family | ~150 lines |
| `audio_backend.py` | `WINDOWS` family; share dshow/powershell/discovery with native win; POSIX branches untouched | medium |
| `platform_deps.py` | windows family + pinned-zip provisioning + token locks | medium |
| `setup_stack.py` | venv bin→seam, uv Windows pin, `platform_check` windows branch, adapter hash refresh | medium |
| `voice_config.py` | venv interpreter seam; win32 data/config defaults (env overrides unchanged) | small |
| `voice_helper.py` | signal gating, transport import, scratch/runtime dirs, `run()` env only on WSL2, re-exec spawn+exit on win32 | medium |
| `tts_worker.py` | transport seam, chmod for fchmod, POSIX-gated ownership checks, win32 detached flags | medium |
| `stack/asr_worker.py` | same as tts_worker (shipped adapter; existing stacks refresh via §2.4) | medium |
| `tui.tsx` | python discovery candidates, dirs, stop dispatch, `windowsHide` | small-medium |
| `tests/*` | new suites + skip-guards on import-impossible POSIX tests (§4) | medium |
| `docs/`, `INSTALL.md`, `README.md`, `HANDOFF.md` | supported-OS table, Windows quickstart, testing matrix | small |
| **Untouched** | `live_dictation.py`, `fcntl_compat.py`, `live_draft.ts`, `read_last.ts`, `stack/web_voice.py`, `stack/voices.py`, `stack/neural-models.json`, `stack/asr-models.json`, `package.json`, `opencode.json`, `tools/artifact_env.py` (POSIX-gated already), `docs/media/` | — |

---

## 3. Phased milestones with acceptance criteria

Every criterion names its own check. Commands are shown per OS; `python3` on
POSIX, `py -3` on Windows. Unit checks run from the repository root. A phase
is done only when its Windows row **and** both regression rows pass.

### M1 — Platform core, import safety, spawn hygiene

Windows is a first-class family; every module imports on win32; no visible
console windows.

| OS | Acceptance criteria (each with its check) |
| --- | --- |
| Windows | `py -3 -m py_compile <every .py in repo and stack/>` exits 0; `python -c "import voice_helper, tts_worker, setup_stack, platform_deps, audio_backend, voice_config"` exits 0 (today `voice_helper` dies on `SIGUSR1`); `py -3 voice_config.py --json` prints resolved win32 dirs (`%LOCALAPPDATA%`-rooted, `Scripts\python.exe`) and `config_error: null`; new `tests/test_host_platform.py`: family matrix (`os.name=='nt'` → windows; WSL env → wsl2; container → linux), `user_token`, `venv_python` goldens for both layouts; spawn-wrapper test asserts `CREATE_NO_WINDOW` on win32 and `0` on POSIX. |
| WSL2 | `python3 -m unittest discover -s tests` green with **zero edits to existing tests**; `python3 voice_config.py --json` output byte-identical to pre-M1 (golden diff); `python3 -m py_compile` clean. |
| Linux | Same suite green; specifically `test_environment_markers_detect_wsl2`, `test_container_on_a_wsl2_kernel_is_native_linux`, `test_proc_version_marker_detects_wsl2`, `test_plain_and_missing_proc_version_are_native_linux` unchanged and passing (detection contract frozen); scratch/lock dir names unchanged (`f'tui-voice-{uid}'`). |

### M2 — Native Windows capture and playback

Reuse the dshow/powershell family on native Windows.

| OS | Acceptance criteria |
| --- | --- |
| Windows | `py -3 voice_helper.py devices` lists real inputs and picks the automatic choice (same ordering rules as WSL2's `_wsl_mic_score`); `py -3 voice_helper.py record --seconds 3 --silence 0 --out <temp>\check.wav` produces a 16 kHz mono WAV via dshow with no console flash and no audio file left after `transcribe`; new `tests/test_windows_audio.py`: `capture_args`/`playback_command`/`ffmpeg`-discovery goldens for the windows family (mirror of the WSL2 goldens); `playback_command` returns the powershell argv for a native path. |
| WSL2 | `tests/test_audio_backend.py` green unchanged — `test_wsl_dshow_arguments_are_unchanged`, `test_wsl_ffmpeg_override_and_windows_paths`, `test_wsl_ffmpeg_uses_where_exe_without_hardcoded_profiles`, `test_powershell_override_reaches_playback` pass byte-identically; one manual `record` turn still works through the interop bridge. |
| Linux | Same suite green unchanged — `test_capture_arguments_use_pulse_or_alsa`, `test_linux_output_path_is_local`, `test_linux_ffmpeg_discovery_and_failure_message`, player-chain goldens (`test_pipewire_player_is_preferred_when_socket_exists`, `test_pulse_player_is_used_when_pipewire_socket_is_absent`, `test_alsa_then_ffplay_then_error`), `test_runtime_directory_is_private`, `test_missing_runtime_directory_uses_the_temp_directory`. |

### M3 — Worker IPC transport seam

Named-transport seam; POSIX AF_UNIX behaviour frozen.

| OS | Acceptance criteria |
| --- | --- |
| Windows | New `tests/test_transport_windows.py`: server bind → client connect → status → shutdown → cleanup on the win32 transport (loopback+token); `py -3 voice_helper.py warm --start` starts both workers detached (no console flash) and `warm --status` reports both answering; `py -3 voice_helper.py warm --stop` ends both, endpoint files removed; stale endpoint (worker killed) is detected and replaced on next start; `set_idle` applies in place (port of `test_model_loading.py` semantics). |
| WSL2 | `python3 -m unittest discover -s tests` green unchanged, including the real AF_UNIX worker loop in `tests/test_model_loading.py` (`test_a_running_worker_is_used_without_any_notice`, `test_a_short_limit_unloads_the_worker`, `test_polling_does_not_postpone_the_unload`); socket paths still `$XDG_RUNTIME_DIR/tui-voice/{asr,tts}.sock`, mode `0600` in a `0700` uid-owned dir (check with `ls -l` after `warm --start`). |
| Linux | Same checks as WSL2 (the AF_UNIX paths are identical on both); plus `tests/test_helper_bugs.py` worker-stop suite green unchanged (`test_stopping_an_absent_worker_is_silent`, `test_stop_reports_a_worker_that_still_answers_after_shutdown`, `test_warm_stop_exits_nonzero_when_worker_does_not_stop`). |

### M4 — Speech stack provisioning on Windows

`setup_stack.py` installs the pinned stack on win32.

| OS | Acceptance criteria |
| --- | --- |
| Windows | `py -3 setup_stack.py` (status) reports `supported: true`, win32 paths; `py -3 setup_stack.py --install --root <temp>\stack-root --selftest` completes: models hash-verified, three venvs with `Scripts\python.exe`, selftest imports `faster_whisper`/`kokoro_onnx` and synthesizes once; **second run idempotent**: every row `kept`, no bytes changed (rules.md gate); `py -3 voice_helper.py transcribe --wav <fixture.wav>` runs in the stack interpreter via the win32 re-exec path; `tests/test_setup_stack.py` + `tests/test_stack_ownership.py` green with the win32 layout (new venv-path goldens; `test_create_venv_bootstraps_uv_when_no_python_fits` extended with the Windows uv archive pin). |
| WSL2 | Both suites green unchanged; `python3 setup_stack.py` on the existing installed stack reports `ready` and touches nothing (no adapter rewrite without a source change); `test_shipped_manifests_are_pinned`, `test_manifest_paths_stay_inside_the_voice_directory`, `test_verified_archive_is_unpacked_to_an_executable` unchanged. |
| Linux | Same as WSL2 plus `test_musl_is_unsupported` / `test_old_glibc_is_unsupported` / `test_current_glibc_is_supported` unchanged (the linux `platform_check` branch is frozen); a new win32 refusal test mirrors the musl pattern for any unsupported Windows case. |

### M5 — OS dependency provisioning (ffmpeg) without admin

| OS | Acceptance criteria |
| --- | --- |
| Windows | On a machine without ffmpeg: `py -3 voice_helper.py doctor` lists only `ffmpeg` as required-missing with `manager: none` and the exact fix command; `doctor --install` downloads the pinned archive (SHA-256 verified, progress lines, atomic replace) into `data_home()/tools/`, needs **no elevation**, and a second run reports everything present and installs nothing (idempotence gate from rules.md); with `TUI_VOICE_AUTO_INSTALL=0` the report names the exact command and exits nonzero; `py -3 voice_helper.py devices` then succeeds using the provisioned ffmpeg. |
| WSL2 | `tests/test_platform_deps.py` green unchanged — `test_wsl_only_checks_ffmpeg`, `test_wsl_uses_winget_for_the_windows_build`, `test_wsl_without_winget_is_manual`, `test_wsl2_retry_refreshes_the_linux_package_index`; manual `doctor` still correct on the WSL2 host. |
| Linux | Full suite green unchanged — `test_debian_family`, `test_other_families`, `test_debian_command_is_an_argv_list`, `test_sudo_is_added_without_a_root_shell`, `test_missing_privileges_return_a_manual_command`, `test_debian_asks_for_the_venv_package_of_that_interpreter`; `_privilege_prefix` behaviour byte-identical. |

### M6 — Dictation end-to-end on Windows (control channel + TUI glue)

| OS | Acceptance criteria |
| --- | --- |
| Windows | Fresh TUI from outside the repo: `Ctrl+Alt+V`/`F9` starts capture (circle amber on PCM); speak several seconds → live partials revise in place; **second press stops gracefully at that point and the transcript of everything recorded so far lands in the draft, nothing sent** (rules.md gates — the exact contract that `SIGUSR1` carries on POSIX); typing before/inside/after dictated words never stops dictation; turn during a running reply queues and inserts on return; worker model-load notice shows while recording; no orphan `ffmpeg`/`python` processes after stop (check Task Manager / `tasklist | findstr ffmpeg`); no console window flashes when driven from the desktop app — record the verification in `~/.opencode/plan/portability-record.md` per the machine rule; `tests/live_draft.test.ts` + `tests/read_last.test.ts` pass under Node on win32 unchanged. |
| WSL2 | Full dictation gate from `docs/TESTING.md` still passes manually; `tests/tui_sim/drive.py` scenarios (`plain|type|mid|inside|load|idle`) still pass — the fake helper keeps its `SIGUSR1` contract; `test_helper_bugs.py` green (only its win32 import guard changed). |
| Linux | Same tui_sim scenarios green; `tests/test_live_dictation.py` green unchanged (`test_capture_streams_pcm_and_graceful_stop_without_audio_files`, `test_manual_toggle_survives_long_pause_and_old_turn_limit`, `test_stale_windows_bridge_is_repaired_only_in_child_environment` — proving the WSL interop repair still fires only on WSL2). |

### M7 — Read-aloud end-to-end on Windows

| OS | Acceptance criteria |
| --- | --- |
| Windows | Read-aloud On speaks a completed reply through the local speakers (Kokoro via the win32 transport, powershell playback); Off produces no `say` process; footer `🔊`→`🔇` stops the active `say` mid-speech and unmute resumes with `--start-chunk` at the interrupted chunk (progress file in the win32 runtime dir); `say --no-play` reports `warm_chunks`; explicit `TUI_VOICE_TTS_PROVIDER=migraphx` **fails loudly** with an actionable error naming the CPU default (no silent fallback — the existing `validate_backend` contract, new win32 test mirrors `test_missing_worker_only_uses_cold_path_in_cpu_mode` and `test_helper_rejects_gpu_provider_without_live_execution_proof`); no WAV remains after playback (`test_successful_say_also_removes_temp_audio` semantics). |
| WSL2 | `tests/test_helper_bugs.py` say suite green unchanged (`test_say_prefetches_without_reordering_chunks`, `test_say_creates_private_progress_directory`, `test_say_rejects_exhausted_resume_offset`); manual mute/resume gate from `docs/TESTING.md` still passes. |
| Linux | Same suites green; one real reply spoken through the detected Linux player chain (regression evidence row for the handoff). |

### M8 — Contract docs, matrix recording, handoff

| OS | Acceptance criteria |
| --- | --- |
| Windows | `INSTALL.md` + `README.md` carry a Windows quickstart (python.org CPython 3.10–3.13 or `py` launcher; no admin; ~1 GB models noted); `docs/TESTING.md` gains the per-OS matrix and this plan's checks; `docs/TROUBLESHOOTING.md` covers Defender/SmartScreen/Store-Python-alias/long-path items; `HANDOFF.md` entry names every OS family exercised and any not exercised (rules.md requires this). |
| WSL2 | Docs still describe WSL2 first-class; verification gates in `rules.md` (as amended per open question 1) all pass. |
| Linux | All gates from `rules.md` verification section pass unchanged on the existing development host: fresh-TUI footer, dictate insert without send, queued turn, settings dialog, read-aloud toggle, restart survival, `doctor` report, `setup_stack --install` idempotence. |

---

## 4. Regression strategy (Linux/WSL2 preserved and proven)

1. **No existing test is deleted or weakened.** The 192-test Python suite and
   the 15-test Node suite keep running on Linux/WSL2 with their current
   assertions. Edits to existing test files are limited to:
   - import-time capability guards on tests that **cannot even import** on
     win32 (`tests/test_helper_bugs.py`, `tests/test_tts_gpu.py` — module-level
     `signal.SIGUSR1`), expressed as
     `@unittest.skipUnless(hasattr(signal, 'SIGUSR1'), 'POSIX signals')` —
     capability-based, not platform-name-based, so they always run on POSIX;
   - one capability guard on the AF_UNIX live-worker loop in
     `tests/test_model_loading.py` (`hasattr(socket, 'AF_UNIX')`);
   - POSIX-only harness `tests/tui_sim/drive.py` (uses a pty and `/tmp`)
     gets a skip guard; Windows TUI automation stays manual (named in the
     handoff), never faked.
2. **Golden outputs freeze current behaviour.** New golden tests assert exact
   argv/path strings per family, so a Windows mistake cannot silently alter a
   Linux branch:
   - dshow capture argv — existing `test_wsl_dshow_arguments_are_unchanged`;
   - pulse/alsa argv — `test_capture_arguments_use_pulse_or_alsa`;
   - player chain — `test_pipewire_player_is_preferred_when_socket_exists`,
     `test_pulse_player_is_used_when_pipewire_socket_is_absent`,
     `test_alsa_then_ffplay_then_error`, `test_override_player_is_shlex_split_…`;
   - venv interpreter paths — new goldens for `bin/python` and
     `Scripts\python.exe`;
   - socket/lock/scratch dir names — POSIX goldens assert the exact
     `$XDG_RUNTIME_DIR` strings (backed by
     `test_runtime_directory_is_private`).
3. **CI-style matrix.** The repo currently verifies by hand on real hosts.
   Recommended minimum: a `python3/py -3 -m unittest discover -s tests` matrix
   executed on all three families before each milestone is called done, plus
   optionally a GitHub Actions matrix on `ubuntu-latest` + `windows-latest`
   (unit tests only — no models downloaded in CI; see open question 6).
   Every milestone commit records in `HANDOFF.md` which families ran.
4. **Rollback plan.**
   - Each milestone is an isolated commit series on a feature branch; the
     seams are additive, so `git revert` of the series restores the previous
     behaviour with no data migration (existing stacks are never rewritten
     except the hash-based adapter refresh, which re-runs idempotently).
   - Worst-case containment: a single `host_platform.family()` guard can
     report native Windows as unsupported with the exact reason (musl-style
     refusal) while WSL2/Linux keep working — the failure mode is loud, never
     a half-working Linux branch.
   - Adapter refresh safety: user-provided stacks are never modified (same
     rule as today); managed stacks only replace files whose content hash
     differs from the shipped source, and a refresh is idempotent.
   - Data safety: no existing path moves on POSIX; a Windows install creates
     fresh directories, so removing the feature branch removes nothing a
     POSIX user owns.

---

## 5. Risk register

| # | Risk | Impact | Mitigation | Check |
| --- | --- | --- | --- | --- |
| R1 | AF_UNIX absent on Windows CPython (verified) — workers cannot bind | Blocks all warm paths | `worker_transport.py` seam; loopback TCP + per-user token file (no firewall prompt on `127.0.0.1` binds); named pipes as later hardening; POSIX behaviour frozen by goldens | M3 tests; `warm --status` on win32 |
| R2 | `SIGUSR1` absent — graceful dictation stop cannot be delivered by signal | Violates rules.md "second press gracefully stops" | Control-endpoint in the `'starting'` event, handled through the same transport seam; POSIX keeps `SIGUSR1` | M6 gate: stop mid-speech, transcript complete, no send |
| R3 | `XDG_RUNTIME_DIR` has no Windows equivalent; wrong dir breaks socket/lock/progress placement | Wrong-branch failures | `runtime_dir()` seam: `$XDG_RUNTIME_DIR` unchanged on POSIX; `%LOCALAPPDATA%/tui-voice/runtime` on win32; per-user profile ACL is the boundary | dir listing + ACL check (`icacls`) in M3/M6 |
| R4 | venv layout `Scripts\python.exe` missed at a resolution point | Stack "missing" errors that look like install failures | One `host_platform.venv_python()` used by all five call sites + goldens | M4 idempotence + `voice_config.py --json` |
| R5 | ffmpeg dshow quirks on native Windows: duplicate/localized device names, exclusive device access, buffer sizing differ from the WSL path | Capture failures or choppy PCM | Same argv family as the proven WSL2 branch first (incl. `-rtbufsize 64M`, `-audio_buffer_size 50` streaming flag); `_dshow_devices` retry retained; document per-device overrides via `TUI_VOICE_MIC` | M2 real-hardware `record` gate |
| R6 | Playback backend: powershell `SoundPlayer.PlaySync` startup cost per chunk; execution-policy or AV interference | Choppy read-aloud on long replies | Prefetch already overlaps synthesis and playback; powershell argv identical to the proven WSL2 path; `ffplay -nodisp -autoexit` and `TUI_VOICE_PLAYER` remain overrides | M7 real reply; measure inter-chunk gap in `voice.log` |
| R7 | GPU TTS: MIGraphX is Linux/WSL-only; no native GPU path exists in the pinned stack | Feature gap, not a regression | Keep CPU the Windows default; explicit `migraphx` on Windows fails loudly (existing `validate_backend` contract); DirectML is a separate owner decision (open question 3) | M7 negative test |
| R8 | Long paths: deep venv `site-packages` (onnxruntime) under `%LOCALAPPDATA%` can exceed MAX_PATH 260 | pip/venv install failures | Keep the default root short (`%LOCALAPPDATA%\tui-voice`); measure deepest path after install; document registry LongPaths guidance, never change it automatically | M4: report deepest path length in the install log |
| R9 | Permissions/ACL: no uid model; `chmod` is advisory on win32 | Weaker "0600" guarantees than POSIX | Per-user profile ACL + transport token file (replaces `SO_PEERCRED`, already optional); refuse runtime dirs outside the user profile | `icacls` listing in M3 evidence |
| R10 | Defender/SmartScreen/AV: downloaded `ffmpeg.exe`, pip installs, and model blobs scanned or blocked; Store "python3" alias traps discovery | Installs stall or fail with confusing errors | Pinned, hash-verified downloads (deterministic); python discovery probes reject nonzero-exit Store aliases; troubleshooting doc; never auto-disable AV | M5 on a clean standard-user Windows account |
| R11 | Process cleanup: `terminate()` is a hard kill on Windows; detached workers could orphan after a TUI crash | Stale workers hold RAM/models | Workers already idle-exit and answer `shutdown`; stop path waits for endpoint disappearance (existing 50×0.1 s loop); ffmpeg watchdog exists; job objects noted as future hardening | Kill -9-equivalent test in M3; idle-exit measured |
| R12 | Package installation without admin: winget may be absent (LTSC/Server) or need agreements | Provisioning fails on clean machines | Pinned archive download into `data_home()` as primary (no admin, no winget); winget only as the manual fallback text | M5 on a machine without winget |
| R13 | `os.execv` re-exec semantics differ on Windows | First-run helper stays in the wrong interpreter | Spawn-target-then-exit-with-child-code on win32, gated by the existing `TUI_VOICE_REEXEC` once-guard; stub-venv test ports `test_stack_not_ready.py` | M4 stub venv test |
| R14 | Console window flashes from every spawn on win32 (machine rule violation) | Cosmetic + rule breach, worst from the desktop app | `CREATE_NO_WINDOW`/`windowsHide` on every direct and nested spawn; verification recorded in `~/.opencode/plan/portability-record.md` | M1 wrapper test; M6 desktop-app check |
| R15 | Windows ARM64: uv archive exists but speech-wheel coverage is unverified | Wrong-platform installs | `platform_check` refuses with an exact reason until wheels are verified (mirrors musl handling) | M4 refusal test |
| R16 | Existing managed stacks don't pick up the new `asr-worker.py` (adapters are "kept") | Win32-capable helper talks to a POSIX-only worker | Hash-based adapter refresh for managed stacks only; user stacks untouched; worker protocol is version-tolerant (`set_idle` fallback already handles older workers) | M4 second-run idempotence + refresh test |

---

## 6. Test matrix

Suites: 192 Python tests across 10 files, 15 Node tests across 2 files
(current counts). Legend: **shared** = runs on all families;
**posix-gated** = capability-guarded, always runs on Linux/WSL2;
**win32-gated** = new, runs only where the capability exists.

| Feature | Windows check | WSL2 check | Linux check | Gating |
| --- | --- | --- | --- | --- |
| Platform detection | `test_host_platform.py`: family matrix | `test_environment_markers_detect_wsl2`, `test_proc_version_marker_detects_wsl2` | `test_container_on_a_wsl2_kernel_is_native_linux`, `test_plain_and_missing_proc_version_are_native_linux` | shared + existing unchanged |
| Device enumeration | `test_windows_audio.py` goldens + `devices` manual gate | `_dshow_devices` via interop (manual `devices`) | `test_pulse_json_marks_monitor_sources`, `test_automatic_selection_prefers_hardware_microphone`, `test_short_and_alsa_fallbacks`, `test_no_enumeration_falls_back_to_default_source` | shared (goldens per family) |
| Capture argv | win32 dshow goldens | `test_wsl_dshow_arguments_are_unchanged` | `test_capture_arguments_use_pulse_or_alsa`, `test_capture_backend_can_be_forced` | shared |
| ffmpeg discovery | provisioned-dir + PATH goldens | `test_wsl_ffmpeg_uses_where_exe_without_hardcoded_profiles`, `test_wsl_ffmpeg_override_and_windows_paths` | `test_linux_ffmpeg_discovery_and_failure_message` | shared |
| Playback | powershell goldens + M7 gate | `test_powershell_override_reaches_playback` | `test_pipewire_player_is_preferred_…`, `test_pulse_player_is_used_…`, `test_alsa_then_ffplay_then_error`, `test_override_player_is_shlex_split_…`, `test_player_placeholder_can_appear_anywhere` | shared |
| Scratch dir | `%TEMP%` goldens | `windows_temp` manual | `test_runtime_directory_is_private`, `test_missing_runtime_directory_uses_the_temp_directory` | shared |
| Worker transport | `test_transport_windows.py` (bind/status/shutdown/cleanup/stale/token) | `test_model_loading.py` real AF_UNIX loop (`test_a_running_worker_is_used_without_any_notice`, `test_a_short_limit_unloads_the_worker`, `test_polling_does_not_postpone_the_unload`) | same | win32-gated new; `test_model_loading.py` posix-gated |
| Worker control CLI | `warm --start/--status/--stop` on win32 | `test_stopping_an_absent_worker_is_silent`, `test_stop_reports_a_worker_that_still_answers_after_shutdown`, `test_warm_stop_exits_nonzero_when_worker_does_not_stop`, `test_warm_restart_refuses_to_report_success_when_stop_fails` | same | shared |
| Config resolution | win32 dir goldens in `test_voice_config.py` additions | `test_home_fallbacks_when_xdg_is_unset`, `test_service_virtualenv_is_used_when_it_exists`, `test_worker_interpreters_prefer_their_own_venvs`, `test_missing_worker_venvs_fall_back_to_the_helper_interpreter` | same | shared |
| Stack provisioning | M4 idempotence + selftest + uv-win pin tests | `test_setup_stack.py`/`test_stack_ownership.py` full suites unchanged; `test_wsl_uses_winget_for_the_windows_build` (deps) | same + musl/glibc suite | shared |
| OS packages | win32 pinned-download tests + M5 gates | `test_wsl_only_checks_ffmpeg`, `test_wsl_without_winget_is_manual`, `test_wsl2_retry_refreshes_the_linux_package_index` | `test_debian_family`, `test_other_families`, `test_sudo_is_added_without_a_root_shell`, `test_missing_privileges_return_a_manual_command` | shared |
| Dictation engine | M6 end-to-end gates | `tests/test_live_dictation.py` full suite (`test_capture_streams_pcm_and_graceful_stop_without_audio_files`, `test_manual_toggle_survives_long_pause_and_old_turn_limit`, `test_stale_windows_bridge_is_repaired_only_in_child_environment`) | same | `test_live_dictation.py` shared; `tui_sim/drive.py` posix-gated |
| Helper behaviours | `test_helper_bugs.py` shared subset (silence timer, gain order, say chunking) via new win32-compatible fixtures | full `test_helper_bugs.py` incl. `test_sigterm_removes_partial_capture` | same | module-level `SIGUSR1` import guard makes the file posix-gated today; split the guard so shared cases run on win32 |
| TTS provider policy | win32 mirror of `test_missing_worker_only_uses_cold_path_in_cpu_mode`, `test_helper_rejects_gpu_provider_without_live_execution_proof` | `tests/test_tts_gpu.py` full suite | same | `test_tts_gpu.py` posix-gated (module-level `SIGUSR1`) |
| Composer drafting | `live_draft.test.ts`, `read_last.test.ts` under Node on win32 | same under Node | same | shared |
| First-run install | M4 stub-venv re-exec test on win32 | `tests/test_stack_not_ready.py` suite (`test_a_different_stack_interpreter_is_used`, `test_the_switch_happens_once`) | same | shared |
| Full product gates | rules.md verification section (fresh TUI, footer, dictate, settings, read-aloud, restart, doctor, idempotence) | same, as today | same | manual, recorded in `HANDOFF.md` per family |

Command matrix to run per family at each milestone gate:

- POSIX: `python3 -m unittest discover -s tests -v` (from repo root, via
  `tools/artifact_env.py` per `docs/STORAGE.md`), plus Node bundling for the
  `.test.ts` files.
- Windows: `py -3 -m unittest discover -s tests -v` (same discovery command;
  posix-gated cases report as skips, never as failures), plus the same Node
  runner for the shared TS suites.

---

## 7. Effort estimate and sequencing

Focused-day estimates (design+code+tests per milestone, excluding owner
hardware sessions):

| Phase | Estimate | Depends on |
| --- | --- | --- |
| M1 platform core | 0.5–1 d | — |
| M2 capture/playback | 1–2 d (+1 hardware session) | M1 |
| M3 transport seam | 2–3 d | M1 |
| M4 stack provisioning | 1–2 d (+network time) | M1, M3 |
| M5 ffmpeg provisioning | 1 d | M1, M2 |
| M6 dictation end-to-end | 1–2 d (+1 hardware session) | M2, M3 |
| M7 read-aloud end-to-end | 0.5–1 d | M3, M4 |
| M8 docs/handoff | 0.5 d | all |
| **Total** | **~8–13 focused days** + 2 owner Windows hardware sessions | |

Ship-first-with-least-risk: **M1 + M2 + M5** is the smallest genuinely useful
slice — `doctor`, `devices`, `record` and playback all work on a clean
Windows machine with deterministic, admin-free provisioning, while Linux and
WSL2 are untouched by construction (their branches are frozen by the golden
tests in the same change). The riskiest items are the transport seam (M3) and
the graceful dictation stop (M6); both are isolated behind narrow seams and
come after capture is proven, so a stalled M3 never blocks the M1+M2+M5
slice. M4 is independent of M6/M7 and can proceed in parallel with the
transport work once M1 lands.

---

## 8. Ownership and portability rules for the implementation

- Every change lives in this plugin: the two new modules, the seams in the
  existing files, `stack/asr_worker.py` (a shipped adapter source, still
  installed only by `setup_stack.py`), and docs. No external script, no
  `cli.json` edits beyond what the existing global-load contract already
  requires, no machine-specific config.
- No absolute home paths and no usernames anywhere: paths resolve from
  `__file__`, `~` expansion, `$XDG_*`, `%LOCALAPPDATA%`/`%APPDATA%`, and the
  existing `TUI_VOICE_*` env overrides at runtime. The Windows defaults in
  `host_platform.py` read the environment; they never embed a drive letter or
  profile name.
- Provisioning stays deterministic per rules.md: fixed allow-list, pinned
  versions, SHA-256 for every download (models today; uv today; ffmpeg and the
  win32 uv archive as new pins), argv-only commands, idempotent reruns,
  actionable errors naming the exact command, no cloud fallback ever.
- Windows child processes never show a console window (machine rule): every
  `subprocess` call gets `CREATE_NO_WINDOW` on win32, every Node `spawn` gets
  `windowsHide: true`; verification is recorded in
  `~/.opencode/plan/portability-record.md` at M6 time.
- Any behaviour difference is expressed in code as a platform decision inside
  the seams above — never as user-run scripts, hand-edited config, or
  documentation-only steps.

## Open questions recorded

1. **rules.md amendment (owner approval required):** add native Windows to the
   supported matrix and reword "local AF_UNIX helpers" to "local IPC helpers
   (AF_UNIX on POSIX; an equally local, per-user transport on Windows)". This
   plan proposes wording but rules.md is not changed here.
2. **Windows default roots:** keep `~/.config`/`~/.local` paths on Windows too
   (one behaviour everywhere, but conflicts with the machine-global
   platform-data-directory rule and leaves `rules.md`'s log path intact), or
   use `%APPDATA%`/`%LOCALAPPDATA%` (recommended; requires the rules.md log
   path wording to gain "platform-default state root" language with the
   `TUI_VOICE_LOG_DIR` override unchanged).
3. **Windows GPU TTS (DirectML):** out of scope here; does the owner want it
   as a future provider value alongside `cpu`/`migraphx`? Until then, an
   explicit `migraphx` request on Windows must keep failing loudly.
4. **Transport choice confirmation:** loopback TCP with a per-user token file
   is recommended (stdlib-only, no firewall prompt); named pipes are the
   stronger-ACL alternative but need a ctypes server. Owner confirmation of
   the recommendation, or preference for pipes-first?
5. **Adapter refresh policy:** hash-based automatic rewrite of changed
   adapters in *managed* stacks is recommended (idempotent); the alternative
   is a `setup_stack.py --refresh-adapters` manual step. Owner preference?
6. **CI:** should `jtmb/tui-voice` gain a GitHub Actions matrix
   (ubuntu-latest + windows-latest, unit tests only, no model downloads), or
   does the owner keep verifying manually per the handoff rules?
7. **Windows Python distributions:** python.org CPython 3.10–3.13 and the `py`
   launcher are proposed as supported; Store Python is rejected by the
   discovery probe (nonzero-exit alias). Confirm, and confirm that 3.12 is
   the reference version for the pinned-wheel verification in M4.
8. **Windows ARM64:** refused with an explanation until onnxruntime/
   ctranslate2 win-arm64 wheels are verified — same treatment as musl today.
   Confirm that x86_64-only for the first release is acceptable.
9. **ffmpeg pin source:** the plan requires a stable, versioned download URL
   with a fixed SHA-256 (same rule as the model manifests). Whether the pin
   comes from the gyan.dev versioned builds or the BtbN release assets is an
   implementation choice for M5; the acceptance check (hash-verified,
   idempotent, admin-free install) is independent of the vendor.
