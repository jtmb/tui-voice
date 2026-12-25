"""Offline Rust gates. Never reuse or clean a developer's target directory."""

import os
from pathlib import Path
import shutil
import tempfile

import build_voice
import check_desktop_policy


def main():
    if not shutil.which("cargo") or not shutil.which("rustc"):
        raise SystemExit(
            "Rust toolchain unavailable. See docs/STORAGE.md (Rust admission)."
        )
    with tempfile.TemporaryDirectory(prefix="voice-rust-check-") as directory:
        os.environ.update(
            CARGO_NET_OFFLINE="true",
            CARGO_TARGET_DIR=directory,
            RUSTUP_AUTO_INSTALL="0",
        )
        build_voice.run("cargo", "fmt", "--all", "--", "--check")
        build_voice.run(
            "rustfmt",
            "--edition",
            "2021",
            "--check",
            "web/src/cloud.rs",
            "bridge/src/playback.rs",
        )
        build_voice.run(
            "cargo",
            "clippy",
            "--workspace",
            "--all-targets",
            "--locked",
            "--offline",
            "--",
            "-D",
            "warnings",
        )
        build_voice.run("cargo", "test", "--workspace", "--locked", "--offline")
        check_desktop_policy.main()
        build_voice.playback_module()
        build_voice.cloud_module()
    if Path(directory).exists():
        raise RuntimeError("Temporary Rust target was not removed")
    print("Rust workspace and both Desktop WASM suites passed; private target removed")


if __name__ == "__main__":
    main()
