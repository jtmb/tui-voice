"""Live turn boundaries, interruption latency, backpressure and helper wiring."""

from contextlib import redirect_stdout
import importlib.util
import io
import json
import os
from pathlib import Path
import random
import struct
import shutil
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from live_conversation import FRAME_SIZE, LiveConversation
from live_dictation import FRAME_BYTES
from test_helper_bugs import helper, wav_result


# The stand-in model tests need NumPy (the speech stack has it); a plain
# standard-library Python skips them instead of failing (docs/TESTING.md).
HAS_NUMPY = importlib.util.find_spec("numpy") is not None
NUMPY_SKIP = "needs NumPy; run under the speech-stack Python (voice_config.py --python)"


def pcm(seconds, amplitude=1000):
    return struct.pack("<h", amplitude) * round(16000 * seconds)


def speech(seconds, amplitude=1000):
    """Long speech with the short gaps real speech has between words.

    The listener treats steady sound as room noise after a few seconds, so
    multi-second fixtures model words: 180 ms voiced, then a 20 ms gap.
    """
    period = pcm(0.18, amplitude) + pcm(0.02, 0)
    whole, rest = divmod(round(16000 * seconds) * 2, len(period))
    return period * whole + period[:rest]


def noise(seconds, rms=146, seed=7):
    """Steady random room noise; 146 is about -47 dBFS RMS."""
    rng = random.Random(seed)
    count = round(16000 * seconds)
    return struct.pack(
        f"<{count}h",
        *(max(-32768, min(32767, round(rng.gauss(0, rms)))) for _ in range(count)),
    )


