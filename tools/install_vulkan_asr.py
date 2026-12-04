#!/usr/bin/env python3
"""Install the whisper.cpp Vulkan ASR backend for native Windows.

AMD and Intel GPUs have no CUDA build, but whisper.cpp's Vulkan backend runs on
them, and on NVIDIA GPUs without installing CUDA. This installs the pinned Windows x64 build plus the pinned base.en ggml
model under the user's data directory. The ASR worker picks it up automatically
(device=vulkan); otherwise it keeps the faster-whisper CPU model.

  python tools/install_vulkan_asr.py
  python tools/install_vulkan_asr.py --force
"""

import argparse
import hashlib
import os
from pathlib import Path
import shutil
import sys
import urllib.request
import zipfile

ZIP_NAME = "whisper-vulkan-win-x64-v1.9.5.zip"
ZIP_URL = (
    "https://github.com/fahrim/whisper-vulkan-win/releases/download/"
    "engine-vulkan-b5454-static/" + ZIP_NAME
)
ZIP_SHA256 = "105b03c51d38583b333c7f116c5c12e8ce72c443f3a614204425f617e9ecbdde"
MODEL_NAME = "ggml-base.en.bin"
MODEL_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/" + MODEL_NAME
MODEL_SHA256 = "a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002"
MODEL_SIZE = 147964211


def target_dir():
    override = os.environ.get("TUI_VOICE_WHISPER_CPP")
    if override:
        return Path(override).expanduser()
    base = os.environ.get("LOCALAPPDATA")
    if not base:
        base = str(Path.home() / "AppData" / "Local")
    return Path(base) / "tui-voice" / "tools" / "whisper-vulkan"


def sha256(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def download(url, destination):
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_suffix(destination.suffix + ".part")
    request = urllib.request.Request(url, headers={"User-Agent": "tui-voice-installer"})
    with (
        urllib.request.urlopen(request, timeout=120) as response,
        temporary.open("wb") as output,
    ):
        shutil.copyfileobj(response, output, 1024 * 1024)
    temporary.replace(destination)
    return destination


def extract(zip_path, destination):
    destination = Path(destination)
    destination.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_path) as archive:
        for member in archive.infolist():
            name = Path(member.filename)
            if name.is_absolute() or ".." in name.parts:
                raise SystemExit(f"Refusing unsafe archive member {member.filename}")
            archive.extract(member, destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--force", action="store_true", help="redownload verified files"
    )
    args = parser.parse_args()
    if os.name != "nt":
        print("The prebuilt whisper.cpp Vulkan server is Windows x64 only.")
        print(
            "On Linux/WSL the worker keeps faster-whisper; build whisper.cpp with "
            "-DGGML_VULKAN=ON if the distribution has a Vulkan driver."
        )
        return 1

    directory = target_dir()
    directory.mkdir(parents=True, exist_ok=True)
    server = directory / "whisper-server.exe"
    if args.force or not server.is_file():
        archive = directory / ZIP_NAME
        print(f"Downloading {ZIP_NAME} ...")
        download(ZIP_URL, archive)
        actual = sha256(archive)
        if actual != ZIP_SHA256:
            archive.unlink(missing_ok=True)
            raise SystemExit(f"SHA-256 mismatch for {ZIP_NAME}: {actual}")
        extract(archive, directory)
        archive.unlink(missing_ok=True)
        print(f"Installed {server}")
    else:
        print(f"Using {server}")

    model = directory / "models" / MODEL_NAME
    if args.force or not model.is_file() or model.stat().st_size != MODEL_SIZE:
        print(f"Downloading {MODEL_NAME} ({MODEL_SIZE // (1024 * 1024)} MB) ...")
        download(MODEL_URL, model)
    actual = sha256(model)
    if actual != MODEL_SHA256:
        model.unlink(missing_ok=True)
        raise SystemExit(f"SHA-256 mismatch for {MODEL_NAME}: {actual}")
    print(f"Installed {model}")
    print("The ASR worker will use device=vulkan on its next restart.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
