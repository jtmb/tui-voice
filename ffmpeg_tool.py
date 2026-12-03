"""Pinned Windows ffmpeg provisioning: no admin, SHA-256 verified, idempotent.

The plugin needs an ffmpeg build it can trust. On native Windows the user may
have no ffmpeg and no package manager, so this module downloads one pinned
Gyan.dev essentials archive into the plugin's own tools directory, verifies its
size and SHA-256, and extracts only the executables next to the stack data.
Nothing here elevates privileges, runs a shell, or executes a downloaded file.

POSIX does not use this module: the distribution package remains the source.
"""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
import shutil
import ssl
import sys
import tempfile
import urllib.error
import urllib.request
import zipfile

import voice_config

VERSION = "9.0.2"
ARCHIVE = "ffmpeg-9.0.2-essentials_build.zip"
URL = "https://www.gyan.dev/ffmpeg/builds/packages/" + ARCHIVE
SHA256 = "60f467265b1e312373dbcd92200c2618a74850f98d3d078e94296bb3fa2047ba"
BYTES = 114_768_076
USER_AGENT = "tui-voice-setup/1.0"
MEMBERS = ("ffmpeg.exe", "ffprobe.exe")


class FfmpegError(RuntimeError):
    """The pinned build could not be provisioned; the message names the fix."""


def tools_root(environ=None):
    return voice_config.data_home(environ) / "tools"


def install_dir(environ=None):
    return tools_root(environ) / f"ffmpeg-{VERSION}"


def binary(environ=None):
    return install_dir(environ) / "bin" / "ffmpeg.exe"


def installed(environ=None):
    """True when the pinned build is already in place (cheap existence check)."""
    path = binary(environ)
    try:
        return path.is_file() and path.stat().st_size > 0
    except OSError:
        return False


def _progress(done, total):
    """Print at most ten progress lines, like the model downloads do."""
    if total <= 0:
        return
    percent = int(done * 100 / total)
    if percent < 100 and percent % 10:
        return
    if percent == getattr(_progress, "last", -1):
        return
    _progress.last = percent
    print(
        f"  ffmpeg: {percent:3d}%  {done / 1048576:6.1f} / {total / 1048576:6.1f} MB",
        file=sys.stderr,
        flush=True,
    )


def _ssl_context():
    try:
        import certifi

        return ssl.create_default_context(cafile=certifi.where())
    except (ImportError, OSError):
        return ssl.create_default_context()


def _download(destination):
    request = urllib.request.Request(URL, headers={"User-Agent": USER_AGENT})
    digest = hashlib.sha256()
    done = 0
    try:
        with (
            urllib.request.urlopen(
                request, timeout=120, context=_ssl_context()
            ) as response,
            Path(destination).open("wb") as output,
        ):
            total = int(response.headers.get("Content-Length") or BYTES)
            while True:
                block = response.read(1024 * 1024)
                if not block:
                    break
                output.write(block)
                digest.update(block)
                done += len(block)
                _progress(done, total)
    except (OSError, urllib.error.URLError) as error:
        raise FfmpegError(
            f"Could not download ffmpeg {VERSION} from {URL}: {error}. "
            "Install ffmpeg manually and set TUI_VOICE_FFMPEG."
        ) from None
    if done != BYTES:
        raise FfmpegError(
            f"ffmpeg download was {done} bytes, expected {BYTES}; "
            f"nothing was installed. Retry, or install ffmpeg and set TUI_VOICE_FFMPEG."
        )
    if digest.hexdigest() != SHA256:
        raise FfmpegError(
            f"ffmpeg SHA-256 mismatch for {ARCHIVE}; nothing was installed. "
            f"Retry, or install ffmpeg and set TUI_VOICE_FFMPEG."
        )


def _extract(archive, target):
    """Extract the two executables into a staging dir, then move them atomically."""
    staging = Path(tempfile.mkdtemp(prefix="tui-voice-ffmpeg-", dir=str(target.parent)))
    try:
        found = {}
        with zipfile.ZipFile(archive) as bundle:
            for member in bundle.namelist():
                name = Path(member).name
                if name in MEMBERS and "/bin/" in member.replace("\\", "/"):
                    found.setdefault(name, member)
            for name in MEMBERS:
                member = found.get(name)
                if member is None:
                    if name == "ffmpeg.exe":
                        raise FfmpegError(
                            "The ffmpeg archive did not contain bin/ffmpeg.exe"
                        )
                    continue
                with (
                    bundle.open(member) as source,
                    (staging / name).open("wb") as output,
                ):
                    shutil.copyfileobj(source, output)
        target.mkdir(parents=True, exist_ok=True)
        for name in MEMBERS:
            staged = staging / name
            if staged.is_file():
                os.replace(staged, target / name)
    except (zipfile.BadZipFile, OSError) as error:
        raise FfmpegError(f"Could not unpack the ffmpeg archive: {error}") from None
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def install(environ=None):
    """Provision the pinned build once; a second call reuses it untouched."""
    destination = binary(environ)
    if installed(environ):
        return {
            "ok": True,
            "installed": False,
            "path": str(destination),
            "version": VERSION,
        }
    target = install_dir(environ)
    target.mkdir(parents=True, exist_ok=True)
    archive = target / ARCHIVE
    try:
        _download(archive)
        _extract(archive, target / "bin")
    finally:
        archive.unlink(missing_ok=True)
    if not installed(environ):
        raise FfmpegError("ffmpeg was unpacked but bin/ffmpeg.exe is missing")
    return {
        "ok": True,
        "installed": True,
        "path": str(destination),
        "version": VERSION,
        "url": URL,
        "sha256": SHA256,
    }
