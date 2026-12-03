#!/usr/bin/env python3
"""Install the OpenVoice v2 tone-color models used by cloned voices.

The plugin keeps Kokoro as the base speaker and applies the timbre of a short
reference recording with OpenVoice's ONNX tone-color converter (MIT license,
myshell-ai/OpenVoice). This downloads the two pinned files under the user's
data directory; nothing else is installed and no torch or MeloTTS is needed.

  python tools/install_openvoice.py
  python tools/install_openvoice.py --force
"""

import argparse
import hashlib
import os
from pathlib import Path
import shutil
import sys
import urllib.request

FILES = {
    "tone_ref_encoder.onnx": {
        "url": "https://huggingface.co/TigreGotico/voiceclonnx-openvoice-v2/resolve/main/tone_ref_encoder.onnx",
        "sha256": "3dd4918cab90e1acf7fa5c6f7539c27710e7a3cdfba550468c5ea49399178bf7",
        "size": 3259275,
    },
    "tone_converter.onnx": {
        "url": "https://huggingface.co/TigreGotico/voiceclonnx-openvoice-v2/resolve/main/tone_converter.onnx",
        "sha256": "7d7ee834c230037ead5cd6b64d44fcd842fbab5cd4cf6fe3ab381fad763325e9",
        "size": 128051288,
    },
}


def target_dir():
    override = os.environ.get("TUI_VOICE_OPENVOICE")
    if override:
        return Path(override).expanduser()
    local = os.environ.get("LOCALAPPDATA")
    if local:
        base = Path(local) / "tui-voice"
    else:
        data = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
        base = Path(data) / "tui-voice"
    return base / "tools" / "openvoice-onnx"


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
        urllib.request.urlopen(request, timeout=180) as response,
        temporary.open("wb") as output,
    ):
        shutil.copyfileobj(response, output, 1024 * 1024)
    temporary.replace(destination)
    return destination


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--force", action="store_true", help="redownload verified files"
    )
    args = parser.parse_args()
    directory = target_dir()
    directory.mkdir(parents=True, exist_ok=True)
    for name, spec in FILES.items():
        destination = directory / name
        if (
            args.force
            or not destination.is_file()
            or destination.stat().st_size != spec["size"]
        ):
            print(
                f"Downloading {name} ({spec['size'] // (1024 * 1024)} MB) ...",
                flush=True,
            )
            download(spec["url"], destination)
        actual = sha256(destination)
        if actual != spec["sha256"]:
            destination.unlink(missing_ok=True)
            raise SystemExit(f"SHA-256 mismatch for {name}: {actual}")
        print(f"Installed {destination}", flush=True)
    print(
        "Cloned voices are ready; restart the warm TTS worker if one is running.",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