class ConversationTests(unittest.TestCase):
    def listener(self, decode, events, **kwargs):
        live = LiveConversation(decode, events.append, **kwargs)
        self.addCleanup(live.cancel)
        return live

    def test_quiet_speech_starts_a_turn_like_dictation(self):
        # Amplitude 150 is about -47 dBFS RMS: ordinary speech from a microphone
        # at normal gain. The default -35 setting must admit it, exactly as
        # dictation's calibrated gate does (owner report 2026-12-05).
        events, heard = [], []
        live = self.listener(
            lambda data: heard.append(len(data)) or "quiet words", events
        )
        live.start()
        live.feed(pcm(1.0, 0))
        live.feed(pcm(0.5, 150))
        live.feed(pcm(1.0, 0))
        live.finish()
        self.assertEqual(
            [item["event"] for item in events], ["speech_start", "speech_end", "turn"]
        )
        self.assertEqual(events[-1]["text"], "quiet words")

    def wait_for(self, condition, timeout=5.0):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if condition():
                return True
            time.sleep(0.01)
        return condition()

    def test_partial_events_are_off_unless_asked_for(self):
        events = []
        live = self.listener(lambda data: "words", events)
        live.start()
        live.feed(pcm(1.0, 0))
        live.feed(speech(3.0))
        live.feed(pcm(1.0, 0))
        live.finish()
        self.assertEqual(
            [item["event"] for item in events], ["speech_start", "speech_end", "turn"]
        )

    def test_finished_phrases_are_reported_while_the_person_keeps_speaking(self):
        # Owner request 2026-12-06: what is said appears on screen as it is said.
        events, words = [], iter(["one", "two", "three"])
        live = self.listener(lambda data: next(words), events, partials=True)
        live.start()
        live.feed(pcm(1.0, 0))
        live.feed(pcm(0.5, 1000))
        live.feed(pcm(0.45, 0))  # a phrase ends; the turn is still open
        self.assertTrue(
            self.wait_for(
                lambda: {"event": "partial", "turn_id": 1, "text": "one"} in events
            )
        )
        self.assertNotIn("speech_end", [item["event"] for item in events])
        live.feed(pcm(0.5, 1000))
        live.feed(pcm(0.45, 0))
        self.assertTrue(
            self.wait_for(
                lambda: {"event": "partial", "turn_id": 1, "text": "one two"} in events
            )
        )
        live.feed(pcm(1.0, 0))
        live.finish()
        self.assertEqual(events[-1], {"event": "turn", "turn_id": 1, "text": "one two"})
        partials = [item["text"] for item in events if item["event"] == "partial"]
        self.assertEqual(partials, ["one", "one two"])

    def test_partials_add_no_recogniser_work_and_never_change_the_final(self):
        # The words so far come from phrases the helper reads anyway: with partials
        # on or off the recogniser gets exactly the same audio and the final is the same.
        results = {}
        for partials in (False, True):
            calls, events = [], []
            live = self.listener(
                lambda data, calls=calls: calls.append(len(data)) or "one",
                events,
                partials=partials,
            )
            live.start()
            live.feed(pcm(1.0, 0))
            live.feed(speech(2.5))
            live.feed(pcm(0.45, 0))
            live.feed(speech(0.5))
            live.feed(pcm(1.2, 0))
            live.finish()
            results[partials] = (calls, events[-1])
        self.assertEqual(results[False][0], results[True][0])
        self.assertEqual(results[False][1]["event"], "turn")
        self.assertEqual(results[True][1], results[False][1])

    # Only the cuts are counted here, not the readings for the screen.
    @patch("live_conversation.GLIMPSE_BYTES", 1 << 30)
    def test_fast_previews_preserve_repeated_words_across_acoustic_gaps(self):
        events, requests = [], []
        answers = iter(["I said yes.", "Yes, keep going.", "To the gate."])

        def decode(data):
            requests.append(data)
            return next(answers)

        # Silero can still score speech in a gap. The very quiet audio marks
        # the cut, but must not affect the normal silence endpoint.
        live = self.listener(decode, events, fast_preview=True, vad=lambda data: 0.9)
        live.start()
        gap = pcm(0.04, 20)
        first = pcm(0.1, 0) + speech(1.42) + gap
        live.feed(first)
        self.assertTrue(
            self.wait_for(lambda: any(item["event"] == "partial" for item in events))
        )
        self.assertEqual(requests, [first])
        # Single quiet frames and a two-second timer cannot force a cut.
        second = speech(2.42)
        live.feed(second + gap[:FRAME_SIZE])
        self.assertEqual(live.pending_bytes, 0)
        live.feed(gap[FRAME_SIZE:])
        self.assertTrue(
            self.wait_for(
                lambda: sum(item["event"] == "partial" for item in events) == 2
            )
        )
        self.assertNotIn("speech_end", [item["event"] for item in events])
        self.assertEqual(requests, [first, second + gap])
        tail = speech(0.38) + pcm(0.8, 0)
        live.feed(tail)
        live.finish()
        self.assertEqual(requests, [first, second + gap, tail])
        self.assertEqual(
            [item["text"] for item in events if item["event"] == "partial"][:2],
            ["I said yes.", "I said yes. Yes, keep going."],
        )
        self.assertEqual(
            events[-1],
            {
                "event": "turn",
                "turn_id": 1,
                "text": "I said yes. Yes, keep going. To the gate.",
            },
        )

    # Only the cuts are counted here, not the readings for the screen.
    @patch("live_conversation.GLIMPSE_BYTES", 1 << 30)
    def test_fast_previews_skip_early_cuts_while_busy_but_keep_the_hard_limit(self):
        events, requests = [], []
        entered, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        answers = iter(["one yes", "yes three", "three four"])

        def decode(data):
            requests.append(data)
            entered.set()
            self.assertTrue(release.wait(5))
            return next(answers)

        live = self.listener(decode, events, fast_preview=True)
        live.start()
        first = pcm(0.1, 0) + speech(1.42) + pcm(0.04, 0)
        live.feed(first)
        self.assertTrue(entered.wait(5))

        # Even a pause that would have made an old phrase cut must not queue
        # behind the blocked decoder. More audio still forces the 8 s limit.
        rest = speech(3) + pcm(0.38, 0) + speech(4)
        live.feed(rest)
        with live.condition:
            self.assertEqual(live.pending_bytes, len(first))
            self.assertEqual(len(live.jobs), 0)
        tail = speech(0.98) + pcm(0.8, 0)
        live.feed(tail)
        self.assertEqual(events[-1]["event"], "speech_end")
        self.assertEqual(requests, [first])
        release.set()
        live.finish()
        self.assertEqual(len(requests), 3)
        self.assertEqual(len(requests[1]), 8 * FRAME_BYTES)
        overlap = round(0.3 * FRAME_BYTES)
        self.assertEqual(
            requests[0] + requests[1] + requests[2][overlap:],
            first + rest + tail,
        )
        self.assertEqual(events[-1]["text"], "one yes yes three four")

    def spoken(self, decode, seconds=3.0):
        """Speech in a room that is never quiet, at the pace of a microphone."""
        events = []
        live = self.listener(
            decode,
            events,
            fast_preview=True,
            vad=lambda data: 0.9 if max(struct.unpack("<320h", data)) > 500 else 0.0,
        )
        live.start()
        sound = speech(seconds) + noise(1.0, rms=60)
        hiss = noise(seconds + 1.0, rms=60)
        mixed = struct.pack(
            f"<{len(sound) // 2}h",
            *(
                a + b
                for a, b in zip(
                    struct.unpack(f"<{len(sound) // 2}h", sound),
                    struct.unpack(f"<{len(hiss) // 2}h", hiss),
                )
            ),
        )
        for offset in range(0, len(mixed), FRAME_SIZE):
            live.feed(mixed[offset : offset + FRAME_SIZE])
            time.sleep(0.004)
        live.finish()
        return events

    def test_words_appear_while_speaking_in_a_room_that_is_never_quiet(self):
        # Owner report 2026-12-24: Live showed nothing until the pause.
        sizes = []

        def decode(data):
            sizes.append(len(data))
            return f"{len(data) // 6400} words"

        events = self.spoken(decode)
        kinds = [item["event"] for item in events]
        early = kinds[: kinds.index("speech_end")].count("partial")
        self.assertGreaterEqual(early, 2)
        self.assertEqual(kinds.count("turn"), 1)
        self.assertEqual(kinds[-1], "turn")
        # The final reads the whole phrase once; no early reading is part of it.
        self.assertEqual(events[-1]["text"], f"{sizes[-1] // 6400} words")
        self.assertEqual(sizes[-1], max(sizes))

    def test_a_slow_recogniser_gets_one_early_reading_and_no_more(self):
        calls = []

        def slow(data):
            calls.append(len(data))
            time.sleep(0.05)
            return "words"

        with patch("live_conversation.GLIMPSE_MAX_SECONDS", 0.01):
            events = self.spoken(slow)
        # The first reading measures the speed; then only the final is read.
        self.assertEqual(len(calls), 2)
        self.assertEqual(events[-1], {"event": "turn", "turn_id": 1, "text": "words"})

    def test_an_early_reading_must_fit_in_the_pause_that_ends_a_turn(self):
        live = self.listener(lambda data: "words", [], fast_preview=True)
        live.active = live.segment_has_voice = True
        live.silence_bytes = round(0.8 * FRAME_BYTES)
        live.audio = bytearray(pcm(2.0))
        live.decode_seconds, live.decoded_bytes = 0.25, len(live.audio)
        self.assertTrue(live._glimpse_ready())
        # A longer phrase takes longer: three times the sound, 0.75 s.
        live.audio = bytearray(pcm(6.0))
        self.assertFalse(live._glimpse_ready())
        # A shorter pause leaves less time.
        live.audio = bytearray(pcm(2.0))
        live.silence_bytes = round(0.4 * FRAME_BYTES)
        self.assertFalse(live._glimpse_ready())

    def test_preview_reserves_margin_after_elapsed_quiet(self):
        live = self.listener(lambda data: "words", [], fast_preview=True)
        live.active = live.segment_has_voice = True
        live.audio = bytearray(pcm(2.0))
        live.decoded_bytes = len(live.audio)
        for pause, quiet, cost, ready in [
            (800, 0, 600, True),
            (800, 100, 600, False),
            (800, 100, 500, True),
            (800, 0, 601, False),
            (200, 0, 0, True),
            (200, 0, 1, False),
            (200, 100, 0, False),
        ]:
            with self.subTest(pause=pause, quiet=quiet, cost=cost):
                live.silence_bytes = pause * FRAME_BYTES // 1000
                live.quiet_bytes = quiet * FRAME_BYTES // 1000
                live.decode_seconds = cost / 1000
                self.assertEqual(live._glimpse_ready(), ready)

    def test_no_early_reading_starts_in_the_pause_that_ends_a_turn(self):
        live = self.listener(lambda data: "words", [], fast_preview=True)
        live.active = live.segment_has_voice = True
        live.audio = bytearray(pcm(2.0))
        self.assertTrue(live._glimpse_ready())
        live.quiet_bytes = round(0.2 * FRAME_BYTES)
        self.assertFalse(live._glimpse_ready())
        live.quiet_bytes = 0
        live.jobs.append(("end", 1, b"", False))
        self.assertFalse(live._glimpse_ready())
        live.jobs.clear()
        live.fast_preview = False
        self.assertFalse(live._glimpse_ready())

    def test_a_slow_recogniser_only_delays_the_partials_never_the_final_order(self):
        events, gate = [], threading.Event()

        def slow(data):
            gate.wait(5)
            return "words"

        live = self.listener(slow, events, partials=True)
        live.start()
        live.feed(pcm(1.0, 0))
        live.feed(speech(0.5))
        live.feed(pcm(0.45, 0))  # a phrase is finished but not yet read
        live.feed(pcm(1.0, 0))
        self.assertNotIn("turn", [item["event"] for item in events])
        gate.set()
        live.finish()
        self.assertEqual(
            [item["event"] for item in events if item["event"] != "partial"],
            ["speech_start", "speech_end", "turn"],
        )
        self.assertEqual(events[-1], {"event": "turn", "turn_id": 1, "text": "words"})

    def test_room_noise_after_speech_still_ends_the_turn(self):
        # Reviewer 2026-12-05: steady noise above the calibrated gate (about
        # -47 dBFS) after speech must not keep the turn open for ever.
        events = []
        live = self.listener(lambda data: "words", events)
        live.start()
        live.feed(pcm(1.0, 0))
        live.feed(pcm(0.4, 1000))
        live.feed(noise(5.0))
        ended = [item for item in events if item["event"] == "speech_end"]
        self.assertEqual(
            ended, [{"event": "speech_end", "turn_id": 1, "reason": "silence"}]
        )
        live.finish()
        self.assertEqual(
            [item["event"] for item in events], ["speech_start", "speech_end", "turn"]
        )

    def test_background_that_varies_still_ends_the_turn(self):
        # Reviewer round 3: background alternating 100 and 220 (6.85 dB apart,
        # both above the calibrated gate) must still end the turn.
        events = []
        live = self.listener(lambda data: "words", events)
        live.start()
        live.feed(pcm(1.0, 0))
        live.feed(pcm(0.4, 1000))
        live.feed((pcm(0.2, 100) + pcm(0.2, 220)) * 15)
        ended = [item for item in events if item["event"] == "speech_end"]
        self.assertEqual(
            ended, [{"event": "speech_end", "turn_id": 1, "reason": "silence"}]
        )
        live.finish()
        self.assertEqual(
            [item["event"] for item in events], ["speech_start", "speech_end", "turn"]
        )

    def test_speech_with_soft_word_gaps_is_not_learned_as_noise(self):
        # Reviewer round 2: word gaps are rarely silent. Five seconds of
        # 180 ms at 1000 and 20 ms at 350 must stay one open turn; the floor
        # must not rise to the speaker's own voice once the silence ages out.
        events = []
        live = self.listener(lambda data: "words", events)
        live.start()
        live.feed(pcm(1.0, 0))
        live.feed((pcm(0.18, 1000) + pcm(0.02, 350)) * 25)
        self.assertEqual(events, [{"event": "speech_start", "turn_id": 1}])
        live.feed(pcm(1.0, 0))
        live.finish()
        self.assertEqual(
            [item["event"] for item in events], ["speech_start", "speech_end", "turn"]
        )

    def test_steady_room_noise_never_starts_a_turn(self):
        events = []
        live = self.listener(lambda data: "noise", events)
        live.start()
        live.feed(noise(10.0, seed=3))
        self.assertEqual(events, [], "room noise must not interrupt a spoken reply")
        # Ordinary speech over the same noise still starts and ends a turn.
        live.feed(pcm(1.0, 1000) + noise(3.0, seed=4))
        live.finish()
        self.assertEqual(
            [item["event"] for item in events], ["speech_start", "speech_end", "turn"]
        )

    def test_the_quiet_lead_before_detection_is_kept(self):
        # A soft first word just below the gate, then normal speech: the 0.6 s
        # before detection is sent with the turn, so the first word survives.
        events, heard = [], []
        live = self.listener(lambda data: heard.append(bytes(data)) or "text", events)
        live.start()
        live.feed(pcm(1.0, 0))
        live.feed(pcm(0.5, 40))  # soft onset, below the gate
        live.feed(pcm(0.4, 1000))  # the first loud syllables
        live.feed(pcm(1.0, 0))
        live.finish()
        audio = b"".join(heard)
        soft = struct.pack("<h", 40)
        lead = len(audio[: audio.index(struct.pack("<h", 1000))]) // 2 / 16000
        self.assertIn(soft, audio)
        self.assertGreaterEqual(
            lead, 0.45, f"only {lead:.2f} s of the soft lead was kept"
        )

    def test_debounced_interrupt_and_endpoint_do_not_wait_for_busy_asr(self):
        entered, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        events = []

        def decode(data):
            entered.set()
            self.assertTrue(release.wait(2))
            return "first"

        live = self.listener(decode, events)
        live.start()
        live.feed(pcm(0.06))
        live.feed(pcm(0.1, 0))
        self.assertEqual(events, [], "a brief click must not interrupt playback")
        live.feed(pcm(0.08))
        self.assertEqual(events, [])
        live.feed(pcm(0.02))
        self.assertEqual(events, [{"event": "speech_start", "turn_id": 1}])
        live.feed(pcm(0.3, 0))  # Early phrase ASR starts before the turn ends.
        self.assertTrue(entered.wait(2))
        live.feed(pcm(0.5, 0))
        live.feed(pcm(0.1))
        self.assertEqual(
            [(item["event"], item["turn_id"]) for item in events],
            [("speech_start", 1), ("speech_end", 1), ("speech_start", 2)],
        )
        release.set()
        live.finish()
        self.assertEqual(
            [item["turn_id"] for item in events if item["event"] == "turn"], [1, 2]
        )

    def test_final_turn_waits_for_inflight_chunk_and_keeps_last_word(self):
        entered, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        events, lengths = [], []

        def decode(data):
            lengths.append(len(data))
            if len(lengths) == 1:
                entered.set()
                self.assertTrue(release.wait(2))
                return "The eight second boundary"
            return "boundary has the final word."

        live = self.listener(decode, events)
        live.start()
        live.feed(speech(8))
        self.assertTrue(entered.wait(2))
        live.feed(speech(0.5))
        live.feed(pcm(0.8, 0))
        self.assertEqual(events[-1]["event"], "speech_end")
        self.assertFalse(any(item["event"] == "turn" for item in events))
        release.set()
        live.finish()
        self.assertEqual(
            [item for item in events if item["event"] == "turn"],
            [
                {
                    "event": "turn",
                    "turn_id": 1,
                    "text": "The eight second boundary has the final word.",
                }
            ],
        )
        self.assertEqual(lengths, [8 * FRAME_BYTES, round(1.1 * FRAME_BYTES)])

    def test_long_speech_is_one_turn_with_bounded_overlapping_requests(self):
        events, lengths = [], []
        live = self.listener(
            lambda data: lengths.append(len(data)) or "words",
            events,
            max_pending_seconds=64,
        )
        live.feed(speech(40))
        self.assertEqual(events, [{"event": "speech_start", "turn_id": 1}])
        live.start()
        live.finish()
        self.assertLessEqual(max(lengths), 8 * FRAME_BYTES)
        self.assertEqual(
            sum(lengths) - round(0.3 * FRAME_BYTES) * (len(lengths) - 1),
            40 * FRAME_BYTES,
        )
        self.assertEqual(
            [item["turn_id"] for item in events if item["event"] == "turn"], [1]
        )
        self.assertEqual(
            events[-2], {"event": "speech_end", "turn_id": 1, "reason": "stop"}
        )

    def test_silence_keeps_listener_on_and_empty_recognition_still_completes(self):
        events = []
        live = self.listener(lambda data: "", events)
        live.start()
        live.feed(pcm(60, 0))
        self.assertEqual(events, [])
        live.feed(pcm(0.3))
        live.feed(pcm(0.8, 0))
        live.feed(pcm(60, 0))
        self.assertFalse(live.done)
        live.feed(pcm(0.3))
        live.finish()
        self.assertEqual(
            [item for item in events if item["event"] == "turn"],
            [
                {"event": "turn", "turn_id": 1, "text": ""},
                {"event": "turn", "turn_id": 2, "text": ""},
            ],
        )

    def test_short_pause_splits_asr_phrases_without_finishing_user_turn(self):
        events, calls = [], []
        live = self.listener(
            lambda data: calls.append(data) or f"phrase{len(calls)}", events
        )
        live.feed(speech(0.5))
        live.feed(pcm(0.4, 0))
        live.feed(speech(0.5))
        self.assertFalse(any(item["event"] == "speech_end" for item in events))
        live.start()
        live.finish()
        self.assertEqual(
            events[-1], {"event": "turn", "turn_id": 1, "text": "phrase1 phrase2"}
        )

    def test_backlog_limit_counts_the_request_already_in_flight(self):
        entered, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)

        def decode(data):
            entered.set()
            release.wait(2)
            return "late"

        live = self.listener(decode, [], max_pending_seconds=9)
        live.start()
        live.feed(speech(8))
        self.assertTrue(entered.wait(2))
        with self.assertRaisesRegex(RuntimeError, "fell behind"):
            live.feed(speech(8))
        live.cancel()
        release.set()
        live.thread.join(2)

    def test_cancel_discards_late_result_and_inference_error_is_reported(self):
        entered, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        events = []

        def decode(data):
            entered.set()
            release.wait(2)
            return "must not arrive"

        live = self.listener(decode, events)
        live.start()
        live.feed(speech(0.5))
        live.feed(pcm(0.8, 0))
        self.assertTrue(entered.wait(2))
        live.cancel()
        release.set()
        live.thread.join(2)
        self.assertFalse(any(item["event"] == "turn" for item in events))

        def fail(data):
            raise RuntimeError("ASR disconnected")

        live = self.listener(fail, [])
        live.feed(pcm(0.1, 0) + pcm(0.3))
        live.start()
        with self.assertRaisesRegex(RuntimeError, "ASR disconnected"):
            live.finish()


