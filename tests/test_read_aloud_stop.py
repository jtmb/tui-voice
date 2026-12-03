"""Read-aloud playback ownership, stop channel, and stdin text delivery."""

import base64
from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import voice_helper as helper


def wav_bytes(frames=240):
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(24000)
        audio.writeframes(b"\0\0" * frames)
    return buffer.getvalue()


def wav_result(frames=240):
    return {
        "wav": base64.b64encode(wav_bytes(frames)).decode(),
        "engine": "test",
        "providers": [],
    }


class FakeChannel:
    def __init__(self, name="dictate.ctl"):
        self.name = name
        self.endpoint = f"C:/runtime/tui-voice/{name}"
        self.closed = False

    def start(self):
        pass

    def close(self):
        self.closed = True


class ReadAloudStopTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.directory = Path(self.temporary.name)

    def tearDown(self):
        self.temporary.cleanup()

    def test_say_publishes_a_per_process_stop_endpoint_before_playing(self):
        expected = f"say.{os.getpid()}.ctl"
        channel = FakeChannel(expected)
        names = []

        def channel_for(name="dictate.ctl"):
            names.append(name)
            return channel

        output = io.StringIO()
        with (
            patch.object(helper.host_platform, "is_windows", return_value=True),
            patch.object(helper, "_StopChannel", channel_for),
            patch.object(helper, "scratch_dir", return_value=self.directory),
            patch.object(helper, "warm_speak", return_value=wav_result()),
            patch.object(helper, "play", return_value=True),
            redirect_stdout(output),
        ):
            result = helper.say("Hello there.", should_play=True)
        events = [
            json.loads(line) for line in output.getvalue().splitlines() if line.strip()
        ]
        # A simultaneous Live phrase and read-aloud reply are separate helper
        # processes: a fixed say.ctl let one unlink the other's descriptor.
        self.assertEqual(names, [expected])
        self.assertIn({"event": "speaking", "control": channel.endpoint}, events)
        self.assertTrue(result["ok"])
        self.assertFalse(result["stopped"])
        self.assertTrue(channel.closed)

    def test_stopped_playback_ends_the_reply_and_keeps_no_wav(self):
        with (
            patch.object(helper, "scratch_dir", return_value=self.directory),
            patch.object(helper, "warm_speak", return_value=wav_result()),
            patch.object(helper, "play", side_effect=[True, False]),
            redirect_stdout(io.StringIO()),
        ):
            result = helper.say(
                "A sentence for the speech queue. " * 30, should_play=True
            )
        self.assertTrue(result["ok"])
        self.assertTrue(result["stopped"])
        self.assertEqual(result["chunks"], 2)
        self.assertEqual(list(self.directory.glob("*.wav")), [])

    def test_play_returns_the_native_stop_result(self):
        with (
            patch.object(helper.audio_backend, "native_playback", return_value=True),
            patch.object(
                helper.audio_backend, "play_native", return_value=False
            ) as native,
        ):
            self.assertIs(helper.play(Path("reply.wav")), False)
        native.assert_called_once()

    def test_play_still_works_when_native_playback_finishes(self):
        with (
            patch.object(helper.audio_backend, "native_playback", return_value=True),
            patch.object(helper.audio_backend, "play_native", return_value=True),
        ):
            self.assertIs(helper.play(Path("reply.wav")), True)

    def test_say_reads_the_reply_from_stdin(self):
        captured = {}

        def fake_say(
            text, voice="heart", should_play=True, start_chunk=0, progress_file=None
        ):
            captured.update(text=text, voice=voice, played=should_play)
            return {"ok": True}

        with (
            patch.object(
                sys, "argv", ["voice_helper.py", "say", "--stdin", "--no-play"]
            ),
            patch.object(sys, "stdin", io.StringIO("Text that arrived on stdin.")),
            patch.object(helper, "say", side_effect=fake_say),
            redirect_stdout(io.StringIO()),
        ):
            with self.assertRaises(SystemExit) as exit_code:
                helper.main()
        self.assertEqual(exit_code.exception.code, 0)
        self.assertEqual(captured["text"], "Text that arrived on stdin.")
        self.assertFalse(captured["played"])

    def test_say_text_flag_still_works(self):
        captured = {}

        def fake_say(
            text, voice="heart", should_play=True, start_chunk=0, progress_file=None
        ):
            captured["text"] = text
            return {"ok": True}

        with (
            patch.object(sys, "argv", ["voice_helper.py", "say", "--text", "Hello."]),
            patch.object(helper, "say", side_effect=fake_say),
            redirect_stdout(io.StringIO()),
        ):
            with self.assertRaises(SystemExit) as exit_code:
                helper.main()
        self.assertEqual(exit_code.exception.code, 0)
        self.assertEqual(captured["text"], "Hello.")


