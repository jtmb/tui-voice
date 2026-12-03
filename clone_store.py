"""Where cloned voices live, shared by the helper and the TTS worker.

A cloned voice is one short reference WAV plus an entry in `clones.json`
beside it. Nothing here imports numpy or onnxruntime, so the helper can use it
before the speech stack is ready.

    <data>/tui-voice/voices/clones.json
    <data>/tui-voice/voices/<id>.wav

`<data>` is `%LOCALAPPDATA%` on Windows, `$XDG_DATA_HOME` or
`~/.local/share` elsewhere, or `TUI_VOICE_CLONE_DIR` when set.
"""

import json
import os
from pathlib import Path
import re
import secrets
import tempfile

ID_RE = re.compile(r"[^a-z0-9]+")


def root():
    override = os.environ.get("TUI_VOICE_CLONE_DIR")
    if override:
        try:
            return Path(override).expanduser()
        except RuntimeError:
            return Path(override)
    local = os.environ.get("LOCALAPPDATA")
    if local:
        base = Path(local) / "tui-voice"
    else:
        data = os.environ.get("XDG_DATA_HOME")
        if not data:
            try:
                data = str(Path.home() / ".local" / "share")
            except RuntimeError:
                # No home directory to name: keep the library usable for this
                # process instead of failing every speak with clone support.
                data = tempfile.gettempdir()
        base = Path(data) / "tui-voice"
    return base / "voices"


def index_path():
    return root() / "clones.json"


def slug(name):
    value = ID_RE.sub("-", str(name).strip().lower()).strip("-")
    return value[:32] or "voice"


def new_id(name, existing):
    base = slug(name)
    for _ in range(20):
        candidate = f"{base}-{secrets.token_hex(3)}"
        if candidate not in existing:
            return candidate
    raise ValueError("Could not allocate a cloned voice id")


def safe_file(name):
    """A bare WAV file name; never a path, never a hidden or parent entry."""
    value = str(name or "")
    return (
        value == Path(value).name
        and value.endswith(".wav")
        and not value.startswith(".")
        and ".." not in value
        and "\\" not in value
        and "/" not in value
    )


def load():
    """{id: {"name", "file", "base", "seconds", "created"}}; empty on any problem."""
    try:
        data = json.loads(index_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict):
        return {}
    clones = {}
    for key, value in data.items():
        if not isinstance(key, str) or not isinstance(value, dict):
            continue
        if not safe_file(value.get("file")):
            continue
        clones[key] = {
            "name": str(value.get("name") or key)[:60],
            "file": value["file"],
            "base": str(value.get("base") or "heart"),
            "seconds": round(float(value.get("seconds") or 0), 2),
            "created": str(value.get("created") or ""),
        }
    # A hand-edited index must never point at another directory, and the file
    # must exist for the entry to be usable.
    directory = root()
    return {
        key: entry
        for key, entry in clones.items()
        if (directory / entry["file"]).is_file()
    }


def save(clones):
    directory = root()
    directory.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(directory, 0o700)
    except OSError:
        pass
    destination = index_path()
    temporary = destination.with_suffix(".json.part")
    temporary.write_text(
        json.dumps(clones, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    try:
        os.chmod(temporary, 0o600)
    except OSError:
        pass
    os.replace(temporary, destination)


def reference_path(entry):
    return root() / entry["file"]
