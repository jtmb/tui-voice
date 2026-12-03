"""Bounds for the Python-side voice logs; no downloads, audio or services."""

import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import log_rotation
import setup_stack
import tts_worker as worker


class VoiceLogTests(unittest.TestCase):
    def test_setup_writer_keeps_voice_log_to_one_backup(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            with (
                patch.object(setup_stack.voice_config, "log_dir", return_value=root),
                patch.object(setup_stack, "VOICE_LOG_LIMIT", 256),
            ):
                for index in range(30):
                    setup_stack.log_event("info", "install step", index=index)

            active = root / "voice.log"
            backup = root / "voice.log.1"
            self.assertTrue(active.is_file())
            self.assertTrue(backup.is_file())
            self.assertFalse((root / "voice.log.2").exists())
            entries = [
                json.loads(line)
                for line in (
                    backup.read_text(encoding="utf-8")
                    + active.read_text(encoding="utf-8")
                ).splitlines()
                if line
            ]
            indexes = [entry["index"] for entry in entries]
            self.assertEqual(indexes, list(range(indexes[0], 30)))
            self.assertEqual(entries[-1]["index"], 29)
            self.assertEqual(entries[-1]["source"], "setup_stack")
            self.assertLessEqual(active.stat().st_size, 256 + 200)


class TtsStartupLogTests(unittest.TestCase):
    def test_worker_rotates_startup_log_before_appending(self):
        self.assertEqual(
            worker.TTS_STARTUP_LOG_LIMIT, log_rotation.TTS_STARTUP_LOG_LIMIT
        )
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "tts-startup.log"
            path.write_text("old startup output\n" * 30, encoding="utf-8")
            original = path.read_text(encoding="utf-8")
            with patch.object(worker, "TTS_STARTUP_LOG_LIMIT", 128):
                descriptor = worker.prepare_startup_log(path)
                os.write(descriptor, b"new startup output\n")
                os.close(descriptor)

            self.assertEqual(
                (Path(directory) / "tts-startup.log.1").read_text(encoding="utf-8"),
                original,
            )
            self.assertEqual(path.read_text(encoding="utf-8"), "new startup output\n")
            self.assertFalse((Path(directory) / "tts-startup.log.2").exists())
            if os.name == "posix":
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)


if __name__ == "__main__":
    unittest.main()
