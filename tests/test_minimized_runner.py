"""The retired Desktop launcher must refuse before checkout or process access."""

import os
import hashlib
import tempfile
from types import SimpleNamespace
import sys
import unittest
from pathlib import Path
from unittest.mock import patch


class MinimizedRunnerTest(unittest.TestCase):
    def test_private_startup_and_refusal(self):
        with patch.object(
            sys, "path", [str(Path(__file__).resolve().parents[1] / "tools"), *sys.path]
        ):
            import launch_minimized as launcher
        with (
            tempfile.TemporaryDirectory() as tmp,
            patch.object(subprocess := launcher.subprocess, "run") as run,
        ):
            root = Path(tmp)
            exe = root / "fake.exe"
            exe.write_bytes(b"synthetic only")
            with self.assertRaisesRegex(SystemExit, "No reviewed"):
                launcher._run(exe, root)
            run.assert_not_called()
            with (
                patch.object(
                    launcher,
                    "REVIEWED_HOSTS",
                    {hashlib.sha256(exe.read_bytes()).hexdigest()},
                ),
                patch.object(
                    subprocess,
                    "STARTUPINFO",
                    return_value=SimpleNamespace(dwFlags=8),
                    create=True,
                ),
                patch.object(subprocess, "STARTF_USESHOWWINDOW", 1, create=True),
                patch.object(subprocess, "CREATE_NO_WINDOW", 0x08000000, create=True),
                patch.dict(os.environ, OPENCODE_SERVER_PASSWORD="not inherited"),
            ):
                launcher._run(exe, root)
            run.assert_called_once()
            options = run.call_args.kwargs
            self.assertEqual(options["startupinfo"].wShowWindow, 7)
            self.assertEqual(options["startupinfo"].dwFlags, 9)
            self.assertFalse(options["shell"])
            self.assertNotIn("--launch-trace-on-top", run.call_args.args[0])
            self.assertNotIn("OPENCODE_SERVER_PASSWORD", options["env"])
            self.assertFalse(Path(options["cwd"]).exists())

    def test_no_desktop_process(self):
        with patch.object(
            sys, "path", [str(Path(__file__).resolve().parents[1] / "tools"), *sys.path]
        ):
            import native_check

        for mode, desktop in (("release-test", "fixture"), ("package-test", "")):
            with (
                self.subTest(mode=mode),
                patch.dict(os.environ, VOICE_TEST_DESKTOP=desktop),
                patch.object(sys, "argv", ["native_check.py", "stub", mode]),
                patch.object(
                    native_check.subprocess,
                    "Popen",
                    side_effect=AssertionError("process launch"),
                ) as launch,
            ):
                with self.assertRaisesRegex(SystemExit, "minimized first frame"):
                    native_check.main()
                launch.assert_not_called()