class FakeVoice:
    """A stand-in speech model: the probability for a frame is chosen by the
    frame's first sample, so fixtures say exactly what the model hears."""

    def __init__(self, voices):
        self.voices = voices
        self.frames = 0

    def __call__(self, block):
        self.frames += 1
        first = abs(struct.unpack("<h", block[:2])[0])
        return self.voices.get(first, 0.02)


class SpeechModelGateTests(unittest.TestCase):
    """Owner decision 2026-12-05: with the local speech model present, the
    model, not loudness, decides whether a frame is a voice."""

    def listener(self, voices, events, **kwargs):
        live = LiveConversation(
            lambda data: "words", events.append, vad=FakeVoice(voices), **kwargs
        )
        self.addCleanup(live.cancel)
        live.start()
        return live

    def kinds(self, events):
        return [item["event"] for item in events]

    def test_noise_switching_on_never_starts_a_turn(self):
        # Reviewer round 4: steady noise beginning after silence started a
        # false turn (and interrupted a reply) before any floor could adapt.
        events = []
        live = self.listener({1000: 0.9}, events)
        live.feed(pcm(1.0, 0))
        live.feed(pcm(3.0, 150))
        live.feed(noise(3.0))
        self.assertEqual(events, [], "the model hears no voice in a fan")
        live.finish()

    def test_speech_with_close_quiet_parts_is_never_cut(self):
        # Reviewer round 4: 180 ms at 1000 and 20 ms at 430 (7.3 dB) for 5 s.
        # The quiet parts score 0.4 (above the 0.35 hold), so the turn stays
        # open however long it runs.
        events = []
        live = self.listener({1000: 0.9, 430: 0.4}, events)
        live.feed(pcm(1.0, 0))
        live.feed((pcm(0.18, 1000) + pcm(0.02, 430)) * 25)
        self.assertEqual(self.kinds(events), ["speech_start"])
        live.feed(pcm(1.0, 0))
        live.finish()
        self.assertEqual(self.kinds(events), ["speech_start", "speech_end", "turn"])

    def test_noise_after_speech_ends_the_turn_on_the_pause(self):
        events = []
        live = self.listener({1000: 0.9}, events)
        live.feed(pcm(1.0, 0))
        live.feed(pcm(0.4, 1000))
        # The level rule learns the steady hum within 1 s; then the 0.8 s pause.
        live.feed(pcm(2.0, 150))
        self.assertEqual(
            events[-1], {"event": "speech_end", "turn_id": 1, "reason": "silence"}
        )
        live.feed(noise(3.0))
        live.finish()
        self.assertEqual(self.kinds(events), ["speech_start", "speech_end", "turn"])

    def test_a_word_the_model_scores_late_keeps_the_turn_open(self):
        # The model scores 32 ms windows, so a word's first frames can read as
        # "no voice" (800 here). A real 0.78 s gap must not measure as 0.80 s
        # and split the sentence ("Hello." | "this thing alive.").
        events = []
        live = self.listener({1000: 0.9}, events)
        live.feed(pcm(1.0, 0))
        live.feed(pcm(0.4, 1000) + pcm(0.78, 0) + pcm(0.04, 800) + pcm(0.3, 1000))
        self.assertEqual(self.kinds(events), ["speech_start"])
        live.feed(pcm(1.0, 0))
        live.finish()
        self.assertEqual(self.kinds(events), ["speech_start", "speech_end", "turn"])

    def test_pulsing_noise_the_model_rejects_cannot_hold_the_turn(self):
        # Reviewer round 5: after speech, 200 ms at 100 and 200 ms at 300 (the
        # model hears no voice). Loudness alone must not reset the pause timer.
        events = []
        live = self.listener({1000: 0.9}, events)
        live.feed(pcm(1.0, 0))
        live.feed(pcm(0.4, 1000))
        live.feed((pcm(0.2, 100) + pcm(0.2, 300)) * 5)
        self.assertEqual(
            [item for item in events if item["event"] == "speech_end"],
            [{"event": "speech_end", "turn_id": 1, "reason": "silence"}],
        )
        live.finish()
        self.assertEqual(self.kinds(events), ["speech_start", "speech_end", "turn"])

    def test_a_model_failing_mid_capture_falls_back_to_the_level_gate(self):
        events, calls = [], []

        def broken(block):
            calls.append(1)
            if len(calls) > 60:
                raise RuntimeError("model gave up")
            return 0.02

        live = LiveConversation(lambda data: "words", events.append, vad=broken)
        self.addCleanup(live.cancel)
        live.start()
        live.feed(pcm(1.0, 0) + pcm(1.0, 0))
        live.feed(pcm(0.5, 1000) + pcm(1.0, 0))
        live.finish()
        self.assertIsNone(live.vad)
        self.assertIn("model gave up", live.vad_error)
        self.assertEqual(self.kinds(events), ["speech_start", "speech_end", "turn"])

    def test_a_model_failing_mid_turn_after_an_unscored_frame_still_ends_it(self):
        # Reviewer round 6: the model fails right after one loud frame it had
        # not confirmed. The grace must not wait for a model that is gone.
        events, seen = [], {"pending": False}

        def failing(block):
            first = abs(struct.unpack("<h", block[:2])[0])
            if first == 800:
                seen["pending"] = True
                return 0.02
            if seen["pending"]:
                raise RuntimeError("model gave up")
            return 0.9 if first == 1000 else 0.02

        live = LiveConversation(lambda data: "words", events.append, vad=failing)
        self.addCleanup(live.cancel)
        live.start()
        live.feed(pcm(1.0, 0) + pcm(0.4, 1000) + pcm(0.02, 800) + pcm(1.0, 0))
        self.assertIsNone(live.vad)
        self.assertEqual(
            [item for item in events if item["event"] == "speech_end"],
            [{"event": "speech_end", "turn_id": 1, "reason": "silence"}],
            "the open turn ends by silence before finish()",
        )
        live.finish()

    def test_hold_is_lower_than_start(self):
        events = []
        live = self.listener({1000: 0.9, 300: 0.4}, events)
        live.feed(pcm(1.0, 0))
        live.feed(pcm(1.0, 300))
        self.assertEqual(events, [], "0.4 is below the 0.5 needed to start")
        live.feed(pcm(0.3, 1000) + pcm(2.0, 300))
        self.assertEqual(self.kinds(events), ["speech_start"], "0.4 keeps it open")
        live.finish()

    def test_the_calibrated_level_gate_still_applies(self):
        # Quiet speech (150, about -47 dBFS) is heard; a faint voice far below
        # the gate (20, about -64 dBFS) is not, even if the model calls it voice.
        events = []
        live = self.listener({150: 0.9, 20: 0.9}, events)
        live.feed(pcm(1.0, 0))
        live.feed(pcm(1.0, 20))
        self.assertEqual(events, [])
        live.feed(pcm(0.5, 150) + pcm(1.0, 0))
        live.finish()
        self.assertEqual(self.kinds(events), ["speech_start", "speech_end", "turn"])


