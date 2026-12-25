"""Windows-only isolated Desktop smoke launcher. Never restore or activate."""

import hashlib
import os
from pathlib import Path
import subprocess
import tempfile

import artifact_env

# Windows startup flags are requests, not a guarantee. Admit only builds
# reviewed for minimized creation and no later activation of any window.
# The stock 2.6.3 host does not establish this contract.
REVIEWED_HOSTS: frozenset[str] = frozenset()
SW_SHOWMINNOACTIVE = 7


def _run(executable: Path, scratch: Path) -> None:
    artifact_env.require_plain_path(executable, must_exist=True)
    with executable.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    if digest not in REVIEWED_HOSTS:
        raise SystemExit(f"No reviewed minimized-window contract: {digest}")
    startup = subprocess.STARTUPINFO()
    startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    startup.wShowWindow = SW_SHOWMINNOACTIVE
    with tempfile.TemporaryDirectory(dir=scratch, prefix="voice-minimized-") as tmp:
        root = Path(tmp)
        env = {
            key: os.environ[key]
            for key in ("SystemRoot", "WINDIR", "PATH", "COMSPEC")
            if key in os.environ
        }
        env.update(
            RUNE_DIRS_ROOT=str(root / "rune"),
            OPENCODE_BROWSER_PROFILE=str(root / "browser"),
            OPENCODE_DISABLE_AUTOUPDATE="1",
            OPENCODE_CONFIG=str(root / "config.json"),
            HOME=tmp,
            USERPROFILE=tmp,
            APPDATA=tmp,
            LOCALAPPDATA=tmp,
            TMP=tmp,
            TEMP=tmp,
        )
        (root / "config.json").write_text("{}", encoding="utf8")
        subprocess.run(
            [
                str(executable),
                "--directory",
                tmp,
                "--launch-trace",
                str(root / "boot.json"),
                "--launch-trace-quit",
                "5000",
            ],
            shell=False,
            cwd=tmp,
            env=env,
            startupinfo=startup,
            creationflags=subprocess.CREATE_NO_WINDOW,
            timeout=20,
            check=True,
        )


def main():
    if os.name != "nt":
        raise SystemExit("Minimized Desktop smoke requires Windows")
    scratch = artifact_env.RUN / "tmp"
    if Path(os.environ.get("TEMP", "")) != scratch:
        raise SystemExit("Run through the Voice artifact guard")
    _run(scratch / "voice-desktop-test-263" / "opencode-desktop.exe", scratch)


if __name__ == "__main__":
    main()
