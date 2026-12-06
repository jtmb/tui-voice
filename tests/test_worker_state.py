"""Private idle state and recovery shared by genuinely separate speech helpers."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

from test_helper_bugs import helper

state = helper.worker_state
hidden = helper.host_platform.hidden_subprocess_kwargs
plugin = Path(__file__).resolve().parents[1]


CHILD = r"""
from pathlib import Path
import sys
from types import SimpleNamespace
import voice_helper as helper

root, mode, instant = sys.argv[1:]
root = Path(root)
now = float(instant)
helper.worker_state.host_platform.state_dir = lambda: root / "state"
helper.log_event = lambda *args, **kwargs: None
helper.time = SimpleNamespace(monotonic=lambda: now)

def starter(kind):
    global now
    assert kind == "tts"
    if mode == "hold":
        (root / "in-start").touch()
        assert sys.stdin.readline().strip() == "finish"
        now += 31  # a slow startup can take longer than the pre-launch stamp
        raise RuntimeError("synthetic slow failure")
    return {"ok": mode == "succeed"}

helper.start_worker = starter
if mode == "no-thread":
    def refused(self):
        raise RuntimeError("synthetic thread creation failure")
    helper.threading.Thread.start = refused
thread = helper.warm_speech_soon()
if thread is not None:
    thread.join(timeout=10)
    assert not thread.is_alive()
print("attempted" if thread is not None else "suppressed")
"""


class WorkerStateTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name).resolve()
        selected = patch.object(
            state.host_platform, "state_dir", return_value=self.root / "state"
        )
        selected.start()
        self.addCleanup(selected.stop)

    def args(self, mode, instant):
        return [sys.executable, "-B", "-c", CHILD, str(self.root), mode, str(instant)]

    def child_options(self):
        return {
            "cwd": plugin,
            "env": {
                **os.environ,
                "TUI_VOICE_CONFIG": str(self.root / "no-owner-config.json"),
                "TUI_VOICE_LOG_DIR": str(self.root / "logs"),
                "TUI_VOICE_ASR_SOCKET": str(self.root / "asr" / "worker.sock"),
                "TUI_VOICE_TTS_SOCKET": str(self.root / "tts" / "worker.sock"),
            },
            "stdout": subprocess.PIPE,
            "stderr": subprocess.PIPE,
            "text": True,
            **hidden(),
        }

    def run_helper(self, mode, instant):
        result = subprocess.run(
            self.args(mode, instant), timeout=15, **self.child_options()
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        return result.stdout.strip()

    def test_failure_cooldown_is_shared_across_helper_invocations(self):
        self.assertEqual(self.run_helper("fail", 1000), "attempted")
        self.assertEqual(self.run_helper("fail", 1029), "suppressed")
        self.assertEqual(self.run_helper("succeed", 1030), "attempted")
        self.assertEqual(
            self.run_helper("succeed", 1031), "attempted", "success clears the stamp"
        )

    def test_competing_helper_does_not_start_even_if_reservation_stamp_has_aged(self):
        first = subprocess.Popen(
            self.args("hold", 1000), stdin=subprocess.PIPE, **self.child_options()
        )
        try:
            deadline = time.monotonic() + 10
            while (
                not (self.root / "in-start").is_file()
                and first.poll() is None
                and time.monotonic() < deadline
            ):
                time.sleep(0.01)
            self.assertTrue(
                (self.root / "in-start").is_file(), "first helper entered its launch"
            )
            self.assertEqual(
                self.run_helper("fail", 1031),
                "suppressed",
                "the lock, not the expired stamp, protects the launch",
            )
            out, err = first.communicate("finish\n", timeout=10)
            self.assertEqual(first.returncode, 0, err)
            self.assertEqual(out.strip(), "attempted")
            self.assertEqual(
                self.run_helper("fail", 1032),
                "suppressed",
                "cooldown is refreshed from time of failure",
            )
            self.assertEqual(self.run_helper("succeed", 1062), "attempted")
        finally:
            if first.poll() is None:
                first.kill()
            first.communicate(timeout=10)

    def test_thread_creation_failure_leaves_cooldown_but_releases_lock(self):
        self.assertEqual(self.run_helper("no-thread", 1000), "suppressed")
        self.assertEqual(
            state.read(state.directory(), helper.WARM_FAILURE), {"at": 1000}
        )
        self.assertEqual(self.run_helper("fail", 1001), "suppressed")
        self.assertEqual(self.run_helper("succeed", 1031), "attempted")

    def test_invalid_or_unwritable_state_does_not_start_automatic_recovery(self):
        with (
            patch.object(state, "write", side_effect=PermissionError("read only")),
            patch.object(helper, "start_worker") as launch,
            patch.object(helper, "log_event") as logged,
        ):
            self.assertIsNone(helper.warm_speech_soon())
        launch.assert_not_called()
        self.assertEqual(
            logged.call_args.args[:2],
            ("warning", "could not start automatic speech recovery"),
        )

    @unittest.skipIf(os.name == "nt", "POSIX owner-only mode bits and symlinks")
    def test_insecure_or_linked_state_directory_is_not_read_or_repaired(self):
        target = state.directory(create=True)
        target.chmod(0o775)
        with self.assertRaises(PermissionError):
            state.directory(create=True)
        self.assertEqual(target.stat().st_mode & 0o777, 0o775)
        target.rmdir()
        outside = self.root / "other"
        outside.mkdir(0o700)
        target.symlink_to(outside, target_is_directory=True)
        with self.assertRaises(PermissionError):
            state.directory(create=True)
        self.assertEqual(list(outside.iterdir()), [])

    @unittest.skipUnless(os.name == "nt", "Windows ACLs")
    def test_windows_denies_even_an_owned_directory_with_public_access(self):
        target = state.directory(create=True)
        result = subprocess.run(
            ["icacls.exe", str(target), "/grant", "*S-1-1-0:(OI)(CI)(RX)"],
            capture_output=True,
            text=True,
            timeout=10,
            **hidden(),
        )
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)
        with self.assertRaises(PermissionError):
            state.directory(create=True)
