"""Regression: no hidden failure or split release between native checks."""

import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

with patch.object(
    sys, "path", [str(Path(__file__).resolve().parents[1] / "tools"), *sys.path]
):
    import native_rehearsal as runner


class Rehearsal(unittest.TestCase):
    def test_changed_receipt_during_check_stops_the_run(self):
        self.check_abort("during")

    def test_changed_receipt_between_checks_stops_the_run(self):
        self.check_abort("between")

    def test_panel_timeout_preserves_partial_output_and_cleans(self):
        self.check_abort("timeout")

    def check_abort(self, stage):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target, release = root / "target", root / "release"
            for directory in (target, release, root / "tmp"):
                directory.mkdir()
            receipt = release / "release.json"
            receipt.write_bytes(b"original")
            output = io.TextIOWrapper(io.BytesIO(), encoding="utf8")
            read = Path.read_bytes
            reads = 0

            def read_receipt(path):
                nonlocal reads
                data = read(path)
                if path == receipt:
                    reads += 1
                    # Snapshot, first preflight, then first postflight.
                    if stage == "between" and reads == 3:
                        receipt.write_bytes(b"replacement")
                return data

            def run(cmd, **kw):
                kw["stdout"].write(b"first diagnostic\n")
                if stage == "timeout":
                    self.assertEqual(cmd[0], "node")
                    self.assertEqual(kw["timeout"], 90)
                    raise subprocess.TimeoutExpired(cmd, kw["timeout"])
                if stage == "during":
                    receipt.write_bytes(b"replacement")
                return subprocess.CompletedProcess(cmd, 0)

            expected = (
                self.assertRaises(subprocess.TimeoutExpired)
                if stage == "timeout"
                else self.assertRaisesRegex(
                    RuntimeError, f"Release changed {stage} check"
                )
            )
            with (
                patch.object(runner, "check_stack"),
                patch.object(runner.artifact_env, "RUN", root),
                patch.object(
                    runner.build_voice, "destinations", return_value=(target, root)
                ),
                patch.object(runner.build_voice, "main", return_value=release),
                patch.object(subprocess, "check_output", return_value=b"1.4.4"),
                patch.object(Path, "read_bytes", read_receipt),
                patch.object(subprocess, "run", side_effect=run) as child,
                patch.object(sys, "stdout", output),
                expected,
            ):
                runner.main("bun", speech=stage == "timeout")
            self.assertEqual(child.call_count, 1)
            self.assertIn(b"first diagnostic", output.buffer.getvalue())
            self.assertEqual(list(root.iterdir()), [root / "tmp"])
            self.assertEqual(list((root / "tmp").iterdir()), [])

    def test_missing_or_redirected_stack_fails_before_build(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / "target"
            target.mkdir()
            with (
                patch.object(
                    runner.build_voice, "destinations", return_value=(target, root)
                ),
                patch.object(runner.build_voice, "main") as build,
                patch.object(subprocess, "check_output", return_value=b"1.4.4"),
                patch.dict(
                    runner.os.environ, {"TUI_VOICE_SERVICE": str(root / "redirected")}
                ),
                self.assertRaisesRegex(
                    RuntimeError, "TUI_VOICE_SERVICE.*before starting"
                ),
            ):
                runner.main("bun", speech=True)
            build.assert_not_called()
            self.assertFalse(target.exists())
            env = {
                "TUI_VOICE_SERVICE": tmp,
                "TUI_VOICE_VOICE_DIR": tmp,
                "TUI_VOICE_PYTHON": sys.executable,
                "TUI_VOICE_ASR_PYTHON": sys.executable,
                "TUI_VOICE_TTS_PYTHON": sys.executable,
            }
            runner.check_stack(env)
            for key in env:
                with self.assertRaisesRegex(RuntimeError, key):
                    runner.check_stack({**env, key: ""})

    def test_silent_panel_success_does_not_count_as_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target, release = root / "target", root / "release"
            for directory in (target, release, root / "tmp"):
                directory.mkdir()
            (release / "release.json").write_bytes(b"fixture")
            with (
                patch.object(runner, "check_stack"),
                patch.object(runner.artifact_env, "RUN", root),
                patch.object(
                    runner.build_voice, "destinations", return_value=(target, root)
                ),
                patch.object(runner.build_voice, "main", return_value=release),
                patch.object(subprocess, "check_output", return_value=b"1.4.4"),
                patch.object(
                    subprocess, "run", return_value=subprocess.CompletedProcess([], 0)
                ) as run,
                patch.object(
                    sys, "stdout", io.TextIOWrapper(io.BytesIO(), encoding="utf8")
                ),
                self.assertRaisesRegex(RuntimeError, "Missing packaged check output"),
            ):
                runner.main("bun", speech=True)
            self.assertEqual(run.call_count, 1)
            self.assertFalse(target.exists())
            self.assertFalse(release.exists())

    def test_installed_failure_preserves_both_logs_and_cleans(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            target = root / "target"
            release = root / "voice-release-fixture"
            for directory in (target, release, root / "tmp"):
                directory.mkdir()
            (release / "release.json").write_bytes(b"fixture")
            output = io.TextIOWrapper(io.BytesIO(), encoding="utf8")
            modes = []
            traces = []

            def run(cmd, **kw):
                mode, name = cmd[-2:]
                if cmd[0] == "node":
                    self.assertEqual(Path(mode).name, "panel_smoke.cjs")
                    self.assertEqual(Path(name), release)
                    mode = "panel-test"
                    kw["stdout"].write(
                        b"Packaged permission denial: stopped\nPackaged feedback, simulated devices: no overlap\ncancellation and disposal passed\n"
                    )
                else:
                    self.assertEqual(name, release.name)
                self.assertEqual(kw["stderr"], subprocess.STDOUT)
                modes.append(mode)
                traces.append(kw["env"].get("VOICE_TEST_PROVIDER_TRACE"))
                kw["stdout"].write((mode + " diagnostic\n").encode())
                return subprocess.CompletedProcess(cmd, int(mode == "installed-test"))

            with (
                patch.object(runner, "check_stack"),
                patch.object(runner.artifact_env, "RUN", root),
                patch.object(
                    runner.build_voice, "destinations", return_value=(target, root)
                ),
                patch.object(runner.build_voice, "main", return_value=release),
                patch.object(subprocess, "check_output", return_value=b"1.4.4"),
                patch.object(subprocess, "run", run),
                patch.object(sys, "stdout", output),
            ):
                self.assertEqual(runner.main("bun", speech=True), 1)
            self.assertEqual(
                modes, ["panel-test", "release-test", "release-test", "installed-test"]
            )
            self.assertEqual(traces, [None, "barge", "ownership", None])
            for mode in modes:
                self.assertIn(mode + " diagnostic", output.buffer.getvalue().decode())
            self.assertFalse(target.exists())
            self.assertFalse(release.exists())
            self.assertEqual(list((root / "tmp").iterdir()), [])
