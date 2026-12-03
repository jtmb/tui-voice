"""Whisper hallucination guards: fallback decoding and loop collapsing."""

from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "stack"))
import asr_worker


class FakeSegment:
    def __init__(self, text):
        self.text = text
        self.words = ()


class FakeModel:
    def __init__(self, text=""):
        self.calls = []
        self.text = text

    def transcribe(self, audio, **kwargs):
        self.calls.append(kwargs)
        return [FakeSegment(self.text)], None


class TranscribeSettingsTests(unittest.TestCase):
    def test_fallback_temperature_and_hallucination_guards_are_enabled(self):
        model = FakeModel()
        with self.assertRaises(ValueError):
            asr_worker.transcribe(model, b"not a wav")
        self.assertEqual(model.calls, [])

        result = asr_worker.transcribe(
            model, b"RIFF" + b"\x00\x00\x00\x00" + b"WAVE" + b"data"
        )
        self.assertEqual(result["text"], "")
        options = model.calls[0]
        # A fixed temperature cannot escape a repetition loop; the fallback
        # list plus the compression-ratio check can.
        self.assertEqual(options["temperature"], [0.0, 0.2, 0.4, 0.6, 0.8, 1.0])
        self.assertEqual(options["compression_ratio_threshold"], 2.4)
        self.assertEqual(options["log_prob_threshold"], -1.0)
        self.assertEqual(options["no_speech_threshold"], 0.6)
        self.assertEqual(options["hallucination_silence_threshold"], 2.0)
        self.assertGreater(options["repetition_penalty"], 1.0)
        self.assertFalse(options["condition_on_previous_text"])
        self.assertTrue(options["vad_filter"])

    def test_repeated_decoder_loop_is_collapsed(self):
        self.assertEqual(
            asr_worker.summarize([FakeSegment("four " * 100 + "Two, three.")])["text"],
            "four Two, three.",
        )
        self.assertEqual(asr_worker.summarize([FakeSegment("no no")])["text"], "no no")
        self.assertEqual(
            asr_worker.summarize([FakeSegment("Testing one, two, three.")])["text"],
            "Testing one, two, three.",
        )


if __name__ == "__main__":
    unittest.main()