class SpeechModelLoaderTests(unittest.TestCase):
    def test_missing_model_falls_back_with_a_reason(self):
        import live_vad

        with patch.dict(
            os.environ,
            {"TUI_VOICE_VAD_MODEL": str(Path(__file__).parent / "no-such-model.onnx")},
        ):
            stream, reason = live_vad.load()
        self.assertIsNone(stream)
        self.assertTrue(reason)

    @unittest.skipUnless(HAS_NUMPY, NUMPY_SKIP)
    def test_a_model_that_opens_but_cannot_score_is_not_reported_ready(self):
        import numpy as np
        import live_vad

        class WrongInputs:
            def run(self, outputs, feeds):
                raise ValueError("Invalid input name: input")

        class NotAScore:
            def run(self, outputs, feeds):
                return np.array([[float("nan")]]), feeds["h"], feeds["c"]

        for session in (WrongInputs(), NotAScore()):
            with self.subTest(session=type(session).__name__):
                stream, reason = live_vad.verified(live_vad.SileroStream(session, np))
                self.assertIsNone(stream)
                self.assertIn("cannot score audio", reason)

    @unittest.skipUnless(HAS_NUMPY, NUMPY_SKIP)
    def test_load_refuses_an_override_that_opens_but_cannot_score(self):
        # Reviewer round 5: the override opens, then fails on audio. load()
        # must report that before Live logs "ready" and starts listening.
        import types
        import live_vad

        class WrongInputs:
            def __init__(self, *args, **kwargs):
                pass

            def run(self, outputs, feeds):
                raise ValueError("Invalid input name: input")

        runtime = types.SimpleNamespace(
            SessionOptions=lambda: types.SimpleNamespace(), InferenceSession=WrongInputs
        )
        with (
            patch.dict(sys.modules, {"onnxruntime": runtime}),
            patch.dict(os.environ, {"TUI_VOICE_VAD_MODEL": __file__}),
        ):
            stream, reason = live_vad.load()
        self.assertIsNone(stream)
        self.assertIn("cannot score audio", reason)

    @unittest.skipUnless(HAS_NUMPY, NUMPY_SKIP)
    def test_a_model_scoring_nan_after_start_up_falls_back(self):
        # Reviewer round 6: valid for the start-up check, NaN for live audio.
        import numpy as np
        import live_vad

        class LaterNaN:
            calls = 0

            def run(self, outputs, feeds):
                LaterNaN.calls += 1
                score = 0.1 if LaterNaN.calls == 1 else float("nan")
                return np.array([[score]]), feeds["h"], feeds["c"]

        stream, reason = live_vad.verified(live_vad.SileroStream(LaterNaN(), np))
        self.assertIsNone(reason)
        events = []
        live = LiveConversation(lambda data: "words", events.append, vad=stream)
        self.addCleanup(live.cancel)
        live.start()
        live.feed(pcm(1.0, 0) + pcm(0.5, 1000) + pcm(1.0, 0))
        live.finish()
        self.assertIsNone(live.vad)
        self.assertIn("invalid score", live.vad_error)
        self.assertEqual(
            [item["event"] for item in events], ["speech_start", "speech_end", "turn"]
        )

    @unittest.skipUnless(HAS_NUMPY, NUMPY_SKIP)
    def test_a_verified_model_starts_capture_with_clean_state(self):
        import numpy as np
        import live_vad

        class Scores:
            def run(self, outputs, feeds):
                return np.array([[0.1]]), feeds["h"] + 1, feeds["c"] + 1

        stream, reason = live_vad.verified(live_vad.SileroStream(Scores(), np))
        self.assertIsNone(reason)
        self.assertIsNone(stream.probability)
        self.assertEqual(float(stream.h.sum()), 0.0)
        self.assertEqual(float(abs(stream.context).sum()), 0.0)

    def test_real_local_model_hears_no_voice_in_silence_tone_or_noise(self):
        import live_vad

        stream, reason = live_vad.load()
        if stream is None:
            self.skipTest(f"local speech model not available here: {reason}")
        probabilities = []
        for chunk in (pcm(1.0, 0), pcm(2.0, 150), noise(3.0), pcm(1.0, 1000)):
            for start in range(0, len(chunk), FRAME_SIZE):
                value = stream(chunk[start : start + FRAME_SIZE])
                if value is not None:
                    probabilities.append(value)
        self.assertGreater(len(probabilities), 100)
        self.assertLess(max(probabilities), 0.5, "no voice in silence, tones or noise")


