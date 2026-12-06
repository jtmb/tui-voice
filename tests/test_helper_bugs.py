"""Regression checks for helper failures observed in the local voice log."""

import base64
from contextlib import redirect_stdout, redirect_stderr
import io
import json
import os

os.environ.setdefault("TUI_VOICE_NATIVE_PLAYBACK", "0")
from pathlib import Path
import signal
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

# Importing the CLI helper must not replace the test runner's signal handlers.
_signals = {
    sig: signal.getsignal(sig)
    for sig in (
        signal.SIGTERM,
        signal.SIGINT,
        getattr(signal, "SIGUSR1", signal.SIGTERM),
    )
}
try:
    import voice_helper as helper
finally:
    for _sig, _handler in _signals.items():
        signal.signal(_sig, _handler)


def wav_result(frames=240, rate=24000):
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as audio:
        audio.setnchannels(1)
        audio.setsampwidth(2)
        audio.setframerate(rate)
        audio.writeframes(b"\0\0" * frames)
    return {
        "wav": base64.b64encode(buffer.getvalue()).decode(),
        "engine": "test",
        "providers": [],
    }


class HelperBugTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.environment = patch.dict(os.environ, {}, clear=True)
        self.environment.start()
        os.environ["TUI_VOICE_NATIVE_PLAYBACK"] = "0"
        self.addCleanup(self.environment.stop)
        self.logs = patch.multiple(
            helper, LOG_DIR=self.root / "logs", LOG_FILE=self.root / "logs/voice.log"
        )
        self.logs.start()
        self.addCleanup(self.logs.stop)

    def test_thread_overrides_cannot_exceed_worker_limits(self):
        cases = [
            ("TUI_VOICE_ASR_THREADS", 16, 8),
            ("TUI_VOICE_TTS_THREADS", 99, 24),
            ("TUI_VOICE_ASR_THREADS", 0, 1),
            ("TUI_VOICE_TTS_THREADS", "not-a-number", 8),
        ]
        for name, value, expected in cases:
            with self.subTest(name=name, value=value):
                os.environ[name] = str(value)
                maximum = 8 if name.endswith("ASR_THREADS") else 24
                default = 8
                self.assertEqual(
                    helper._bounded_env_int(name, default, maximum), expected
                )

    def test_default_asr_threads_follow_physical_core_count(self):
        for logical, expected in (
            (1, 1),
            (2, 1),
            (3, 1),
            (4, 2),
            (8, 4),
            (16, 8),
            (32, 8),
        ):
            with (
                self.subTest(logical=logical),
                patch.object(helper.os, "cpu_count", return_value=logical),
                patch.object(
                    helper.os,
                    "sched_getaffinity",
                    create=True,
                    return_value=set(range(logical)),
                ),
            ):
                self.assertEqual(helper._default_asr_threads(), expected)

    def test_explicit_asr_threads_override_beats_adaptive_default(self):
        with patch.dict(os.environ, {"TUI_VOICE_ASR_THREADS": "3"}):
            value = helper._bounded_env_int(
                "TUI_VOICE_ASR_THREADS", helper._default_asr_threads(), 8
            )
        self.assertEqual(value, 3)

    def test_start_worker_passes_clamped_threads(self):
        completed = type(
            "Completed", (), {"returncode": 0, "stdout": "", "stderr": ""}
        )()
        for kind, attribute, requested, expected in (
            ("asr", "ASR_THREADS", 16, "8"),
            ("tts", "TTS_THREADS", 99, "24"),
        ):
            python = self.root / f"{kind}-python"
            script = self.root / f"{kind}-worker.py"
            python.write_text("")
            script.write_text("")
            python_attr = "ASR_PYTHON" if kind == "asr" else "TTS_PYTHON"
            script_attr = "ASR_WORKER" if kind == "asr" else "TTS_WORKER"
            with (
                self.subTest(kind=kind),
                patch.object(helper, attribute, requested),
                patch.object(helper, python_attr, python),
                patch.object(helper, script_attr, script),
                patch.object(helper, "worker_request", side_effect=[None, None]),
                patch.object(helper.subprocess, "run", return_value=completed) as run,
            ):
                helper.start_worker(kind)
            command = run.call_args.args[0]
            self.assertEqual(command[command.index("--threads") + 1], expected)

    def test_stopping_an_absent_worker_is_silent(self):
        os.environ["TUI_VOICE_TTS_SOCKET"] = str(self.root / "absent.sock")
        stderr = io.StringIO()
        with redirect_stderr(stderr):
            result = helper.stop_worker("tts")
        self.assertTrue(result["ok"])
        self.assertEqual(result["state"], "not running")
        self.assertEqual(stderr.getvalue(), "")

    def test_stop_reports_a_worker_that_still_answers_after_shutdown(self):
        with patch.object(helper, "worker_request", side_effect=[None, {"pid": 1}]):
            result = helper.stop_worker("tts")
        self.assertFalse(result["ok"])
        self.assertEqual(result["state"], "stop rejected")

    def test_warm_stop_exits_nonzero_when_worker_does_not_stop(self):
        for ok in (True, False):
            with (
                self.subTest(ok=ok),
                patch.object(
                    sys, "argv", ["voice_helper.py", "warm", "--stop", "--kind", "tts"]
                ),
                patch.object(helper, "stop_worker", return_value={"ok": ok}),
                redirect_stdout(io.StringIO()),
            ):
                with self.assertRaises(SystemExit) as failure:
                    helper.main()
                self.assertEqual(failure.exception.code, 0 if ok else 1)

    def test_warm_restart_refuses_to_report_success_when_stop_fails(self):
        with (
            patch.object(
                sys, "argv", ["voice_helper.py", "warm", "--restart", "--kind", "tts"]
            ),
            patch.object(helper, "stop_worker", return_value={"ok": False}),
            patch.object(helper, "start_worker") as start,
            redirect_stdout(io.StringIO()),
        ):
            with self.assertRaises(SystemExit) as failure:
                helper.main()
        self.assertEqual(failure.exception.code, 1)
        start.assert_not_called()

    def test_playback_failure_leaves_no_audio_file(self):
        stdout, stderr = io.StringIO(), io.StringIO()
        with (
            patch.object(helper, "scratch_dir", return_value=self.root),
            patch.object(helper, "warm_speak", return_value=wav_result()),
            patch.object(helper, "play", side_effect=RuntimeError("no audio device")),
            redirect_stdout(stdout),
            redirect_stderr(stderr),
        ):
            with self.assertRaises(SystemExit) as failure:
                helper.say("Hello there.", should_play=True)
        self.assertEqual(failure.exception.code, 1)
        self.assertEqual(list(self.root.glob("*.wav")), [])
        self.assertIn("no audio device", stdout.getvalue())

    def test_successful_say_also_removes_temp_audio(self):
        with (
            patch.object(helper, "scratch_dir", return_value=self.root),
            patch.object(helper, "warm_speak", return_value=wav_result()),
            patch.object(helper, "play"),
            redirect_stdout(io.StringIO()),
            redirect_stderr(io.StringIO()),
        ):
            result = helper.say("Hello there.", should_play=True)
        self.assertTrue(result["ok"])
        self.assertEqual(result["chunks"], 1)
        self.assertEqual(list(self.root.glob("*.wav")), [])

    def test_gain_is_applied_before_silence_detection(self):
        filters = helper.capture_filters(1.5, -35, 12)
        self.assertEqual(filters[0], "volume=12dB")
        self.assertTrue(filters[1].startswith("silencedetect="))
        self.assertIn("d=0.01", filters[1])

    def test_silence_timer_uses_the_configured_pause_once(self):
        heard, wait = helper.silence_decision("start", 1.0, False, 1.5)
        self.assertTrue(heard)
        self.assertEqual(wait, 1.5)
        heard, wait = helper.silence_decision("end", 0.0, False, 1.5)
        self.assertTrue(heard)
        self.assertIsNone(wait)

    def test_short_utterance_starts_the_pause_timer(self):
        heard, wait = helper.silence_decision("start", 0.4, False, 1.5)
        self.assertTrue(heard)
        self.assertEqual(wait, 1.5)

    def test_initial_silence_waits_for_sound(self):
        heard, wait = helper.silence_decision("start", 0.0, False, 1.5)
        self.assertFalse(heard)
        self.assertIsNone(wait)
        heard, wait = helper.silence_decision("end", 0.6, heard, 1.5)
        self.assertTrue(heard)
        self.assertIsNone(wait)
        heard, wait = helper.silence_decision("start", 2.0, heard, 1.5)
        self.assertTrue(heard)
        self.assertEqual(wait, 1.5)

    def test_early_stop_request_is_remembered(self):
        helper._stop_requested = False
        with patch.object(helper, "_current", None):
            helper.request_stop()
        self.assertTrue(helper._stop_requested)
        helper._stop_requested = False

    def test_sigterm_removes_partial_capture(self):
        path = self.root / "capture.wav"
        path.write_bytes(b"RIFF" + b"\0" * 40)
        with (
            patch.object(helper, "_current", None),
            patch.object(helper, "_capture_path", str(path)),
        ):
            with self.assertRaises(SystemExit) as failure:
                helper.stop_child()
        self.assertEqual(failure.exception.code, 1)
        self.assertFalse(path.exists())

    def test_long_reply_is_not_silently_truncated(self):
        text = ("A complete sentence for reading aloud. " * 500).strip()
        parts = helper.chunks(text)
        self.assertGreater(len(parts), 40)
        self.assertEqual(" ".join(parts), text)

    def test_pathological_reply_fails_instead_of_truncating(self):
        with self.assertRaisesRegex(ValueError, "too long to read aloud"):
            helper.chunks("x" * (helper.MAX_SPEECH_CHUNKS * 421))

    def test_say_prefetches_without_reordering_chunks(self):
        text = "A sentence for the speech queue. " * 30
        calls, played = [], []

        def fake_warm(chunk, voice):
            calls.append(chunk)
            return wav_result()

        def fake_play(path, seconds):
            played.append(path.name)

        with (
            patch.object(helper, "scratch_dir", return_value=self.root),
            patch.object(helper, "warm_speak", side_effect=fake_warm),
            patch.object(helper, "play", side_effect=fake_play),
            redirect_stdout(io.StringIO()),
            redirect_stderr(io.StringIO()),
        ):
            result = helper.say(text, should_play=True)
        self.assertTrue(result["ok"])
        self.assertGreaterEqual(result["chunks"], 2)
        self.assertEqual(result["chunks"], len(calls))
        self.assertEqual(len(played), result["chunks"])
        self.assertTrue(played[0].endswith("-0.wav"))
        self.assertTrue(played[-1].endswith(f"-{len(played) - 1}.wav"))
        self.assertEqual(list(self.root.glob("*.wav")), [])

    def test_long_wav_reaches_the_external_player_with_a_proportional_timeout(self):
        out = io.StringIO()
        with (
            patch.object(helper, "scratch_dir", return_value=self.root),
            patch.object(
                helper, "warm_speak", return_value=wav_result(105000, rate=1000)
            ),
            patch.object(helper.audio_backend, "native_playback", return_value=False),
            patch.object(
                helper.audio_backend,
                "playback_command",
                return_value=["silent-test-player"],
            ),
            patch.object(helper, "run", return_value=(0, "", "")) as run,
            redirect_stdout(out),
        ):
            self.assertTrue(helper.say("Single long chunk.")["ok"])
        run.assert_called_once_with(["silent-test-player"], timeout=115)
        events = [json.loads(line) for line in out.getvalue().splitlines()]
        self.assertIn({"event": "playing", "chunk": 0, "seconds": 105}, events)
        self.assertEqual(events[-1], {"event": "played", "chunk": 0})

    def test_truncated_wav_does_not_announce_its_header_length(self):
        result = wav_result(105000, rate=1000)
        result["wav"] = base64.b64encode(base64.b64decode(result["wav"])[:100]).decode()
        out = io.StringIO()
        with (
            patch.object(helper, "scratch_dir", return_value=self.root),
            patch.object(helper, "warm_speak", return_value=result),
            patch.object(helper, "play", return_value=False) as play,
            redirect_stdout(out),
        ):
            self.assertTrue(helper.say("Chunk with a bad header.")["stopped"])
        self.assertIsNone(play.call_args.args[1])
        events = [json.loads(line) for line in out.getvalue().splitlines()]
        self.assertEqual(events[-1], {"event": "playing", "chunk": 0})

    def test_live_batch_cli_preserves_boundaries_and_prepares_next_during_playback(
        self,
    ):
        parts = ["First sentence.", "Second sentence.", "Third sentence."]
        requested, played = [], []
        started_next = threading.Event()
        finish_next = threading.Event()
        self.addCleanup(finish_next.set)

        def synth(text, voice_id):
            requested.append(text)
            if text == parts[1]:
                started_next.set()
                if not finish_next.wait(5):
                    raise RuntimeError(
                        "second sentence was not prepared while the first played"
                    )
            return wav_result()

        def play(path, seconds):
            played.append(path.name)
            if len(played) == 1:
                self.assertTrue(started_next.wait(5))
                finish_next.set()
            return True

        with (
            patch.object(sys, "argv", ["voice_helper.py", "say", "--stdin-phrases"]),
            patch.object(sys, "stdin", io.StringIO(json.dumps(parts))),
            patch.object(helper, "scratch_dir", return_value=self.root),
            patch.object(helper, "warm_speak", side_effect=synth),
            patch.object(helper, "play", side_effect=play),
            redirect_stdout(io.StringIO()),
        ):
            with self.assertRaises(SystemExit) as status:
                helper.main()
        self.assertEqual(status.exception.code, 0)
        self.assertEqual(requested, parts)
        self.assertEqual(len(played), len(parts))

    def test_live_batch_rejects_non_sentences_and_over_budget_before_synthesis(self):
        with (
            patch.object(helper, "warm_speak") as synth,
            redirect_stdout(io.StringIO()),
        ):
            for parts in ([], ["only one"], ["a", 2], ["a", "x" * 700]):
                with self.subTest(parts=parts), self.assertRaises(SystemExit) as status:
                    helper.say(parts)
                self.assertEqual(status.exception.code, 1)
        synth.assert_not_called()

    def test_say_creates_private_progress_directory(self):
        progress = self.root / "runtime" / "speech-job.json"
        with (
            patch.object(helper, "scratch_dir", return_value=self.root),
            patch.object(helper, "warm_speak", return_value=wav_result()),
            patch.object(helper, "play"),
            redirect_stdout(io.StringIO()),
            redirect_stderr(io.StringIO()),
        ):
            result = helper.say(
                "Hello there.", should_play=False, progress_file=str(progress)
            )
        self.assertTrue(result["ok"])
        self.assertTrue(progress.is_file())
        self.assertEqual(json.loads(progress.read_text())["chunk"], 0)

    def test_say_rejects_markup_only_reply(self):
        stdout = io.StringIO()
        with (
            patch.object(helper, "scratch_dir", return_value=self.root),
            patch.object(helper, "warm_speak") as warm,
            redirect_stdout(stdout),
            redirect_stderr(io.StringIO()),
        ):
            with self.assertRaises(SystemExit) as failure:
                helper.say('```python\nprint("hidden")\n```', should_play=False)
        self.assertEqual(failure.exception.code, 1)
        self.assertIn("after removing markup", stdout.getvalue())
        warm.assert_not_called()

    def test_say_rejects_exhausted_resume_offset(self):
        stdout = io.StringIO()
        with (
            patch.object(helper, "scratch_dir", return_value=self.root),
            patch.object(helper, "warm_speak") as warm,
            redirect_stdout(stdout),
            redirect_stderr(io.StringIO()),
        ):
            with self.assertRaises(SystemExit) as failure:
                helper.say("One sentence.", should_play=False, start_chunk=1)
        self.assertEqual(failure.exception.code, 1)
        self.assertIn("No speech remains", stdout.getvalue())
        warm.assert_not_called()


class SpeechTextTests(unittest.TestCase):
    def test_unpaired_surrogates_are_removed_before_tts(self):
        # A decoded byte can surface as a lone surrogate; kokoro's phonemizer
        # raised UnicodeEncodeError and the reply went unspoken.
        self.assertEqual(helper.sanitize_text("a\udc9db"), "ab")
        self.assertEqual(helper.chunks("hello \udc9d world"), ["hello world"])
        self.assertEqual(helper.chunks("plain sentence."), ["plain sentence."])


if __name__ == "__main__":
    unittest.main()
