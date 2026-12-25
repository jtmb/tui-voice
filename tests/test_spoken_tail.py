"""Each spoken clip ends with silence, so the last word is never cut off.

Owner report 2026-12-07: a period was not respected and the end of the final
word was clipped. The voice model trims every clip to its last sound, and
native Windows playback stops a clip at its nominal length while the device
starts it slightly late. Pure WAV checks; nothing is played.
"""

import base64
from contextlib import redirect_stdout
import io
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import voice_helper as helper  # noqa: E402


def wav(frames=2400, rate=24000, width=2):
    out = io.BytesIO()
    with wave.open(out, "wb") as target:
        target.setnchannels(1)
        target.setsampwidth(width)
        target.setframerate(rate)
        target.writeframes(b"\x01" * frames * width)
    return out.getvalue()


def frames_of(data):
    with wave.open(io.BytesIO(data), "rb") as source:
        return source.getnframes(), source.readframes(source.getnframes())


class SpokenTailTests(unittest.TestCase):
    def test_a_sentence_end_gets_a_natural_pause(self):
        padded = helper.with_spoken_tail(wav(), "The fix works.")
        count, body = frames_of(padded)
        tail = int(24000 * helper.SENTENCE_TAIL_SECONDS)
        self.assertEqual(count, 2400 + tail)
        self.assertEqual(
            body[: 2400 * 2], b"\x01" * 2400 * 2, "the spoken audio is unchanged"
        )
        self.assertEqual(body[2400 * 2 :], b"\0" * tail * 2, "only silence is added")

    def test_closing_quotes_still_count_as_a_sentence_end(self):
        count, _ = frames_of(helper.with_spoken_tail(wav(), "She said “done.”"))
        self.assertEqual(count, 2400 + int(24000 * helper.SENTENCE_TAIL_SECONDS))

    def test_a_cut_phrase_gets_only_a_short_tail(self):
        count, _ = frames_of(helper.with_spoken_tail(wav(), "this continues"))
        self.assertEqual(count, 2400 + int(24000 * helper.CLAUSE_TAIL_SECONDS))
        self.assertLess(helper.CLAUSE_TAIL_SECONDS, helper.SENTENCE_TAIL_SECONDS)

    def test_eight_bit_audio_is_padded_with_its_own_silence(self):
        _, body = frames_of(helper.with_spoken_tail(wav(width=1), "Done."))
        self.assertTrue(body.endswith(b"\x80" * 10))

    def test_unreadable_audio_is_returned_unchanged(self):
        self.assertEqual(helper.with_spoken_tail(b"not a wav", "Done."), b"not a wav")

    def test_the_played_file_carries_the_tail(self):
        played = []

        def fake_play(path, seconds, **_options):
            played.append((frames_of(Path(path).read_bytes())[0], seconds))
            return True

        result = {
            "wav": base64.b64encode(wav()).decode(),
            "engine": "test",
            "providers": [],
        }
        with (
            tempfile.TemporaryDirectory() as root,
            patch.object(helper.host_platform, "is_windows", return_value=False),
            patch.object(helper, "scratch_dir", return_value=Path(root)),
            patch.object(helper, "warm_speak", return_value=result),
            patch.object(helper, "play", side_effect=fake_play),
            redirect_stdout(io.StringIO()),
        ):
            helper.say("It works.", should_play=True)
        tail = int(24000 * helper.SENTENCE_TAIL_SECONDS)
        self.assertEqual(played[0][0], 2400 + tail)
        # The announced duration includes the pause, so a native player keeps
        # running until after the last word has fully played.
        self.assertAlmostEqual(played[0][1], (2400 + tail) / 24000, places=3)


if __name__ == "__main__":
    unittest.main()
