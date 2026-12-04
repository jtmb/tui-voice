"""The Windows Vulkan ASR backend and its CPU fallback selection."""

import io
import os
from pathlib import Path
import sys
import unittest
from unittest.mock import patch
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "stack"))
import asr_worker


def silent_wav(seconds=1.0, rate=16000):
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as handle:
        handle.setnchannels(1)
        handle.setsampwidth(2)
        handle.setframerate(rate)
        handle.writeframes(b"\x00\x00" * int(rate * seconds))
    return buffer.getvalue()


class VulkanSelectionTests(unittest.TestCase):
    def test_server_text_strips_and_collapses(self):
        self.assertEqual(
            asr_worker.server_text({"text": "  hello  world\n"}), "hello world"
        )
        self.assertEqual(asr_worker.server_text({"text": "four " * 40}), "four")
        self.assertEqual(asr_worker.server_text({}), "")

    def test_silence_marker_is_never_dictated(self):
        self.assertEqual(asr_worker.server_text({"text": " [BLANK_AUDIO]\n"}), "")
        self.assertEqual(
            asr_worker.server_text({"text": "hello [BLANK_AUDIO] world"}),
            "hello world",
        )

    def test_availability_needs_both_binary_and_model(self):
        with (
            patch.object(asr_worker, "VULKAN_EXE", Path("missing-server.exe")),
            patch.object(asr_worker, "VULKAN_MODEL", Path("missing-model.bin")),
            patch.object(asr_worker.host_platform, "is_windows", return_value=True),
        ):
            self.assertFalse(asr_worker.vulkan_available())

    def test_malformed_wav_is_rejected_before_http(self):
        engine = asr_worker.VulkanEngine.__new__(asr_worker.VulkanEngine)
        with self.assertRaisesRegex(ValueError, "PCM WAV"):
            engine.transcribe(b"not a wav")


@unittest.skipUnless(
    asr_worker.vulkan_available() and os.environ.get("TUI_VOICE_TEST_VULKAN") == "1",
    "set TUI_VOICE_TEST_VULKAN=1 to run the live Vulkan round trip",
)
class VulkanSmokeTests(unittest.TestCase):
    def test_engine_round_trip_and_cleanup(self):
        engine = asr_worker.VulkanEngine(4)
        try:
            result = engine.transcribe(silent_wav())
            self.assertEqual(result["text"], "")
            self.assertFalse(result["raw_audio_retained"])
            self.assertIn("Vulkan", result["engine"])
            self.assertIsNone(engine.process.poll())
        finally:
            engine.close()
        self.assertIsNotNone(engine.process.poll())


if __name__ == "__main__":
    unittest.main()
