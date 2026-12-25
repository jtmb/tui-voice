"""Install a verified Voice release for the Desktop 2.6 plugin server.

Copies the build_voice.py release into the plugin data directory and pins
release.json with receipt.sha256, then copies the generated window payload
(gui/release.js) beside the plugin's Psychoscript init.js. Never starts a
server, app or helper.
"""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys

PROJECT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PROJECT))
import voice_config  # noqa: E402

RECEIPT_PIN = "receipt.sha256"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def listed(data, name):
    value = data.get(name) if isinstance(data, dict) else None
    if not isinstance(value, dict):
        raise ValueError(f"release.json has no {name} map")
    return value


def checked_name(name):
    if (
        not isinstance(name, str)
        or not name
        or "\\" in name
        or ":" in name
        or name.startswith("/")
        or any(part in ("", ".", "..") for part in name.split("/"))
    ):
        raise ValueError(f"release names an unsafe file: {name!r}")
    return name


def is_link(path):
    return path.is_symlink() or path.is_junction()


def walk_files(root):
    """Return regular files under root, refusing every link or junction."""
    files = set()
    for folder, folders, names in os.walk(root, followlinks=False):
        base = Path(folder)
        for name in [*folders, *names]:
            path = base / name
            if is_link(path):
                raise ValueError(f"release contains a link: {path}")
        for name in names:
            path = base / name
            if path.is_file():
                files.add(path.relative_to(root).as_posix())
    return files


def verify(source):
    source = source.resolve(strict=True)
    if not source.is_dir():
        raise ValueError("release source is not a directory")
    receipt_path = source / "release.json"
    if not receipt_path.is_file() or is_link(receipt_path):
        raise ValueError("release.json is missing")
    receipt = json.loads(receipt_path.read_text(encoding="utf8"))
    files = listed(receipt, "sha256")
    desktop = receipt.get("desktop", {})
    if not isinstance(desktop, dict):
        raise ValueError("release.json desktop map is invalid")
    bridge = "tui-voice-bridge.exe" if os.name == "nt" else "tui-voice-bridge"
    for required in (bridge, "playback.wasm"):
        if required not in files:
            raise ValueError(f"release has no {required}")
    checked_files = {checked_name(name): value for name, value in files.items()}
    checked_desktop = {checked_name(name): value for name, value in desktop.items()}
    expected = (
        set(checked_files)
        | {"gui/" + name for name in checked_desktop}
        | {"release.json"}
    )
    actual = walk_files(source)
    unexpected = actual - expected
    if unexpected:
        raise ValueError(f"release contains unexpected files: {sorted(unexpected)}")
    for name, wanted in {
        **checked_files,
        **{"gui/" + key: value for key, value in checked_desktop.items()},
    }.items():
        if not isinstance(wanted, str) or len(wanted) != 64:
            raise ValueError(f"release hash for {name} is invalid")
        path = source / name
        if not path.is_file() or is_link(path) or digest(path) != wanted:
            raise ValueError(f"release file does not match its receipt: {name}")
    panel = source / "gui/release.js"
    if not panel.is_file() or is_link(panel):
        raise ValueError("release has no gui/release.js")
    return source, receipt_path, receipt, actual


def install(source, destination, gui):
    source, receipt_path, receipt, names = verify(source)
    panel = source / "gui/release.js"
    gui = gui.resolve(strict=True)
    if not gui.is_dir():
        raise ValueError("GUI directory is missing")
    gui_target = gui / "release.js"
    if is_link(gui_target):
        raise ValueError("GUI release.js is a link")
    raw_destination = Path(destination)
    if is_link(raw_destination):
        raise ValueError("Destination is a link")
    destination = raw_destination.resolve()
    pin = digest(receipt_path)
    if destination.exists():
        if not destination.is_dir():
            raise ValueError("Destination is not a directory")
        existing = walk_files(destination)
        if existing - (names | {RECEIPT_PIN}) or (names - existing):
            raise ValueError(
                "Destination already holds a different Voice release; remove it first"
            )
        for name in names:
            if digest(destination / name) != digest(source / name):
                raise ValueError(
                    "Destination already holds a different Voice release; remove it first"
                )
        existing_pin = destination / RECEIPT_PIN
        if existing_pin.exists() and (
            existing_pin.read_text(encoding="utf8") != pin + "\n"
        ):
            raise ValueError(
                "Destination already holds a different Voice release; remove it first"
            )
        existing_pin.write_text(pin + "\n", encoding="utf8", newline="\n")
    else:
        if not destination.parent.is_dir():
            raise ValueError("Destination parent does not exist")
        destination.mkdir()
        try:
            for name in sorted(names):
                target = destination / name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source / name, target)
            (destination / RECEIPT_PIN).write_text(
                pin + "\n", encoding="utf8", newline="\n"
            )
        except Exception:
            shutil.rmtree(destination, ignore_errors=True)
            raise
    shutil.copyfile(panel, gui_target)
    print("Voice desktop release installed OK")
    print("release:", destination)
    print("receipt:", pin)
    print("window:", gui_target)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("release", type=Path)
    parser.add_argument(
        "--dest", type=Path, default=Path(voice_config.data_home()) / "release"
    )
    parser.add_argument("--gui", type=Path, default=PROJECT / "gui")
    args = parser.parse_args()
    install(args.release, args.dest, args.gui)
