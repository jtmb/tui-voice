#!/usr/bin/env -S python3 -B
"""Run a development command with generated output on the authorized H drive.

On native Windows this verifies the fixed, distinct H volume without WSL;
on WSL2 it verifies the H mount with `findmnt`. No dependency install, service startup,
migration or automatic cleanup occurs. `--reserve-bytes` is the caller's
estimated *additional* peak, not a disk quota.

Optional `TUI_VOICE_WINDOWS_LOCALAPPDATA` / `TUI_VOICE_WINDOWS_TEMP` include
Windows-side legacy paths in the inventory; nothing user-specific is hardcoded.
"""

import argparse
import ctypes
import json
import os
from pathlib import Path
import shlex
import shutil
import stat
import subprocess
import sys
import time

REPO = Path(__file__).resolve().parents[1]
IS_WINDOWS = os.name == "nt"
H_ROOT = Path("H:/" if IS_WINDOWS else "/mnt/h")
C_ROOT = Path("C:/" if IS_WINDOWS else "/mnt/c")
PROJECT = H_ROOT / "AgentArtifacts/projects/tui-voice"
RUN = PROJECT / "runs/storage-setup-20261114"
LIMIT = 100_000_000_000
MIN_FREE_BYTES = 15 * 1024**3
METADATA_ALLOWANCE = 65_536
RUST_MIN_FREE = 50_000_000_000
RUST_MAX_PEAK = 50_000_000_000


def legacy_paths():
    paths = [
        REPO / "__pycache__",
        REPO / "tests/__pycache__",
        REPO / "tools/__pycache__",
        REPO / ".ruff_cache",
        Path.home() / ".local/state/tui-voice",
        Path.home() / ".npm/_npx/821a89c635d995f5",
    ]
    getuid = getattr(os, "getuid", None)
    if getuid is not None:
        paths.append(Path(f"/run/user/{getuid()}/tui-voice/tts-startup.log"))
    windows_local = os.environ.get(
        "LOCALAPPDATA" if IS_WINDOWS else "TUI_VOICE_WINDOWS_LOCALAPPDATA"
    )
    if windows_local:
        paths.append(Path(windows_local) / "tui-voice/gpu-remediation")
    windows_temp = os.environ.get("TEMP" if IS_WINDOWS else "TUI_VOICE_WINDOWS_TEMP")
    if windows_temp:
        paths.extend(
            Path(windows_temp) / name
            for name in (
                "sd-04s-speech.wav",
                "sd-1s-speech.wav",
                "sd-gain.wav",
                "sd-gain2.wav",
            )
        )
    return tuple(paths)


LEGACY = legacy_paths()
# Attribution of this existing shared cache is unresolved. Charge the entire
# footprint conservatively rather than silently exempting project-owned wheels.
SHARED_GUARD = Path.home() / ".cache/uv"


