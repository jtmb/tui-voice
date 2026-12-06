"""Small private files shared by the local speech helpers, not by socket paths."""

from contextlib import contextmanager
import errno
import json
import os
import re
import stat
import tempfile

import fcntl_compat as fcntl
import host_platform


def _make_directory(path):
    if os.name != "nt":
        path.mkdir(mode=0o700, parents=True, exist_ok=True)
        return
    # Older supported Python releases ignore mkdir's mode on Windows. Create
    # the leaf with a protected ACL in the same operation, not by tightening
    # an existing or briefly public directory afterwards.
    import ctypes as c
    from ctypes import wintypes as w

    class SecurityAttributes(c.Structure):
        _fields_ = [
            ("length", w.DWORD),
            ("descriptor", c.c_void_p),
            ("inherit", w.BOOL),
        ]

    advapi = c.WinDLL("advapi32", use_last_error=True)
    kernel = c.WinDLL("kernel32", use_last_error=True)
    parse = advapi.ConvertStringSecurityDescriptorToSecurityDescriptorW
    parse.argtypes = [w.LPCWSTR, w.DWORD, c.POINTER(c.c_void_p), c.POINTER(w.DWORD)]
    parse.restype = w.BOOL
    create = kernel.CreateDirectoryW
    create.argtypes = [w.LPCWSTR, c.POINTER(SecurityAttributes)]
    create.restype = w.BOOL
    free = kernel.LocalFree
    free.argtypes = [c.c_void_p]
    free.restype = c.c_void_p

    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor = c.c_void_p()
    # Protected (no permissions inherited from the parent). Inherit to
    # children: full access for the owner, System, and Administrators.
    acl = "D:P(A;OICI;FA;;;OW)(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)"
    if not parse(acl, 1, c.byref(descriptor), None):
        raise c.WinError(c.get_last_error())
    try:
        attr = SecurityAttributes(c.sizeof(SecurityAttributes), descriptor, False)
        if not create(str(path), c.byref(attr)):
            error = c.get_last_error()
            if error != 183:  # ERROR_ALREADY_EXISTS; caller still validates it
                raise c.WinError(error)
    finally:
        free(descriptor)


def _private_windows_acl(path):
    """Check the actual Windows owner and access list, not Unix mode bits."""
    import ctypes as c
    from ctypes import wintypes as w

    advapi = c.WinDLL("advapi32", use_last_error=True)
    kernel = c.WinDLL("kernel32", use_last_error=True)
    pointer = c.c_void_p
    out = c.POINTER(pointer)
    size = c.POINTER(w.DWORD)

    def api(dll, name, result, *args):
        fn = getattr(dll, name)
        fn.restype, fn.argtypes = result, args
        return fn

    current = api(kernel, "GetCurrentProcess", w.HANDLE)
    close = api(kernel, "CloseHandle", w.BOOL, w.HANDLE)
    free = api(kernel, "LocalFree", pointer, pointer)
    open_token = api(advapi, "OpenProcessToken", w.BOOL, w.HANDLE, w.DWORD, out)
    token_info = api(
        advapi, "GetTokenInformation", w.BOOL, w.HANDLE, w.DWORD, pointer, w.DWORD, size
    )
    equal_sid = api(advapi, "EqualSid", w.BOOL, pointer, pointer)
    security = api(
        advapi,
        "GetNamedSecurityInfoW",
        w.DWORD,
        w.LPCWSTR,
        w.DWORD,
        w.DWORD,
        out,
        out,
        out,
        out,
        out,
    )
    stringify = api(
        advapi,
        "ConvertSecurityDescriptorToStringSecurityDescriptorW",
        w.BOOL,
        pointer,
        w.DWORD,
        w.DWORD,
        c.POINTER(w.LPWSTR),
        size,
    )
    token, owner, descriptor, dacl, text = (
        pointer(),
        pointer(),
        pointer(),
        pointer(),
        w.LPWSTR(),
    )
    # SE_FILE_OBJECT; OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION.
    flags = 0x5
    if security(
        str(path),
        1,
        flags,
        c.byref(owner),
        None,
        c.byref(dacl),
        None,
        c.byref(descriptor),
    ):
        return False
    try:
        if not owner or not dacl or not open_token(current(), 0x8, c.byref(token)):
            return False
        needed = w.DWORD()
        token_info(token, 1, None, 0, c.byref(needed))  # TokenUser
        if not 0 < needed.value <= 65536:
            return False
        info = c.create_string_buffer(needed.value)
        if not token_info(token, 1, info, needed, c.byref(needed)):
            return False
        # TOKEN_USER begins with a pointer to the current account SID.
        if not equal_sid(owner, c.cast(info, out)[0]):
            return False
        if not stringify(descriptor, 1, flags, c.byref(text), None):
            return False
        return _private_sddl(text.value)
    finally:
        if text:
            free(c.cast(text, pointer))
        if token:
            close(token)
        free(descriptor)