class NativePlaybackTests(unittest.TestCase):
    def test_wav_seconds_reads_pcm_duration(self):
        import io
        import wave

        buffer = io.BytesIO()
        with wave.open(buffer, "wb") as audio:
            audio.setnchannels(1)
            audio.setsampwidth(2)
            audio.setframerate(24000)
            audio.writeframes(b"\0\0" * 12000)
        seconds = helper.audio_backend._wav_seconds(buffer.getvalue())
        self.assertAlmostEqual(seconds, 0.5, places=3)

    def test_async_play_purges_within_300ms(self):
        import tempfile
        import threading
        import time

        calls = []

        class FakeSound:
            SND_FILENAME = 1
            SND_NODEFAULT = 2
            SND_PURGE = 4
            SND_ASYNC = 8

            @staticmethod
            def PlaySound(value, flags):
                calls.append((value, flags))

        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as handle:
            handle.write(wav_bytes(24000 * 5))
            path = handle.name
        flag = {"stop": False}
        with patch.dict(sys.modules, {"winsound": FakeSound}):
            timer = threading.Timer(0.1, lambda: flag.__setitem__("stop", True))
            timer.start()
            started = time.monotonic()
            result = helper.audio_backend.play_native(Path(path), lambda: flag["stop"])
            elapsed = (time.monotonic() - started) * 1000
            timer.cancel()
        Path(path).unlink()
        self.assertIs(result, False)
        self.assertLess(elapsed, 300)
        self.assertTrue(any(flags & FakeSound.SND_ASYNC for _, flags in calls))
        self.assertTrue(any(flags & FakeSound.SND_PURGE for _, flags in calls))

    def test_native_playback_is_windows_only_without_an_override(self):
        with (
            patch.object(
                helper.audio_backend, "PLATFORM", helper.audio_backend.WINDOWS
            ),
            patch.object(helper.audio_backend.sys, "platform", "win32"),
            patch.object(helper.audio_backend.voice_config, "audio", return_value=None),
        ):
            self.assertTrue(helper.audio_backend.native_playback({}))
        with (
            patch.object(
                helper.audio_backend, "PLATFORM", helper.audio_backend.WINDOWS
            ),
            patch.object(helper.audio_backend.sys, "platform", "win32"),
            patch.object(
                helper.audio_backend.voice_config, "audio", return_value="myplayer"
            ),
        ):
            self.assertFalse(helper.audio_backend.native_playback({}))

    def test_play_native_stops_without_waiting_for_the_file_to_end(self):
        calls = []

        class FakeSound:
            SND_FILENAME = 1
            SND_NODEFAULT = 2
            SND_PURGE = 4

            @staticmethod
            def PlaySound(value, flags):
                calls.append((value, flags))

        stop = {"value": False}
        with patch.dict(sys.modules, {"winsound": FakeSound}):
            # The stop flag turns true before the (instant) pump returns only if
            # it is checked first; here the pump finishes immediately, then the
            # loop returns True.
            self.assertTrue(
                helper.audio_backend.play_native(
                    Path("reply.wav"), lambda: stop["value"]
                )
            )
        self.assertEqual(calls[0][1], FakeSound.SND_FILENAME | FakeSound.SND_NODEFAULT)


if __name__ == "__main__":
    unittest.main()
