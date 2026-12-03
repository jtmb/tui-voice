"""Host platform facts for tui-voice (stdlib only).

One source of truth for the OS family, per-platform directories, virtualenv
layout and hidden-subprocess flags. POSIX defaults stay byte-identical to the
pre-M1 behaviour; native Windows roots live under %LOCALAPPDATA%/%APPDATA%.

Nothing here touches audio, models or the network, and importing it runs no
command.
"""

from __future__ import annotations

import getpass
import os
import re
import subprocess
import tempfile
from pathlib import Path

WINDOWS = "windows"
WSL2 = "wsl2"
LINUX = "linux"

WSL_ENV_MARKERS = ("WSL_DISTRO_NAME", "WSL_INTEROP")
CONTAINER_MARKERS = ("container", "CONTAINER")


def _environ(environ):
    return os.environ if environ is None else environ


def _is_windows_name(name):
    name = str(name or "")
    return name == "nt" or name.startswith("win")


def _proc_version(path="/proc/version"):
    try:
        return Path(path).read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""


def family(environ=None, platform_name=None, proc_version=None):
    """Return ``windows``, ``wsl2`` or ``linux`` for this process or an injected host."""
    environment = _environ(environ)
    name = os.name if platform_name is None else platform_name
    if _is_windows_name(name):
        return WINDOWS
    # A container keeps the native Linux contract even on a WSL2 kernel.
    if any(environment.get(key) for key in CONTAINER_MARKERS):
        return LINUX
    if any(environment.get(key) for key in WSL_ENV_MARKERS):
        return WSL2
    text = (proc_version if proc_version is not None else _proc_version()).lower()
    if "microsoft" in text and "wsl" in text:
        return WSL2
    return LINUX


def is_windows(**kwargs):
    return family(**kwargs) == WINDOWS


def is_wsl2(**kwargs):
    return family(**kwargs) == WSL2


def user_token(environ=None, platform_name=None, user=None):
    """Stable per-user token for runtime/lock directory names."""
    environment = _environ(environ)
    name = os.name if platform_name is None else platform_name
    if not _is_windows_name(name):
        getuid = getattr(os, "getuid", None)
        return str(getuid()) if getuid is not None else "0"
    value = user or environment.get("USERNAME")
    if not value:
        try:
            value = getpass.getuser()
        except (ImportError, KeyError, OSError):
            # getpass falls back to pwd, which Windows does not ship.
            value = "user"
    cleaned = re.sub(r"[^A-Za-z0-9_.-]+", "-", str(value)).strip("-")
    return cleaned or "user"


def _windows_home(environment):
    value = environment.get("USERPROFILE") or environment.get("HOME")
    if value:
        return Path(value)
    try:
        return Path.home()
    except RuntimeError:
        # A stripped child environment (tests, services) has no home; the
        # temporary directory keeps paths valid instead of failing outright.
        return Path(tempfile.gettempdir())


def data_dir(environ=None, platform_name=None):
    """Plugin data directory (models, tools, stack defaults)."""
    environment = _environ(environ)
    if family(environ=environment, platform_name=platform_name) == WINDOWS:
        base = environment.get("LOCALAPPDATA") or str(
            _windows_home(environment) / "AppData" / "Local"
        )
        return Path(base) / "tui-voice"
    base = environment.get("XDG_DATA_HOME") or str(Path.home() / ".local/share")
    return Path(base) / "tui-voice"


def state_dir(environ=None, platform_name=None):
    """Logs and other state that is safe to delete."""
    environment = _environ(environ)
    if family(environ=environment, platform_name=platform_name) == WINDOWS:
        base = environment.get("LOCALAPPDATA") or str(
            _windows_home(environment) / "AppData" / "Local"
        )
        return Path(base) / "tui-voice" / "state"
    base = environment.get("XDG_STATE_HOME") or str(Path.home() / ".local/state")
    return Path(base) / "tui-voice"


def config_dir(environ=None, platform_name=None):
    """Directory that holds the optional tui-voice config file."""
    environment = _environ(environ)
    if family(environ=environment, platform_name=platform_name) == WINDOWS:
        base = environment.get("APPDATA") or str(
            _windows_home(environment) / "AppData" / "Roaming"
        )
        return Path(base) / "tui-voice"
    base = environment.get("XDG_CONFIG_HOME") or str(Path.home() / ".config")
    return Path(base) / "tui-voice"


def runtime_dir(environ=None, platform_name=None):
    """Sockets, locks and other short-lived endpoints."""
    environment = _environ(environ)
    if family(environ=environment, platform_name=platform_name) == WINDOWS:
        return Path(tempfile.gettempdir()) / f"tui-voice-{user_token(environment)}"
    base = environment.get("XDG_RUNTIME_DIR")
    if base:
        return Path(base) / "tui-voice"
    return Path(tempfile.gettempdir()) / f"tui-voice-{user_token(environment)}"


def venv_bin(venv, platform_name=None):
    """``Scripts`` on Windows, ``bin`` elsewhere."""
    name = os.name if platform_name is None else platform_name
    return Path(venv) / ("Scripts" if _is_windows_name(name) else "bin")


def venv_python(venv, platform_name=None):
    """``python.exe`` on Windows, ``python`` elsewhere, inside a virtualenv."""
    name = os.name if platform_name is None else platform_name
    return venv_bin(venv, name) / ("python.exe" if _is_windows_name(name) else "python")


def hidden_subprocess_kwargs(platform_name=None):
    """Keep child consoles hidden on Windows; no-op elsewhere."""
    name = os.name if platform_name is None else platform_name
    if _is_windows_name(name):
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
        return {"creationflags": flags}
    return {}


def detached_subprocess_kwargs(platform_name=None):
    """Start a background child detached from this terminal/console."""
    name = os.name if platform_name is None else platform_name
    if _is_windows_name(name):
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) | getattr(
            subprocess, "CREATE_NEW_PROCESS_GROUP", 0x00000200
        )
        return {"creationflags": flags, "close_fds": True}
    return {"start_new_session": True, "close_fds": True}
