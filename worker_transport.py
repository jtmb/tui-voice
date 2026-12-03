"""Local worker IPC transport seam.

POSIX uses the existing per-user AF_UNIX socket at the configured path
(mode 0600 inside a 0700 directory). Windows has no ``socket.AF_UNIX`` in
CPython, so it uses loopback TCP with a random per-endpoint token written to
the same path as a descriptor file: clients read the descriptor and present
the token before the worker accepts their frames.

The framing layer (length-prefixed JSON over sendall/recv) is unchanged; only
creation, authentication and cleanup live here.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
import secrets
import socket
import stat
import time

import host_platform

FAMILY = host_platform.family()
TOKEN_PREFIX = "token "
MAX_TOKEN_LINE = 128


def _windows(family=None):
    return (family or FAMILY) == host_platform.WINDOWS


def is_windows(family=None):
    """True when the Windows loopback transport is in use."""
    return _windows(family)


def _prepare_dir(path):
    parent = Path(path).parent
    parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    getuid = getattr(os, "getuid", None)
    if getuid is not None:
        if parent.stat().st_uid != getuid():
            raise RuntimeError(f"Socket directory {parent} is not owned by this user")
        try:
            os.chmod(parent, 0o700)
        except OSError:
            pass


def listen(path, family=None):
    """Bind the endpoint; returns ``(server, state)``. State is None on POSIX."""
    if _windows(family):
        return _listen_windows(path)
    _prepare_dir(path)
    path = Path(path)
    if path.exists() or path.is_symlink():
        path.unlink()
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(str(path))
    os.chmod(path, 0o600)
    server.listen(8)
    server.settimeout(1)
    return server, None


def _listen_windows(path):
    descriptor = Path(path)
    descriptor.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if descriptor.exists():
        descriptor.unlink()
    server = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    server.bind(("127.0.0.1", 0))
    port = server.getsockname()[1]
    token = secrets.token_hex(16)
    descriptor.write_text(
        json.dumps(
            {"host": "127.0.0.1", "port": port, "token": token, "pid": os.getpid()}
        )
        + "\n",
        encoding="utf-8",
    )
    try:
        os.chmod(descriptor, 0o600)
    except OSError:
        pass
    server.listen(8)
    server.settimeout(1)
    return server, {"host": "127.0.0.1", "port": port, "token": token}


def _read_token_line(connection):
    data = bytearray()
    while len(data) < MAX_TOKEN_LINE:
        chunk = connection.recv(1)
        if not chunk:
            return None
        data.extend(chunk)
        if chunk == b"\n":
            break
    return data.decode("utf-8", "replace").strip()


def accept(server, state=None, family=None, deadline_seconds=30):
    """Accept one authenticated connection (POSIX: the raw socket)."""
    if not _windows(family):
        connection, _ = server.accept()
        return connection
    token = (state or {}).get("token")
    deadline = time.monotonic() + deadline_seconds
    while time.monotonic() < deadline:
        connection, _ = server.accept()
        connection.settimeout(5)
        try:
            line = _read_token_line(connection)
        except OSError:
            line = None
        if line == TOKEN_PREFIX + str(token):
            return connection
        connection.close()
    raise TimeoutError("no authenticated worker client")


def connect(path, timeout=2.0, family=None):
    """Connect to the endpoint; Windows presents the token from the descriptor."""
    if not _windows(family):
        connection = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        try:
            connection.settimeout(timeout)
            connection.connect(str(path))
        except OSError:
            connection.close()
            raise
        return connection
    payload = json.loads(Path(path).read_text(encoding="utf-8"))
    connection = socket.create_connection(
        (payload["host"], int(payload["port"])), timeout=timeout
    )
    try:
        connection.sendall(
            (TOKEN_PREFIX + str(payload["token"]) + "\n").encode("utf-8")
        )
    except OSError:
        connection.close()
        raise
    return connection


def describe(path, family=None):
    """Human-readable endpoint for status output and diagnostics."""
    if not _windows(family):
        return str(path)
    try:
        payload = json.loads(Path(path).read_text(encoding="utf-8"))
        return f"tcp://{payload['host']}:{payload['port']}"
    except (OSError, ValueError, KeyError):
        return str(path)


def close(path, family=None):
    """Remove the endpoint artifact (socket file or descriptor)."""
    path = Path(path)
    if _windows(family):
        try:
            path.unlink()
        except OSError:
            pass
        return
    try:
        if stat.S_ISSOCK(path.lstat().st_mode):
            path.unlink()
    except OSError:
        pass