def _private_sddl(text):
    # The caller has verified the owner is this account. A discretionary access
    # list can grant access to that account, System, or Administrators only.
    # Permit simple deny entries and inheritable placeholders for file owners.
    match = re.fullmatch(r"O:([^:]+)D:[A-Z]*((?:\([^()]+\))+)", text or "")
    if not match:
        return False
    owner, acl = match.groups()
    allowed = {owner, "SY", "BA", "S-1-5-18", "S-1-5-32-544", "OW"}
    for entry in re.findall(r"\(([^()]+)\)", acl):
        fields = entry.split(";")
        if len(fields) != 6:
            return False
        kind, flags, _, _, _, sid = fields
        if kind == "D":
            continue
        if kind != "A" or (sid not in allowed and not (sid == "CO" and "IO" in flags)):
            return False
    return True


def _validate(path, directory=False):
    info = path.lstat()
    correct_type = stat.S_ISDIR if directory else stat.S_ISREG
    if not correct_type(info.st_mode) or (not directory and info.st_nlink != 1):
        raise PermissionError("Worker state must be a regular file or directory")
    if os.name == "nt":
        # lstat can return a directory for a junction, so check its attributes too.
        if (
            info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
            or not _private_windows_acl(path)
        ):
            raise PermissionError(
                "Worker state does not have a private Windows owner and access list"
            )
    elif info.st_uid != os.geteuid() or info.st_mode & 0o077:
        raise PermissionError("Worker state is not private to the current user")
    return info


def directory(create=False):
    # LOCALAPPDATA on Windows and XDG_STATE_HOME (or the user's state directory)
    # on POSIX. Neither the socket override nor the log override picks this path.
    path = host_platform.state_dir() / "worker-control"
    if not path.is_absolute() or path.resolve() != path:
        raise PermissionError("Worker state must be in an absolute, unlinked directory")
    if create:
        _make_directory(path)
    _validate(path, directory=True)
    return path


def read(path, name):
    file = path / name
    try:
        if _validate(file).st_size > 1024:
            return {}
        with file.open(encoding="utf-8") as handle:
            value = json.loads(handle.read(1025))
    except (FileNotFoundError, ValueError, RecursionError):
        return {}
    return value if isinstance(value, dict) else {}


def write(path, name, value):
    """Replace complete JSON in one step; never open a shared temp filename."""
    descriptor, temp = tempfile.mkstemp(dir=path, prefix=".voice-", suffix=".tmp")
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(value, handle)
        os.replace(temp, path / name)
    finally:
        try:
            os.unlink(temp)
        except FileNotFoundError:
            pass


def try_lock(path):
    """Return an open, nonblocking recovery lock; close it to release it."""
    return _open_lock(path / "recover-tts.lock", blocking=False)


@contextmanager
def idle_lock(path, kind):
    """Serialize settings updates to one ready worker, not its whole startup."""
    fd = _open_lock(path / f"idle-{kind}.lock", blocking=True)
    try:
        yield
    finally:
        os.close(fd)


def _open_lock(file, blocking):
    fd = os.open(file, os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        _validate(file)
        fcntl.flock(fd, fcntl.LOCK_EX if blocking else fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as error:
        os.close(fd)
        if not blocking and error.errno in (
            errno.EAGAIN,
            errno.EACCES,
            errno.EWOULDBLOCK,
        ):
            return None
        raise
    return fd
