"""End one test fixture process, only after proving it is that fixture.

argv: <pid> <token>. Test cleanup must never signal a bare PID: once the
fixture ends, the operating system can give its PID to an unrelated process.
This script first takes a reference that pins one process (a Windows process
handle, a Linux pidfd), then reads that process's command line, and ends it
through the same reference only if one of its arguments is exactly the run's
unique token (a whole-argument match, never a substring).

Prints one JSON line {"result": ...}:
  "killed"      the verified fixture was running and has been ended;
  "gone"        no such process, it had already exited, or the PID now names a
                process without the token (so the fixture has ended);
  "unverified"  identity could not be proved (no pidfd support, a failed
                query); nothing was signalled. Exit status 2.
"""

import json
import os
import sys


def windows_argv(line):
    """Split a Windows command line into arguments exactly as the C runtime does."""
    import ctypes
    from ctypes import wintypes

    shell32 = ctypes.WinDLL("shell32", use_last_error=True)
    shell32.CommandLineToArgvW.restype = ctypes.POINTER(wintypes.LPWSTR)
    shell32.CommandLineToArgvW.argtypes = [
        wintypes.LPCWSTR,
        ctypes.POINTER(ctypes.c_int),
    ]
    kernel32 = ctypes.WinDLL("kernel32")
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    count = ctypes.c_int()
    argv = shell32.CommandLineToArgvW(line, ctypes.byref(count))
    if not argv:
        raise OSError("CommandLineToArgvW failed")
    try:
        return [argv[i] for i in range(count.value)]
    finally:
        kernel32.LocalFree(ctypes.cast(argv, ctypes.c_void_p))


def windows(pid, token):
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.GetExitCodeProcess.argtypes = [
        wintypes.HANDLE,
        ctypes.POINTER(wintypes.DWORD),
    ]
    kernel32.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    ntdll = ctypes.WinDLL("ntdll")
    ntdll.NtQueryInformationProcess.restype = ctypes.c_long
    ntdll.NtQueryInformationProcess.argtypes = [
        wintypes.HANDLE,
        ctypes.c_int,
        ctypes.c_void_p,
        wintypes.ULONG,
        ctypes.POINTER(wintypes.ULONG),
    ]

    class UnicodeString(ctypes.Structure):
        _fields_ = [
            ("Length", wintypes.USHORT),
            ("MaximumLength", wintypes.USHORT),
            ("Buffer", ctypes.c_void_p),
        ]

    # PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION. While this handle
    # is open, the PID cannot be given to another process.
    handle = kernel32.OpenProcess(0x0001 | 0x1000, False, pid)
    if not handle:
        return (
            "gone" if ctypes.get_last_error() == 87 else "unverified"
        )  # 87: no such PID
    try:
        code = wintypes.DWORD()
        if not kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
            return "unverified"
        if code.value != 259:  # not STILL_ACTIVE
            return "gone"
        buffer = ctypes.create_string_buffer(65536)
        needed = wintypes.ULONG()
        # 60: ProcessCommandLineInformation
        if (
            ntdll.NtQueryInformationProcess(
                handle, 60, buffer, 65536, ctypes.byref(needed)
            )
            != 0
        ):
            return "unverified"
        text = UnicodeString.from_buffer(buffer)
        if not text.Buffer:
            return "unverified"
        if token not in windows_argv(ctypes.wstring_at(text.Buffer, text.Length // 2)):
            return "gone"  # a running stranger holds the PID: the fixture has ended
        return "killed" if kernel32.TerminateProcess(handle, 1) else "unverified"
    finally:
        kernel32.CloseHandle(handle)


def linux(pid, token):
    import signal

    if not hasattr(os, "pidfd_open"):
        return "unverified"
    try:
        fd = os.pidfd_open(
            pid
        )  # pins this process: signals through fd never reach a reused PID
    except ProcessLookupError:
        return "gone"
    except OSError:
        return "unverified"
    try:
        try:
            with open(f"/proc/{pid}/cmdline", "rb") as handle:
                argv = [
                    part.decode("utf-8", "replace")
                    for part in handle.read().split(b"\0")
                    if part
                ]
        except FileNotFoundError:
            return "gone"
        except OSError:
            return "unverified"
        try:
            # Still the pinned process? If it ended after the read, the line
            # may belong to a newer process: then nothing is signalled.
            signal.pidfd_send_signal(fd, 0)
        except ProcessLookupError:
            return "gone"
        if token not in argv:
            return "gone"
        try:
            signal.pidfd_send_signal(fd, signal.SIGKILL)
        except ProcessLookupError:
            return "gone"
        return "killed"
    finally:
        os.close(fd)


def main():
    pid, token = int(sys.argv[1]), sys.argv[2]
    try:
        if os.name == "nt":
            result = windows(pid, token)
        elif sys.platform.startswith("linux"):
            result = linux(pid, token)
        else:
            result = "unverified"  # no pinning reference available here
    except Exception:  # any failed check: nothing was signalled, identity unproven
        result = "unverified"
    print(json.dumps({"result": result}), flush=True)
    return 2 if result == "unverified" else 0


if __name__ == "__main__":
    sys.exit(main())
