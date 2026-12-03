"""Portable file-lock shim for the voice helper.

POSIX uses the real :mod:`fcntl`; Windows uses :mod:`msvcrt` byte-range
locking. Import this module as::

    import fcntl_compat as fcntl

and existing ``fcntl.flock`` / ``LOCK_*`` usage keeps working on both
platforms. Microsoft Windows locking is per-file-handle, so callers must
already hold one descriptor per protected file (they do).
"""

import os

try:  # POSIX
    import fcntl as _fcntl

    LOCK_SH = _fcntl.LOCK_SH
    LOCK_EX = _fcntl.LOCK_EX
    LOCK_NB = _fcntl.LOCK_NB
    LOCK_UN = _fcntl.LOCK_UN

    def flock(fd, operation):
        return _fcntl.flock(fd, operation)

except ImportError:  # Windows
    import msvcrt

    LOCK_SH = 1
    LOCK_EX = 2
    LOCK_NB = 4
    LOCK_UN = 8

    def flock(fd, operation):
        # msvcrt locks a file descriptor, while callers pass an open
        # handle (the POSIX fcntl idiom), so normalize here.
        descriptor = fd if isinstance(fd, int) else fd.fileno()
        if operation & LOCK_UN:
            msvcrt.locking(descriptor, msvcrt.LK_UNLCK, 1)
            return
        os.lseek(descriptor, 0, os.SEEK_SET)
        mode = msvcrt.LK_NBLCK if operation & LOCK_NB else msvcrt.LK_LOCK
        msvcrt.locking(descriptor, mode, 1)