def is_link(st):
    return stat.S_ISLNK(st.st_mode) or bool(
        getattr(st, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def require_plain_path(path, *, must_exist=False):
    """Reject links and junctions in ancestors, even if the leaf is missing."""
    for entry in (*reversed(path.parents), path):
        try:
            st = entry.lstat()
        except FileNotFoundError:
            if must_exist:
                raise
            continue
        if is_link(st):
            raise RuntimeError(
                f"Reconcile linked or redirected path before use: {entry}"
            )


def windows_apparent_bytes(path):
    require_plain_path(path)
    try:
        root = path.lstat()
    except FileNotFoundError:
        return 0
    total = 0
    pending = [(path, root)]
    while pending:
        entry, st = pending.pop()
        if is_link(st):
            raise RuntimeError(f"Reconcile reparse point before accounting: {entry}")
        total += st.st_size
        if stat.S_ISDIR(st.st_mode):
            with os.scandir(entry) as children:
                pending.extend(
                    (child.path, child.stat(follow_symlinks=False))
                    for child in children
                )
        elif not stat.S_ISREG(st.st_mode):
            raise RuntimeError(f"Cannot account for a special file: {entry}")
    return total


def apparent_bytes(path):
    if IS_WINDOWS:
        return windows_apparent_bytes(path)
    try:
        path.lstat()
    except FileNotFoundError:
        return 0
    if path.is_symlink():
        raise RuntimeError(f"Reconcile linked accounting path before use: {path}")
    # No link following. A timeout/error is a failed budget check, not zero.
    result = subprocess.run(
        ["du", "-sb", "--", str(path)],
        check=True,
        capture_output=True,
        text=True,
        timeout=30,
    )
    return int(result.stdout.split("\t", 1)[0])


# WSL reports the Windows drive as `H:` (drvfs) or `H:\` (9p, newer WSL); both
# name the same drive. Any other drive letter, a Linux block device, or a bare
# directory under /mnt/h is still refused.
H_SOURCES = ("H:", "H:\\")
WINDOWS_DRIVE_FSTYPES = ("9p", "drvfs")


def is_h_mount(mount):
    return (
        mount.get("target") == "/mnt/h"
        and mount.get("source") in H_SOURCES
        and mount.get("fstype") in WINDOWS_DRIVE_FSTYPES
    )


def verify_h_mount():
    if IS_WINDOWS:
        h_volume = windows_fixed_volume(H_ROOT)
        c_volume = windows_fixed_volume(C_ROOT)
        if h_volume.casefold() == c_volume.casefold():
            raise RuntimeError("Refusing H: mapped to the C: volume")
        for root in (PROJECT, RUN):
            require_plain_path(root, must_exist=True)
            if not root.is_dir() or root.resolve(strict=True) != root:
                raise RuntimeError(f"Artifact directory is linked or has moved: {root}")
        return {
            "target": str(H_ROOT),
            "source": h_volume,
            "fstype": "windows-fixed-volume",
        }
    result = subprocess.run(
        ["findmnt", "-J", "-T", "/mnt/h", "-o", "TARGET,SOURCE,FSTYPE"],
        check=True,
        capture_output=True,
        text=True,
        timeout=10,
    )
    mount = json.loads(result.stdout)["filesystems"][0]
    if not is_h_mount(mount):
        raise RuntimeError(f"Refusing non-H output mount: {mount}")
    if PROJECT.resolve() != PROJECT or RUN.resolve() != RUN:
        raise RuntimeError("Artifact root is linked or has moved; reconcile first")
    return mount


def windows_fixed_volume(root):
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    drive_type = kernel.GetDriveTypeW
    drive_type.argtypes = (wintypes.LPCWSTR,)
    drive_type.restype = wintypes.UINT
    volume_name = kernel.GetVolumeNameForVolumeMountPointW
    volume_name.argtypes = (wintypes.LPCWSTR, wintypes.LPWSTR, wintypes.DWORD)
    volume_name.restype = wintypes.BOOL
    dos_device = kernel.QueryDosDeviceW
    dos_device.argtypes = (wintypes.LPCWSTR, wintypes.LPWSTR, wintypes.DWORD)
    dos_device.restype = wintypes.DWORD
    buffer = ctypes.create_unicode_buffer(32768)
    if (
        drive_type(str(root)) != 3
    ):  # DRIVE_FIXED: reject network/removable/missing roots.
        raise RuntimeError(f"Not a fixed Windows drive: {root}")
    if not dos_device(root.drive, buffer, len(buffer)):
        raise ctypes.WinError(ctypes.get_last_error())
    if not buffer.value.casefold().startswith("\\device\\harddiskvolume"):
        raise RuntimeError(f"Refusing an aliased or substituted Windows drive: {root}")
    if not volume_name(str(root), buffer, len(buffer)):
        raise ctypes.WinError(ctypes.get_last_error())
    return buffer.value


def carried_wsl_usage():
    # Native Windows cannot measure WSL-home files without starting WSL.
    # Charge the entire prior inventory (even its H/native rows) plus headroom
    # instead of treating those unmeasured paths as zero.
    receipt = RUN / "receipts/storage-report.json"
    require_plain_path(receipt, must_exist=True)
    data = json.loads(receipt.read_text(encoding="utf-8"))
    if (
        not isinstance(data, dict)
        or not isinstance(data.get("mount"), dict)
        or not is_h_mount(data["mount"])
    ):
        raise RuntimeError(
            "The carry-forward receipt does not identify the authorized H mount"
        )
    root = data.get("windows_h_root")
    if not isinstance(root, str) or root.casefold() != str(RUN).casefold():
        raise RuntimeError(
            "The carry-forward receipt describes a different artifact root"
        )
    prior_budget = data.get("budget")
    charge = (
        prior_budget.get("charged_bytes") if isinstance(prior_budget, dict) else None
    )
    if type(charge) is not int or charge <= 0:
        raise RuntimeError("The carry-forward receipt has no valid prior charge")
    return {
        "receipt": str(receipt),
        "receipt_bytes": charge,
        "reserved_bytes": charge + MIN_FREE_BYTES,
    }


def inventory():
    rows = [
        {
            "path": str(PROJECT),
            "apparent_bytes": apparent_bytes(PROJECT),
            "classification": "all H project runs/caches",
        }
    ]
    rows.extend(
        {
            "path": str(p),
            "apparent_bytes": apparent_bytes(p),
            "classification": "legacy generated; preserve pending safety/disposition",
        }
        for p in LEGACY
    )
    guard = apparent_bytes(SHARED_GUARD)
    native_cache = []
    if IS_WINDOWS:
        candidates = [os.environ.get("UV_CACHE_DIR")]
        if local := os.environ.get("LOCALAPPDATA"):
            candidates.append(str(Path(local) / "uv/cache"))
        seen = {SHARED_GUARD}
        for candidate in candidates:
            if not candidate:
                continue
            path = Path(candidate)
            if not path.is_absolute():
                path = REPO / path
            if path in seen or path.is_relative_to(PROJECT):
                continue
            seen.add(path)
            native_cache.append(
                {"path": str(path), "apparent_bytes": apparent_bytes(path)}
            )
    carried = carried_wsl_usage() if IS_WINDOWS else None
    known = sum(row["apparent_bytes"] for row in rows)
    charge = known + guard + sum(row["apparent_bytes"] for row in native_cache)
    if carried:
        charge += carried["reserved_bytes"]
    return {
        "project_paths": rows,
        "known_generated_bytes": known,
        "shared_cache_guard": {"path": str(SHARED_GUARD), "apparent_bytes": guard},
        "native_shared_caches": native_cache,
        "wsl_carry_forward": carried,
        "charged_bytes": charge,
        "limit_bytes": LIMIT,
        "accounting": (
            "apparent bytes plus WSL carry-forward reserve; not a physical quota"
            if IS_WINDOWS
            else "du apparent bytes, no symlink following; not physical quota enforcement"
        ),
    }


def check_reserves(reserve):
    """Keep C's safety floor and H's floor after the full additional peak."""
    c_free = shutil.disk_usage(C_ROOT).free
    h_free = shutil.disk_usage(H_ROOT).free
    planned = reserve + METADATA_ALLOWANCE
    if c_free < MIN_FREE_BYTES:
        raise RuntimeError(
            f"C reserve below 15 GiB: free={c_free}, required={MIN_FREE_BYTES}"
        )
    if h_free - planned < MIN_FREE_BYTES:
        raise RuntimeError(
            f"H remaining reserve below 15 GiB: free={h_free}, "
            f"planned={planned}, required_remaining={MIN_FREE_BYTES}"
        )
    return {
        "floor_bytes_each_drive": MIN_FREE_BYTES,
        "C_free_bytes": c_free,
        "H_free_bytes": h_free,
        "H_remaining_after_planned_bytes": h_free - planned,
    }


def rust_admission(reserve, usage):
    """Rust adds a toolchain and caches; enforce the stricter project policy."""
    planned = reserve + METADATA_ALLOWANCE
    if planned + usage["charged_bytes"] > RUST_MAX_PEAK:
        raise RuntimeError("Rust output exceeds the 50 GB combined ceiling")
    for label, root, extra in (("checkout", REPO, 0), ("output", RUN, planned)):
        available = shutil.disk_usage(root).free
        if available - extra < RUST_MIN_FREE:
            raise RuntimeError(
                f"Rust {label} reserve below 50 GB: free={available}, "
                f"additional required={RUST_MIN_FREE + extra - available}"
            )


def environment(*, report=False, rust=False):
    env = os.environ.copy()
    # npm prefers lowercase aliases in some child contexts. Remove conflicting
    # inherited aliases and use one consistent uppercase Windows/WSL contract.
    for name in ("npm_config_cache", "npm_config_logs_dir", "npm_config_offline"):
        env.pop(name, None)
    locations = {
        "TUI_VOICE_ARTIFACT_ROOT": RUN,
        "TUI_VOICE_BUILD_DIR": RUN / "build",
        "TUI_VOICE_TEST_OUTPUT_DIR": RUN / "test-output",
        "GUI_HARNESS_EVIDENCE_DIR": RUN
        / f"test-output/gui-harness-{os.getpid()}-{time.time_ns()}",
        "TMPDIR": RUN / "tmp",
        "TMP": RUN / "tmp",
        "TEMP": RUN / "tmp",
        "XDG_CACHE_HOME": RUN / "cache",
        "XDG_STATE_HOME": RUN / "state",
        "TUI_VOICE_LOG_DIR": RUN / "state/tui-voice",
        "PYTHONPYCACHEPREFIX": RUN / "cache/pycache",
        "RUFF_CACHE_DIR": RUN / "cache/ruff",
        "UV_CACHE_DIR": RUN / "cache/uv",
        "PIP_CACHE_DIR": RUN / "cache/pip",
        "NPM_CONFIG_CACHE": RUN / "cache/npm",
        "NPM_CONFIG_LOGS_DIR": RUN / "logs/npm",
        # Build children only: the parent environment/user AppData are untouched.
        "APPDATA": RUN / "build-appdata/roaming",
        "LOCALAPPDATA": RUN / "build-appdata/local",
    }
    if rust:
        locations.update(
            {
                "CARGO_HOME": RUN / "cache/cargo",
                "RUSTUP_HOME": RUN / "cache/rustup",
                "CARGO_TARGET_DIR": RUN / "build/rust-target",
                "TRUNK_STAGING_DIR": RUN / "build/web-stage",
                "TRUNK_BUILD_DIST": RUN / "build/web-dist",
            }
        )
        env["CARGO_NET_OFFLINE"] = "true"
        # The installer never edits the user's PATH. Select only the
        # accounted toolchain for this process and its build children.
        env["PATH"] = (
            str(locations["CARGO_HOME"] / "bin") + os.pathsep + env.get("PATH", "")
        )
    for key, path in locations.items():
        if IS_WINDOWS:
            require_plain_path(path)
        if path.resolve() != path or not path.is_relative_to(PROJECT):
            raise RuntimeError(f"Linked or escaped destination: {path}")
        if not report and key != "GUI_HARNESS_EVIDENCE_DIR":
            path.mkdir(parents=True, exist_ok=True, mode=0o700)
            if not os.access(path, os.W_OK):
                raise RuntimeError(f"Unwritable destination: {path}")
        env[key] = str(path)
    # Main/test imports need no cache; explicit py_compile still uses the prefix.
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    env["COVERAGE_FILE"] = str(RUN / "test-output/.coverage")
    args = [
        "--basetemp",
        str(RUN / f"tmp/pytest-{os.getpid()}"),
        "-o",
        f"cache_dir={RUN / 'cache/pytest'}",
    ]
    # pytest parses PYTEST_ADDOPTS with shlex even on Windows.
    pytest_routes = shlex.join(
        [arg.replace("\\", "/") for arg in args] if IS_WINDOWS else args
    )
    env["PYTEST_ADDOPTS"] = " ".join(
        filter(None, (env.get("PYTEST_ADDOPTS"), pytest_routes))
    )
    # Explicit output flags remain required for tools such as esbuild.
    # Fail offline rather than obtaining another dependency/build copy.
    env.update(UV_OFFLINE="1", PIP_NO_INDEX="1", NPM_CONFIG_OFFLINE="true")
    # Translate every Windows-child destination, not just TEMP/TMP.
    translated = (
        "TUI_VOICE_BUILD_DIR",
        "TEMP",
        "TMP",
        "APPDATA",
        "LOCALAPPDATA",
        "NPM_CONFIG_CACHE",
        "NPM_CONFIG_LOGS_DIR",
        "GUI_HARNESS_EVIDENCE_DIR",
    )
    wslenv = [
        item
        for item in env.get("WSLENV", "").split(":")
        if item and item.split("/")[0].upper() not in translated
    ]
    if not IS_WINDOWS:
        env["WSLENV"] = ":".join(wslenv + [name + "/p" for name in translated])
    # Deliberately preserve XDG_RUNTIME_DIR, socket/model/interpreter settings.
    # AF_UNIX socket migration and active runtime changes are outside this task.
    return env


def run_child(command, env):
    if not IS_WINDOWS:
        return subprocess.run(command, env=env, cwd=REPO).returncode
    # CREATE_NO_WINDOW needs explicit standard handles on Windows. Stream
    # output instead of collecting it in memory or writing temporary logs.
    with subprocess.Popen(
        command,
        env=env,
        cwd=REPO,
        creationflags=subprocess.CREATE_NO_WINDOW,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    ) as child:
        shutil.copyfileobj(child.stdout, sys.stdout.buffer)
        sys.stdout.buffer.flush()
        return child.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--report", action="store_true", help="show budget and destinations only"
    )
    parser.add_argument(
        "--reserve-bytes", type=int, help="additional planned peak for this command"
    )
    parser.add_argument(
        "--rust", action="store_true", help="admit and route Rust build outputs"
    )
    parser.add_argument("command", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    command = args.command[1:] if args.command[:1] == ["--"] else args.command
    if not args.report and (not command or args.reserve_bytes is None):
        parser.error("provide --report, or --reserve-bytes N -- command ...")
    reserve = (
        args.reserve_bytes if args.reserve_bytes is not None else METADATA_ALLOWANCE
    )
    if reserve < 0:
        parser.error("--reserve-bytes must be nonnegative")
    os.umask(0o077)
    mount = verify_h_mount()
    # Reject low-drive space before creating destinations or starting a child.
    space = check_reserves(reserve)
    usage = inventory()
    # Allow small directory/metadata overhead as well as the command's peak.
    peak = usage["charged_bytes"] + reserve + METADATA_ALLOWANCE
    if peak > LIMIT:
        raise RuntimeError(f"Insufficient budget: planned charge {peak}")
    if args.rust:
        rust_admission(reserve, usage)
    env = environment(report=args.report, rust=args.rust)
    if args.report:
        print(
            json.dumps(
                {
                    "mount": mount,
                    "budget": usage,
                    "drive_reserves": space,
                    "reserved_peak_charge_bytes": peak,
                    "destinations": {
                        k: v for k, v in env.items() if v.startswith(str(RUN))
                    },
                    "runtime_dir_unchanged": env.get("XDG_RUNTIME_DIR"),
                    "wslenv": env.get("WSLENV"),
                },
                indent=2,
            )
        )
        return 0
    code = run_child(command, env)
    after = inventory()
    print(
        json.dumps(
            {
                "artifact_charge_after_bytes": after["charged_bytes"],
                "limit_bytes": LIMIT,
                "command_exit": code,
            }
        ),
        file=sys.stderr,
    )
    if after["charged_bytes"] > LIMIT:
        return 2
    return code


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        print(f"artifact-env: {error}", file=sys.stderr)
        raise SystemExit(1)
