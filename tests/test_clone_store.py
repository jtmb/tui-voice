"""Cloned-voice storage and reference-sample checks."""

import io
import os
from pathlib import Path
import struct
import sys
import tempfile
import unittest
from unittest.mock import patch
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import clone_store
import voice_helper


def tone_wav(seconds=4.0, rate=16000, amplitude=9000):
    """A steady tone long enough to count as active speech frames."""
    import math

    samples = [
        int(amplitude * math.sin(2 * math.pi * 220 * index / rate))
        for index in range(int(rate * seconds))
    ]
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(struct.pack("<%dh" % len(samples), *samples))
    return buffer.getvalue()


class CloneStoreTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.patch = patch.dict(
            os.environ, {"TUI_VOICE_CLONE_DIR": self.directory.name}
        )
        self.patch.start()

    def tearDown(self):
        self.patch.stop()
        self.directory.cleanup()

    def test_round_trip_keeps_only_existing_references(self):
        root = clone_store.root()
        (root / "ada-ab12cd.wav").write_bytes(b"RIFF")
        clone_store.save(
            {
                "ada-ab12cd": {
                    "name": "Ada",
                    "file": "ada-ab12cd.wav",
                    "base": "heart",
                    "seconds": 12.5,
                    "created": "2026-01-01T00:00:00Z",
                },
                "gone-ffffff": {"name": "Gone", "file": "gone-ffffff.wav"},
            }
        )
        clones = clone_store.load()
        self.assertEqual(sorted(clones), ["ada-ab12cd"])
        self.assertEqual(clones["ada-ab12cd"]["seconds"], 12.5)

    def test_unsafe_file_names_are_ignored(self):
        root = clone_store.root()
        (root / "outside.wav").write_bytes(b"RIFF")
        clone_store.save(
            {
                "a": {"name": "A", "file": "../outside.wav"},
                "b": {"name": "B", "file": "sub/outside.wav"},
                "c": {"name": "C", "file": "outside.wav"},
            }
        )
        self.assertEqual(sorted(clone_store.load()), ["c"])
        self.assertFalse(clone_store.safe_file("../outside.wav"))
        self.assertFalse(clone_store.safe_file("sub/outside.wav"))
        self.assertFalse(clone_store.safe_file(".hidden.wav"))

    def test_new_id_is_unique_and_portable(self):
        first = clone_store.new_id("Ada Lovelace!", {})
        self.assertTrue(first.startswith("ada-lovelace-"))
        second = clone_store.new_id("Ada Lovelace!", {first: {}})
        self.assertNotEqual(first, second)
        self.assertRegex(second, r"^[a-z0-9-]+$")


class ReferenceAnalysisTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.path = Path(self.directory.name) / "sample.wav"

    def tearDown(self):
        self.directory.cleanup()

    def test_a_steady_tone_is_trimmed_and_accepted(self):
        self.path.write_bytes(tone_wav(4.0))
        samples, seconds, ratio, peak = voice_helper.analyze_reference(self.path)
        self.assertGreater(seconds, 3.0)
        self.assertLessEqual(seconds, 4.0)
        self.assertGreater(ratio, 0.5)
        self.assertGreater(peak, 400)
        self.assertLessEqual(len(samples), 4 * 16000)

    def test_silence_is_rejected(self):
        self.path.write_bytes(tone_wav(4.0, amplitude=0))
        with self.assertRaisesRegex(ValueError, "too quiet"):
            voice_helper.analyze_reference(self.path)

    def test_short_speech_is_rejected(self):
        self.path.write_bytes(tone_wav(1.0))
        with self.assertRaisesRegex(ValueError, "at least"):
            voice_helper.analyze_reference(self.path)

    def test_clipping_is_rejected(self):
        self.path.write_bytes(tone_wav(4.0, amplitude=32767))
        with self.assertRaisesRegex(ValueError, "clipping"):
            voice_helper.analyze_reference(self.path)


if __name__ == "__main__":
    unittest.main()
