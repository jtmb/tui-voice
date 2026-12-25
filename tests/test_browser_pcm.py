"""Synthetic bridge input; no microphone, worker startup or saved audio."""

import base64
from contextlib import redirect_stdout
import io
import json
import threading
import tempfile
from pathlib import Path
import unittest
import wave
from types import SimpleNamespace
from unittest.mock import patch

from test_helper_bugs import helper, wav_result


def framed(pcm, step):
    chunks = (pcm[i : i + step] for i in range(0, len(pcm), step))
    return b"".join(len(c).to_bytes(2, "big") + c for c in chunks) + b"\0\0"


class ShortReads(io.BytesIO):
    def read(self, n):
        return super().read(min(n, 17))


class BrowserInputTests(unittest.TestCase):
    def test_long_turn_matches_native_recorder_with_a_pause_and_final_words(self):
        # 36 seconds of word-like pulses, a pause, then a distinct final word.
        pulse = b"\x00\x10" * 2880 + b"\0\0" * 320
        marker = b"\x00\x18" * 8000
        pcm = b"\0\0" * 3200 + pulse * 180 + b"\0\0" * 19200 + marker

        def capture(conversation, step):
            events = []
            busy = threading.Lock()
            first = threading.Event()

            def decode(data, **kwargs):
                self.assertTrue(busy.acquire(blocking=False))
                try:
                    with wave.open(io.BytesIO(base64.b64decode(data))) as audio:
                        self.assertEqual(audio.getframerate(), 16000)
                        self.assertLessEqual(audio.getnframes(), 8 * 16000)
                        samples = audio.readframes(audio.getnframes())
                    first.set()
                    return {"text": "final words" if marker in samples else "blue sky"}
                finally:
                    busy.release()

            class Source(io.BytesIO):
                def read(self, n):
                    # Keep the synthetic source from outrunning the 32 s backlog.
                    if self.tell() >= 20 * 32000 and not first.wait(5):
                        raise AssertionError("no streaming decode before the tail")
                    return super().read(n)

            recorder = SimpleNamespace(
                stdout=Source(pcm),
                stdin=io.BytesIO(),
                stderr=io.BytesIO(),
                returncode=0,
                wait=lambda timeout: 0,
                poll=lambda: 0,
            )
            with (
                patch.object(helper, "ffmpeg", return_value="fixture"),
                patch.object(helper.audio_backend, "capture_args", return_value=[]),
                patch.object(
                    helper, "start_recorder", return_value=(recorder, True)
                ) as start,
                patch.object(helper.ModelLoader, "ensure", return_value=True),
                patch.object(helper, "warm_speech_soon"),
                patch.object(helper.live_vad, "load", return_value=(None, "fixture")),
                patch.object(helper, "log_event"),
                patch.object(helper, "warm_transcribe", side_effect=decode),
            ):
                result = helper._dictate(
                    mic="fixture",
                    conversation=conversation,
                    emit=events.append,
                    browser_input=Source(framed(pcm, step)) if step else None,
                )
            self.assertEqual(start.call_count, int(not step))
            turns = [(e["turn_id"], e["text"]) for e in events if e["event"] == "turn"]
            if conversation:
                self.assertEqual([i for i, _ in turns], [1, 2])
                self.assertEqual(turns[-1][1], "final words")
            else:
                self.assertTrue(result["text"].endswith("final words"))
            boundaries = [
                e["event"]
                for e in events
                if e["event"]
                in (
                    "starting",
                    "listening",
                    "speech_start",
                    "speech_end",
                    "transcribing",
                )
            ]
            return boundaries, turns, result.get("text")

        for conversation in (False, True):
            native = capture(conversation, None)
            for step in (318, 3200):
                with self.subTest(conversation=conversation, step=step):
                    self.assertEqual(capture(conversation, step), native)

    def test_device_cadence_and_tail_independent_of_transport(self):
        pcm = b"\x00\x10" * 536013
        for cadence in (640, 3200):
            expected = [pcm[i : i + cadence] for i in range(0, len(pcm), cadence)]
            for step in (318, 3200):
                with self.subTest(step=step, cadence=cadence):
                    source = ShortReads(framed(pcm, step))
                    self.assertEqual(
                        list(helper._browser_blocks(source, cadence)), expected
                    )

    def test_disconnect_not_drain_and_reject_bad_lengths(self):
        for data in (b"", b"\x00", b"\0\x02\x12", b"\0\x02\x12\x34"):
            with self.assertRaises(EOFError):
                list(helper._browser_blocks(io.BytesIO(data), 640))
        for size in (1, 3202, 65535):
            with self.assertRaises(ValueError):
                list(helper._browser_blocks(io.BytesIO(size.to_bytes(2, "big")), 640))

    def test_both_modes_never_open_a_device(self):
        # Establish the room floor before the word; a continuous tone from
        # frame zero is correctly classified as background by Live.
        pcm = b"\0\0" * 3200 + b"\0\x10" * 16000 + b"\0\0" * 16000
        for conversation in (False, True):
            events = []
            with (
                self.subTest(conversation=conversation),
                patch.object(helper, "choose_mic", side_effect=AssertionError),
                patch.object(helper, "start_recorder", side_effect=AssertionError),
                patch.object(helper.ModelLoader, "ensure", return_value=True),
                patch.object(helper, "warm_speech_soon"),
                patch.object(helper.live_vad, "load", return_value=(None, "fixture")),
                patch.object(helper, "log_event"),
                patch.object(
                    helper, "warm_transcribe", return_value={"text": "blue sky"}
                ),
            ):
                result = helper._dictate(
                    conversation=conversation,
                    browser_input=ShortReads(framed(pcm, 962)),
                    emit=events.append,
                )
                self.assertEqual(result["device"], "browser")
                self.assertFalse(result["raw_audio_retained"])
                self.assertEqual(sum(e["event"] == "listening" for e in events), 1)
                if conversation:
                    self.assertEqual(result["turns"], 1)
                    self.assertEqual(
                        [e["text"] for e in events if e["event"] == "turn"],
                        ["blue sky"],
                    )
                else:
                    self.assertEqual(result["text"], "blue sky")