class ListenHelperTests(unittest.TestCase):
    def setUp(self):
        # These fixtures are tones; pin the level gate so the result does not
        # depend on whether this interpreter can run the local speech model.
        patcher = patch.object(
            helper.live_vad, "load", return_value=(None, "pinned by test")
        )
        self.vad_load = patcher.start()
        self.addCleanup(patcher.stop)
        # Never write test events into the owner's real voice.log; tests that
        # check a log line patch log_event themselves.
        quiet = patch.object(helper, "log_event")
        quiet.start()
        self.addCleanup(quiet.stop)
        # Listen exercises when recovery is requested; separate process tests
        # exercise the real recovery lock and stamp.
        warm = patch.object(helper, "warm_speech_soon")
        self.prewarm = warm.start()
        self.addCleanup(warm.stop)
        # Keep the live tests on the historical chunk plan: the real machine's
        # measured rate cache must not change a fixture's chunk count.
        plan = patch.object(
            helper, "speech_limits", return_value={"first": None, "limit": 420}
        )
        plan.start()
        self.addCleanup(plan.stop)
        runtime = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, runtime, True)
        self.runtime = runtime
        socket_path = patch.object(
            helper, "tts_socket", return_value=runtime / "tts.sock"
        )
        socket_path.start()
        self.addCleanup(socket_path.stop)

    def tearDown(self):
        helper._stop_requested = False

    def _listen_with_slow_model(self, release_after, audio=None):
        """Run listen() with a speech model that finishes loading only after
        the recorder delivered `release_after` bytes. Like the real Silero
        model it has no score for its first frame. Returns (order, events,
        model, result, logged, audio length)."""
        if audio is None:
            audio = speech(0.4) + pcm(0.8, 0) + speech(0.5)
        order = []
        released = threading.Event()
        loaded = threading.Event()

        class Model:
            frames = 0

            def __call__(self, block):
                Model.frames += 1
                return None if Model.frames == 1 else 0.99

        def slow_load():
            released.wait(5)
            order.append("model-loaded")
            loaded.set()
            return Model(), None

        self.vad_load.side_effect = slow_load

        class Capture:
            text_mode = False

            def __init__(self):
                self.stdin = io.BytesIO()
                self.stderr = io.BytesIO()
                self.stdout = self
                self.position = 0
                self.returncode = None

            def read(self, size):
                if self.position >= release_after and not released.is_set():
                    released.set()
                    # The recorder keeps running while the model finishes.
                    loaded.wait(5)
                    time.sleep(0.05)
                if self.position == len(audio):
                    released.set()
                    helper.request_stop()
                    return b""
                block = audio[self.position : self.position + size]
                self.position += len(block)
                return block

            def close(self):
                pass

            def poll(self):
                return self.returncode

            def wait(self, timeout=None):
                self.returncode = 0

            def kill(self):
                self.returncode = -9

        def spawn(*args, **kwargs):
            order.append("recorder-opened")
            return Capture()

        events = []

        def emit(event):
            events.append(event)
            if event.get("event") == "speech_start":
                order.append("speech_start")

        with (
            patch.object(helper.subprocess, "Popen", side_effect=spawn),
            patch.object(helper, "ffmpeg", return_value="local-ffmpeg"),
            patch.object(helper, "windows_env", return_value={}),
            patch.object(helper, "asr_running", return_value=True),
            patch.object(helper, "warm_transcribe", return_value={"text": "Words"}),
            patch.object(helper, "cold_voice"),
            patch.object(helper, "log_event") as logged,
        ):
            result = helper.listen(mic="Known mic", emit=emit)
        return order, events, Model, result, logged, len(audio)

    def test_live_opens_the_microphone_before_the_speech_model_and_keeps_every_word(
        self,
    ):
        # Owner report 2026-12-09: on a cold start the model took about 9 s to
        # load before the recorder opened, while Live already showed "hearing
        # you", so the first words were lost. The recorder opens first; until
        # the model is ready the level gate hears speech at once (barge-in
        # works) and no audio is held back or replayed.
        never = 10**9
        order, events, model, result, logged, _ = self._listen_with_slow_model(never)
        self.assertEqual(order[0], "recorder-opened")
        self.assertIn("speech_start", order)
        self.assertLess(
            order.index("speech_start"),
            order.index("model-loaded") if "model-loaded" in order else len(order),
            "speech is heard before the model finishes loading",
        )
        self.assertEqual(
            result["turns"], 2, "no words were lost while the model loaded"
        )

    def test_the_model_takes_over_between_turns_so_a_short_word_is_kept(self):
        # Reviewer 2026-12-09: handing over while the level rule was starting
        # a turn reset it (the model's first frame has no score), so a 0.14 s
        # word that either rule alone hears was lost.
        lead = speech(1.0) + pcm(1.5, 0)
        audio = lead + speech(0.14) + pcm(1.5, 0)
        _, events, model, _, _, _ = self._listen_with_slow_model(
            len(lead) + 3 * FRAME_SIZE, audio
        )
        starts = [e for e in events if e["event"] == "speech_start"]
        self.assertEqual(len(starts), 2, "the short word after the handover was heard")
        self.assertGreater(model.frames, 0)

    def test_the_speech_model_takes_over_once_it_has_loaded(self):
        # The model finishes after a third of the audio; every later frame is
        # scored by it and the ready line is logged once.
        total = len(speech(0.4) + pcm(0.8, 0) + speech(0.5))
        order, _, model, result, logged, _ = self._listen_with_slow_model(total // 3)
        self.assertEqual(order[0], "recorder-opened")
        self.assertIn("model-loaded", order)
        self.assertGreater(
            model.frames, 0, "frames after loading went through the model"
        )
        self.assertEqual(result["turns"], 2)
        ready = [
            c
            for c in logged.call_args_list
            if c.args == ("info", "live speech model ready")
        ]
        self.assertEqual(len(ready), 1)

    def test_a_cold_phrase_asks_for_the_worker_back_and_still_speaks(self):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root, True)
        with (
            patch.object(helper, "warm_speak", return_value=None),
            patch.object(helper, "warm_speech_soon") as restart,
            patch.object(helper, "voice") as cold,
            patch.object(helper, "play"),
            patch.object(helper, "scratch_dir", return_value=root),
            redirect_stdout(io.StringIO()),
        ):
            cold.return_value.speak.return_value = wav_result()
            result = helper.say("Hello there.", should_play=True)
        self.assertTrue(result["ok"], "the cold path still speaks the phrase")
        self.assertEqual(result["warm_chunks"], 0)
        restart.assert_called_once()

    def test_cold_synthesis_only_does_not_start_recovery(self):
        with (
            patch.object(helper, "warm_speak", return_value=None),
            patch.object(helper, "warm_speech_soon") as restart,
            patch.object(helper, "voice") as cold,
            patch.object(helper, "scratch_dir", return_value=self.runtime),
        ):
            cold.return_value.speak.return_value = wav_result()
            result = helper.say("Hello there.", should_play=False)
        self.assertTrue(result["ok"])
        self.assertEqual(result["warm_chunks"], 0)
        restart.assert_not_called()

    def test_each_chunk_reports_started_and_finished_playback(self):
        root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, root, True)
        out = io.StringIO()
        with (
            patch.object(helper, "warm_speak", return_value=wav_result()),
            patch.object(helper, "play"),
            patch.object(helper, "scratch_dir", return_value=root),
            redirect_stdout(out),
        ):
            result = helper.say("Hello there.", should_play=True)
        self.assertTrue(result["ok"])
        events = [
            json.loads(line)
            for line in out.getvalue().splitlines()
            if line.startswith("{")
        ]
        self.assertEqual(
            [event for event in events if "chunk" in event],
            [
                # 0.01 s of audio plus the 0.35 s pause after a sentence end.
                {"event": "playing", "chunk": 0, "seconds": 0.36},
                {"event": "played", "chunk": 0},
            ],
        )

    def test_partials_are_off_unless_the_window_asks_for_them(self):
        for partials, fast in ((False, False), (True, False), (False, True)):
            with patch.object(
                helper, "LiveConversation", side_effect=RuntimeError("stop here")
            ) as built:
                with self.assertRaisesRegex(RuntimeError, "stop here"):
                    helper.listen(
                        mic="Known mic",
                        emit=lambda event: None,
                        partials=partials,
                        fast_preview=fast,
                    )
            self.assertIs(built.call_args.kwargs["partials"], partials)
            self.assertIs(built.call_args.kwargs["fast_preview"], fast)

    def test_only_live_starts_the_speech_worker_not_dictation(self):
        class Loader:
            def __init__(self, emit):
                pass

            def ensure(self):
                return True

        for conversation in (False, True):
            self.prewarm.reset_mock()
            with (
                patch.object(helper, "ModelLoader", Loader),
                patch.object(
                    helper, "choose_mic", side_effect=RuntimeError("stop here")
                ),
            ):
                with self.assertRaisesRegex(RuntimeError, "stop here"):
                    helper._dictate(
                        emit=lambda event: None, control=None, conversation=conversation
                    )
            if conversation:
                self.prewarm.assert_called_once_with()
            else:
                self.prewarm.assert_not_called()

    def test_the_command_line_forwards_preview_flags(self):
        for flags, partials, fast in (
            ([], False, False),
            (["--partials"], True, False),
            (["--fast-preview"], False, True),
            (["--partials", "--fast-preview"], True, True),
        ):
            with (
                patch.object(helper, "listen", return_value={"ok": True}) as listening,
                patch.object(sys, "argv", ["voice_helper.py", "listen", *flags]),
                patch.object(helper, "output"),
            ):
                helper.main()
            self.assertIs(listening.call_args.kwargs["partials"], partials)
            self.assertIs(listening.call_args.kwargs["fast_preview"], fast)

    def test_listen_uses_platform_capture_and_flushes_on_manual_stop_without_files(
        self,
    ):
        audio = speech(0.4) + pcm(0.8, 0) + speech(0.5)

        class Capture:
            text_mode = False

            def __init__(self):
                self.stdin = io.BytesIO()
                self.stderr = io.BytesIO()
                self.stdout = self
                self.position = 0
                self.returncode = None
                self.closed = False

            def read(self, size):
                if self.position == len(audio):
                    helper.request_stop()
                    return b""
                block = audio[self.position : self.position + size]
                self.position += len(block)
                return block

            def close(self):
                self.closed = True

            def poll(self):
                return self.returncode

            def wait(self, timeout=None):
                self.returncode = 0

            def kill(self):
                self.returncode = -9

        for platform, kind in (
            ("linux", "pulse"),
            ("linux", "alsa"),
            ("wsl2", "dshow"),
        ):
            with self.subTest(platform=platform, capture=kind):
                events = []
                capture = Capture()
                source = helper.audio_backend.Source("hw:1,0", "Known mic", kind, False)
                with (
                    patch.object(
                        helper.subprocess, "Popen", return_value=capture
                    ) as spawn,
                    patch.object(helper.audio_backend, "PLATFORM", platform),
                    patch.object(
                        helper.audio_backend, "resolve_device", return_value=source
                    ),
                    patch.dict(os.environ, {"TUI_VOICE_CAPTURE": kind}),
                    patch.object(helper, "ffmpeg", return_value="local-ffmpeg"),
                    patch.object(helper, "windows_env", return_value={}),
                    patch.object(helper, "asr_running", return_value=True),
                    patch.object(
                        helper, "warm_transcribe", return_value={"text": "Words"}
                    ) as decode,
                    patch.object(helper, "cold_voice") as cold,
                    patch.object(helper, "log_event"),
                ):
                    result = helper.listen(mic="Known mic", gain=4, emit=events.append)
                self.assertEqual(
                    result,
                    {
                        "ok": True,
                        "device": "Known mic",
                        "raw_audio_retained": False,
                        "turns": 2,
                    },
                )
                self.assertEqual(events[0]["event"], "starting")
                self.assertEqual(
                    [item["turn_id"] for item in events if item["event"] == "turn"],
                    [1, 2],
                )
                command = spawn.call_args.args[0]
                self.assertIn(kind, command)
                self.assertIn("volume=4dB", command)
                self.assertNotIn("-t", command)
                self.assertEqual(command[-3:], ["-f", "s16le", "pipe:1"])
                self.assertTrue(
                    all(call.kwargs["required"] for call in decode.call_args_list)
                )
                self.assertTrue(capture.closed)
                self.assertTrue(capture.stdin.closed)
                self.assertTrue(capture.stderr.closed)
                self.assertIsNone(helper._current)
                cold.assert_not_called()
                # Live speaks every reply: the warm speech worker is started for it
                # (a process per phrase would load the voice model every time).
                self.prewarm.assert_called_once_with()
                self.prewarm.reset_mock()

    def test_invalid_silence_is_rejected_before_opening_microphone(self):
        with patch.object(helper.subprocess, "Popen") as spawn:
            for silence in (float("nan"), float("inf"), 0, 10):
                with (
                    self.subTest(silence=silence),
                    self.assertRaisesRegex(ValueError, "silence"),
                ):
                    helper.listen(mic="Known mic", silence=silence)
        spawn.assert_not_called()

    def test_live_off_before_first_pcm_is_success_but_device_eof_is_failure(self):
        class Capture:
            text_mode = False

            def __init__(self):
                self.stdin = io.BytesIO()
                self.stdout = io.BytesIO()
                self.stderr = io.BytesIO()
                self.returncode = None
                self.stop_sent = b""

            def poll(self):
                return self.returncode

            def wait(self, timeout=None):
                self.stop_sent = self.stdin.getvalue()
                self.returncode = 255 if self.stop_sent else 0

            def kill(self):
                self.returncode = -9

        for manual_stop in (True, False):
            with self.subTest(manual_stop=manual_stop):
                capture = Capture()
                events = []

                def spawn(*args, **kwargs):
                    if manual_stop:
                        helper.request_stop()  # The process is not in _current yet.
                    return capture

                with (
                    patch.object(helper.subprocess, "Popen", side_effect=spawn),
                    patch.object(helper.audio_backend, "capture_args", return_value=[]),
                    patch.object(helper, "audio_env", return_value=None),
                    patch.object(helper, "ffmpeg", return_value="local-ffmpeg"),
                    patch.object(helper, "asr_running", return_value=True),
                    patch.object(helper, "warm_transcribe") as decode,
                    patch.object(helper, "log_event"),
                ):
                    if manual_stop:
                        result = helper.listen(mic="Known mic", emit=events.append)
                        self.assertTrue(result["ok"])
                        self.assertEqual(result["turns"], 0)
                        self.assertEqual(capture.stop_sent, b"q")
                    else:
                        with self.assertRaisesRegex(
                            RuntimeError, "Microphone capture failed"
                        ):
                            helper.listen(mic="Known mic", emit=events.append)
                self.assertFalse(any(item["event"] == "turn" for item in events))
                self.assertTrue(capture.stdin.closed)
                self.assertTrue(capture.stdout.closed)
                self.assertTrue(capture.stderr.closed)
                self.assertIsNone(helper._current)
                decode.assert_not_called()

    def test_blocked_socket_read_can_be_cancelled_without_waiting_for_asr(self):
        cancelled = threading.Event()

        class WaitingSocket:
            def recv(self, size):
                cancelled.set()
                raise TimeoutError("receive poll elapsed")

        with self.assertRaisesRegex(InterruptedError, "cancelled"):
            helper._recv_exact(WaitingSocket(), 4, cancelled, float("inf"))

    def test_trickling_or_late_final_bytes_cannot_extend_total_asr_deadline(self):
        for chunk, elapsed in ((1, 0.4), (4, 1.1)):
            with self.subTest(bytes_per_recv=chunk):
                now = [0.0]

                class SlowSocket:
                    def recv(self, size):
                        now[0] += elapsed
                        return b"x" * min(size, chunk)

                with (
                    patch.object(helper.time, "monotonic", side_effect=lambda: now[0]),
                    self.assertRaisesRegex(TimeoutError, "exceeded its timeout"),
                ):
                    helper._recv_exact(SlowSocket(), 4, threading.Event(), deadline=1.0)

    def test_cli_listen_forwards_device_and_endpoint_settings(self):
        with (
            patch.object(
                sys,
                "argv",
                [
                    "voice_helper.py",
                    "listen",
                    "--mic",
                    "Known mic",
                    "--threshold",
                    "-40",
                    "--gain",
                    "3",
                    "--silence",
                    "1.2",
                ],
            ),
            patch.object(
                helper, "listen", return_value={"ok": True, "turns": 0}
            ) as listen,
            redirect_stdout(io.StringIO()) as output,
        ):
            with self.assertRaises(SystemExit) as status:
                helper.main()
        self.assertEqual(status.exception.code, 0)
        self.assertEqual(json.loads(output.getvalue()), {"ok": True, "turns": 0})
        listen.assert_called_once_with(
            "Known mic",
            -40,
            3,
            1.2,
            partials=False,
            fast_preview=False,
            levels=False,
        )


