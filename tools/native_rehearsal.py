"""Run both server suites against one release in the guarded private checkout."""

import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

import artifact_env
import build_voice


def check_stack(env):
    # The artifact guard redirects AppData. Looking up the installed
    # stack for the first time inside it can select a bare build Python.
    for key in (
        "TUI_VOICE_SERVICE",
        "TUI_VOICE_VOICE_DIR",
        "TUI_VOICE_PYTHON",
        "TUI_VOICE_ASR_PYTHON",
        "TUI_VOICE_TTS_PYTHON",
    ):
        path = Path(env.get(key, ""))
        if not path.is_absolute() or not (
            path.is_file() if key.endswith("_PYTHON") else path.is_dir()
        ):
            raise RuntimeError(
                f"Resolve {key} with voice_config.py --json before starting artifact_env.py"
            )


def main(bun, *, speech=False):
    target, _ = build_voice.destinations(os.environ, artifact_env.RUN.resolve())
    if any(target.iterdir()):
        raise RuntimeError("Expected a fresh, empty Rust target")
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    if (
        subprocess.check_output([bun, "--version"], creationflags=flags).strip()
        != b"1.4.4"
    ):
        raise RuntimeError("Expected Bun 1.4.4")
    release = None
    try:
        if speech:
            check_stack(os.environ)
        release = build_voice.main()
        receipt = release / "release.json"
        digest = hashlib.sha256(receipt.read_bytes()).hexdigest()
        codes = []
        checks = [
            ("release-test", {"VOICE_TEST_PROVIDER_TRACE": "ownership"}),
            (
                "installed-test",
                {
                    "VOICE_TEST_FULL_SERVER": "1",
                    "VOICE_TEST_HTTP_PLAYBACK": "1",
                    "VOICE_TEST_LIFECYCLE": "1",
                    "VOICE_TEST_LOCATION_RELOAD": "1",
                },
            ),
        ]
        if speech:
            checks[:0] = [
                ("panel-test", {}),
                ("release-test", {"VOICE_TEST_PROVIDER_TRACE": "barge"}),
            ]
        for mode, options in checks:
            if hashlib.sha256(receipt.read_bytes()).hexdigest() != digest:
                raise RuntimeError("Release changed between checks")
            print(
                mode,
                release.name,
                digest,
                options.get("VOICE_TEST_PROVIDER_TRACE", ""),
                flush=True,
            )
            env = {
                k: v for k, v in os.environ.items() if not k.startswith("VOICE_TEST_")
            }
            # CREATE_NO_WINDOW does not reliably inherit the parent pipe.
            # Keep stderr and stdout together even on an early runner failure.
            with tempfile.TemporaryFile(dir=artifact_env.RUN / "tmp") as log:
                try:
                    panel = mode == "panel-test"
                    command = (
                        [
                            "node",
                            str(Path(__file__).with_name("panel_smoke.cjs")),
                            str(release),
                        ]
                        if panel
                        else [
                            sys.executable,
                            "-B",
                            "-u",
                            str(Path(__file__).with_name("native_check.py")),
                            str(bun),
                            mode,
                            release.name,
                        ]
                    )
                    result = subprocess.run(
                        command,
                        timeout=90 if panel else None,
                        env={**env, **options},
                        creationflags=flags,
                        stdin=subprocess.DEVNULL,
                        stdout=log,
                        stderr=subprocess.STDOUT,
                    )
                    if panel and not result.returncode:
                        log.seek(0)
                        evidence = log.read()
                        for marker in (
                            b"Packaged permission denial:",
                            b"Packaged feedback, simulated devices: no overlap",
                            b"cancellation and disposal passed",
                        ):
                            if marker not in evidence:
                                raise RuntimeError(
                                    "Missing packaged check output: " + marker.decode()
                                )
                finally:
                    log.seek(0)
                    shutil.copyfileobj(log, sys.stdout.buffer)
                    sys.stdout.buffer.flush()
            print(mode, "exit", result.returncode, flush=True)
            codes.append(result.returncode)
            if hashlib.sha256(receipt.read_bytes()).hexdigest() != digest:
                raise RuntimeError("Release changed during check")
        return int(any(codes))
    finally:
        try:
            if release is not None:
                shutil.rmtree(release)
        finally:
            shutil.rmtree(target)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bun", type=Path)
    parser.add_argument(
        "--speech",
        action="store_true",
        help="Also verify the packaged GUI and interruption on the same release",
    )
    args = parser.parse_args()
    raise SystemExit(main(args.bun.resolve(strict=True), speech=args.speech))