class BrowserSpeechTests(unittest.TestCase):
    def test_slow_private_sink_matches_native_chunks_and_cold_fallback(self):
        text = " ".join(f"Sentence number {n} ends here." for n in range(25))
        chunks = helper.speech_parts(text, first=64, limit=96)
        self.assertGreater(len(chunks), 3)
        original_sink = helper._browser_audio

        def play(browser, cold):
            calls, audio = [], []
            second = threading.Event()
            stream = io.StringIO()

            def synth(chunk, voice):
                calls.append((chunk, voice))
                if len(calls) == 2:
                    second.set()
                return wav_result(frames=240 + chunks.index(chunk))

            def slow(data, index, part):
                if not index:
                    self.assertTrue(second.wait(3))
                    self.assertEqual(len(calls), 2)
                self.assertLessEqual(len(calls), index + 2)
                return original_sink(data, index, part)

            with (
                tempfile.TemporaryDirectory() as root,
                patch.object(helper, "scratch_dir", return_value=Path(root)),
                patch.object(helper.host_platform, "is_windows", return_value=False),
                patch.object(
                    helper, "requested_provider", return_value=helper.CPU_PROVIDER
                ),
                patch.object(
                    helper, "speech_limits", return_value={"first": 64, "limit": 96}
                ),
                patch.object(
                    helper,
                    "warm_speak",
                    side_effect=None if cold else synth,
                    return_value=None,
                ),
                patch.object(helper, "warm_speech_soon"),
                patch.object(
                    helper, "voice", return_value=SimpleNamespace(speak=synth)
                ),
                patch.object(
                    helper,
                    "play",
                    side_effect=lambda path, seconds: audio.append(path.read_bytes()),
                ),
                patch.object(helper, "_browser_audio", side_effect=slow),
                redirect_stdout(stream),
            ):
                result = helper.say(text, "heart", browser_audio=browser)
                self.assertEqual(list(Path(root).iterdir()), [])
            self.assertEqual(result["chunks"], len(chunks))
            self.assertEqual(result["warm_chunks"], 0 if cold else len(chunks))
            self.assertCountEqual(calls, [(chunk, "heart") for chunk in chunks])
            events = [json.loads(line) for line in stream.getvalue().splitlines()]
            if browser:
                self.assertFalse(audio)
                self.assertEqual([e["chunk"] for e in events], list(range(len(chunks))))
                self.assertTrue(all(e["last"] and e["offset"] == 0 for e in events))
                return [base64.b64decode(e["wav"]) for e in events]
            self.assertEqual(
                [e["chunk"] for e in events if e["event"] == "played"],
                list(range(len(chunks))),
            )
            return audio

        native = play(False, False)
        self.assertEqual(play(True, False), native)
        self.assertEqual(play(True, True), native)

    def test_missing_clone_never_falls_back_to_another_voice(self):
        with (
            patch.object(helper.clone_store, "load", return_value={}),
            patch.object(helper, "warm_speak") as warm,
            patch.object(helper, "voice") as cold,
            patch.object(helper, "log_event"),
            redirect_stdout(io.StringIO()),
            self.assertRaises(SystemExit) as error,
        ):
            helper.say("Blue sky.", "clone:demo-123abc", browser_audio=True)
        self.assertEqual(error.exception.code, 1)
        warm.assert_not_called()
        cold.assert_not_called()

    def test_locked_clone_recording_keeps_library_entry(self):
        with (
            patch.object(
                helper.clone_store, "load", return_value={"demo": {"file": "demo.wav"}}
            ),
            patch.object(helper.clone_store, "reference_path") as path,
            patch.object(helper.clone_store, "save") as save,
            patch.object(helper, "log_event"),
            redirect_stdout(io.StringIO()),
            self.assertRaises(SystemExit) as error,
        ):
            path.return_value.unlink.side_effect = PermissionError()
            helper.clone_remove("demo")
        self.assertEqual(error.exception.code, 1)
        save.assert_not_called()

    def test_private_pipe_preserves_wav_and_never_plays_or_writes(self):
        clip = wav_result(frames=32000)
        stream = io.StringIO()
        with (
            patch.object(helper, "scratch_dir", side_effect=AssertionError),
            patch.object(helper, "play", side_effect=AssertionError),
            patch.object(helper, "warm_speak", return_value=clip) as synth,
            patch.object(
                helper, "requested_provider", return_value=helper.CPU_PROVIDER
            ),
            patch.object(helper, "speech_limits", return_value={"first": None}),
            redirect_stdout(stream),
        ):
            result = helper.say("Blue sky.", "heart", browser_audio=True)
        synth.assert_called_once_with("Blue sky.", "heart")
        self.assertFalse(result["played"])
        events = [json.loads(line) for line in stream.getvalue().splitlines()]
        self.assertGreater(len(events), 1)
        data = bytearray()
        for i, event in enumerate(events):
            self.assertEqual(event["event"], "audio")
            self.assertEqual(event["offset"], len(data))
            self.assertEqual(event["last"], i == len(events) - 1)
            block = base64.b64decode(event["wav"], validate=True)
            self.assertLessEqual(len(block), 24576)
            data.extend(block)
        self.assertEqual(
            data, helper.with_spoken_tail(base64.b64decode(clip["wav"]), "Blue sky.")
        )

    def test_stop_before_first_block(self):
        with (
            patch.object(helper, "_stop_requested", True),
            redirect_stdout(io.StringIO()) as out,
        ):
            clip = base64.b64decode(wav_result()["wav"])
            self.assertFalse(helper._browser_audio(clip, 0, None))
            self.assertEqual(out.getvalue(), "")