class StartLockTests(unittest.TestCase):
    """The speaker's start and the microphone's start never wait for each other."""

    def test_a_speaker_start_never_blocks_the_microphone(self):
        # Reviewer round 2 (2026-12-06): one start lock meant a slow speaker start
        # (up to 45 s on CPU) could hold up the microphone's.
        holding, release, finished = (
            threading.Event(),
            threading.Event(),
            threading.Event(),
        )
        # The owner's real startup locks are never taken by a test.
        private = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, private, True)
        locks = patch.object(helper, "tts_socket", return_value=private / "tts.sock")
        locks.start()
        self.addCleanup(locks.stop)

        def hold():
            with helper.warm_lock("tts"):
                holding.set()
                release.wait(10)

        holder = threading.Thread(target=hold)
        holder.start()
        self.assertTrue(holding.wait(5))
        try:

            class Launched:
                returncode = 0
                stdout = ""
                stderr = ""

            existing_file = MagicMock()
            existing_file.is_file.return_value = True

            def start_asr():
                with (
                    patch.object(helper, "worker_request", return_value=None),
                    patch.object(
                        helper, "run_worker_launcher", return_value=Launched()
                    ),
                    patch.object(helper, "ASR_PYTHON", existing_file),
                    patch.object(helper, "ASR_WORKER", existing_file),
                ):
                    helper.start_worker("asr")
                finished.set()

            thread = threading.Thread(target=start_asr)
            thread.start()
            self.assertTrue(
                finished.wait(5), "the microphone's start waited for the speaker's"
            )
        finally:
            release.set()
            holder.join(5)

    def test_a_restarted_worker_keeps_the_idle_limit_the_user_chose(self):
        private = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, private, True)

        class Launched:
            returncode = 0
            stdout = ""
            stderr = ""

        existing_file = MagicMock()
        existing_file.is_file.return_value = True
        with (
            patch.object(helper, "tts_socket", return_value=private / "tts.sock"),
            patch.object(
                helper.worker_state.host_platform,
                "state_dir",
                return_value=private / "state",
            ),
            patch.dict(os.environ),
        ):
            os.environ.pop("TUI_VOICE_WARM_IDLE", None)
            with patch.object(helper, "worker_request", return_value={"ok": True}):
                self.assertTrue(helper.set_idle(60)["ok"])
            with (
                patch.object(helper, "worker_request", return_value=None),
                patch.object(
                    helper, "run_worker_launcher", return_value=Launched()
                ) as launch,
                patch.object(helper, "TTS_PYTHON", existing_file),
                patch.object(helper, "TTS_WORKER", existing_file),
            ):
                helper.start_worker("tts")
        command = launch.call_args.args[0]
        self.assertEqual(command[command.index("--idle-seconds") + 1], "60")


if __name__ == "__main__":
    unittest.main()
