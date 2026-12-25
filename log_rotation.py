"""Size-based rotation for the voice stack's text logs.

The shape matches `plugins/opencode-goal-enhancements/src/rotation.ts` and the plugin's
`src/log_rotation.ts`: rename the active file to `.1`, shift older backups down,
remove only the oldest whole file, and never truncate a line. `voice_helper.py`
already applies the same 1 MB + one backup policy to `voice.log`; the other
writers use this helper so all writers of a shared log agree on retention.
"""

from __future__ import annotations

import os
from pathlib import Path

VOICE_LOG_LIMIT = 1_000_000
SETUP_LOG_LIMIT = 2_000_000
TTS_STARTUP_LOG_LIMIT = 1_000_000


def rotate_log(path, backups=1):
    """Shift `path` to `.1` and the existing backups down, dropping the oldest."""
    target = Path(path)
    last = Path(f"{target}.{backups}")
    last.unlink(missing_ok=True)
    for index in range(backups - 1, 0, -1):
        source = Path(f"{target}.{index}")
        if not source.exists():
            continue
        destination = Path(f"{target}.{index + 1}")
        destination.unlink(missing_ok=True)
        source.replace(destination)
    if target.exists():
        target.replace(Path(f"{target}.1"))


def rotate_if_oversized(path, max_bytes, backups=1):
    """Rotate an active file that has passed its cap. Returns whether it rotated."""
    try:
        if Path(path).stat().st_size <= max_bytes:
            return False
    except OSError:
        return False
    rotate_log(path, backups)
    return True


def append_bounded_line(path, line, max_bytes, backups=1):
    """Append one line after the cap check. One long line can pass the cap."""
    rotated = rotate_if_oversized(path, max_bytes, backups)
    with open(path, "a", encoding="utf-8") as handle:
        handle.write(line)
    return rotated


def open_append_after_rotation(path, max_bytes, backups=1, mode=0o600):
    """Rotate a full log, then open it for appending with the requested mode."""
    rotate_if_oversized(path, max_bytes, backups)
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, mode)
    os.chmod(path, mode)
    return descriptor
