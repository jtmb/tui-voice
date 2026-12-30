"""Continuous, local turn detection with bounded, asynchronous transcription.

This is a separate mode from draft-only dictation. Capture emits interruption
and endpoint events immediately; one ASR consumer finishes each utterance in
order. The caller owns automatic sending and the explicit listening toggle.
"""

from collections import deque
import math
import re
import struct
import threading
import time

from live_dictation import FRAME_BYTES

FRAME_SIZE = FRAME_BYTES // 50  # 20 ms, mono signed-16-bit PCM at 16 kHz.
# The speech-threshold setting is calibrated like a peak gate, but `audible`
# measures RMS: admit the same quiet speech as dictation does (LiveTranscriber).
# Without this offset Live's gate was 18 dB stricter than dictation's: soft
# words never started a turn or were cut as "silence" (owner report 2026-12-05:
# "Hello." | "is alive." with words missing).
RMS_CALIBRATION_DB = 18
# Audio kept from before speech is detected: a quiet first word sits just
# before the first loud syllable (dictation's `voiced_span` keeps 0.6 s too).
PREROLL_SECONDS = 0.6
# Steady room noise louder than the calibrated gate (a fan, a hum) must not
# count as speech, or it never starts the end-of-turn pause (Reviewer,
# 2026-12-05). Between turns, the quietest frame of the last few seconds is the
# noise floor, and a frame starts speech only when it is this far above it.
NOISE_WINDOW_SECONDS = 3.0
NOISE_MARGIN_DB = 10
# An open turn holds while frames stay HOLD_MARGIN_DB above the floor: lower
# than the start margin (hysteresis), so soft word endings in noise do not end
# it, yet higher than background that varies, so that noise does (Reviewer
# rounds 2-3: word gaps at 9 dB below speech stay one turn; noise swinging 7 dB
# ends it). A sound that has stayed within STEADY_DB for STEADY_SECONDS becomes
# the floor at once, so steady noise ends a turn in about 1 s, not 3 s.
# Limit: background swinging more than HOLD_MARGIN_DB (a TV, music, other
# voices) cannot be told from speech by level alone and keeps a turn open.
STEADY_SECONDS = 1.0
STEADY_DB = 6
HOLD_MARGIN_DB = 8
# Speech probabilities when the local speech model (live_vad.py) is present:
# Silero's usual pair, a higher bar to start a turn than to keep one open. The
# level-only rule above is the fallback when the model cannot run.
VAD_START = 0.5
VAD_HOLD = 0.35
# How long a loud frame the model has not confirmed may defer the end of a
# turn: a few 32 ms model windows of scoring delay, never long enough for noise
# to hold a turn open.
VAD_GRACE_SECONDS = 0.1
# Desktop commits at a short acoustic gap after 1.4 s of new audio.
# A very low level (at most -58 dBFS RMS) over two frames is independent
# of the VAD's trailing speech score. With no gap, use the existing limit.
FAST_PREVIEW_MIN_BYTES = round(1.4 * FRAME_BYTES)
FAST_PREVIEW_MAX_QUIET_RMS = 40
# A normal room is rarely that quiet, so a whole sentence could pass before the
# first cut (measured 2026-12-24: 7.7 s). Desktop therefore also reads the
# phrase still being spoken, for the screen only. It starts only while a voice is
# heard and only when the last reading says it will be done inside the pause that
# ends the turn, so the final does not wait for it. A running reading cannot be
# stopped: if the engine stalls, the final waits, as it does behind any reading.
GLIMPSE_BYTES = round(0.6 * FRAME_BYTES)
GLIMPSE_QUIET_BYTES = round(0.1 * FRAME_BYTES)
GLIMPSE_MAX_SECONDS = 0.6
# Kept free between an early reading and the end of the pause.
GLIMPSE_MARGIN_BYTES = round(0.2 * FRAME_BYTES)


def _frame_rms(block):
    count = len(block) // 2
    if not count:
        return 0.0
    samples = struct.unpack(f"<{count}h", block[: count * 2])
    return math.sqrt(sum(x * x for x in samples) / count)


def _join_overlap(previous, text):
    """Remove repeated boundary words only for an explicitly overlapped chunk."""
    left, right = previous.split(), text.split()
    normalize = lambda word: re.sub(r"[^\w']", "", word).casefold()
    for count in range(min(12, len(left), len(right)), 0, -1):
        suffix = [normalize(word) for word in left[-count:]]
        if all(suffix) and suffix == [normalize(word) for word in right[:count]]:
            return " ".join(left + right[count:])
    return " ".join(left + right)


class LiveConversation:
    """Detect turns without ever waiting for inference in ``feed``.

    Input is mono 16 kHz s16le PCM. Events use one integer ``turn_id`` per
    utterance: speech_start, speech_end, then a final turn (possibly empty). A later
    speech_start may precede an earlier turn's ASR result. A queue end marker
    ensures the final text includes every segment, including an in-flight one.

    ``cancel_event`` is also passed to the transport by the caller so stopping
    the listener can interrupt a blocked local socket read.
    """

    def __init__(
        self,
        transcribe,
        emit,
        threshold=-35,
        silence=0.8,
        start_seconds=0.1,
        max_pending_seconds=32,
        cancel_event=None,
        vad=None,
        partials=False,
        fast_preview=False,
    ):
        if not math.isfinite(silence) or not 0.2 <= silence <= 5:
            raise ValueError("Live voice silence must be between 0.2 and 5 seconds")
        if not math.isfinite(threshold) or not -80 <= threshold <= 0:
            raise ValueError("Live voice threshold must be between -80 and 0 dB")
        self.transcribe = transcribe
        self.emit = emit
        self.threshold = 32768 * math.pow(10, (threshold - RMS_CALIBRATION_DB) / 20)
        self.silence_bytes = round(silence * FRAME_BYTES)
        self.start_bytes = max(FRAME_SIZE, round(start_seconds * FRAME_BYTES))
        self.levels = deque(maxlen=round(NOISE_WINDOW_SECONDS * 50))
        self.noise_margin = math.pow(10, NOISE_MARGIN_DB / 20)
        self.hold_margin = math.pow(10, HOLD_MARGIN_DB / 20)
        self.steady_ratio = math.pow(10, STEADY_DB / 20)
        self.steady_frames = round(STEADY_SECONDS * 50)
        self.turn_floor = 0.0
        # Optional voice detector: called with each 20 ms frame, returns the
        # newest speech probability (or None before its first result).
        self.vad = vad
        self.vad_error = None
        self.unconfirmed_bytes = 0
        self.vad_grace_bytes = round(VAD_GRACE_SECONDS * FRAME_BYTES)
        # Off unless asked for: the event stream then stays exactly
        # speech_start, speech_end, turn for every existing caller. On, each
        # finished phrase of an open turn also reports the words so far as a
        # `partial` event, so the screen can show what is being said. Desktop
        # also opts into shorter chunks; every result is reused in the final.
        self.partials = bool(partials or fast_preview)
        self.fast_preview = fast_preview
        self.preview_quiet_level = min(self.threshold * 0.5, FAST_PREVIEW_MAX_QUIET_RMS)
        self.texts = {}  # Words of the finished phrases of each open turn.
        self.last_partial = {}
        self.glimpsed_bytes = 0  # Length of the open phrase when last read.
        self.decode_seconds = 0.0  # The last reading, and how much it read.
        self.decoded_bytes = 1
        self.max_pending_bytes = round(max_pending_seconds * FRAME_BYTES)
        self.condition = threading.Condition()
        self.cancel_event = cancel_event or threading.Event()
        self.jobs = deque()
        self.pending_bytes = 0  # Includes the in-flight request, not just the queue.
        self.partial_frame = bytearray()
        self.preroll = bytearray()
        self.audio = bytearray()
        self.candidate_bytes = 0
        self.quiet_bytes = 0
        self.segment_has_voice = False
        self.segment_overlap = False
        self.segment_prefix_bytes = 0
        self.turn_id = 0
        self.active = False
        self.done = False
        self.error = None
        self.turns = 0
        self.thread = threading.Thread(
            target=self._run, daemon=True, name="tui-voice-listen-asr"
        )

    def start(self):
        self.thread.start()

    def feed(self, pcm):
        if len(pcm) % 2:
            raise ValueError("Microphone returned a truncated PCM sample")
        with self.condition:
            if self.error:
                raise self.error
            if self.done or self.cancel_event.is_set():
                return
            self.partial_frame.extend(pcm)
            while len(self.partial_frame) >= FRAME_SIZE:
                block = bytes(self.partial_frame[:FRAME_SIZE])
                del self.partial_frame[:FRAME_SIZE]
                self._feed_frame(block)

    def _feed_frame(self, block):
        sound = self._speech(block)
        if not self.active:
            self.preroll.extend(block)
            del self.preroll[: -round(PREROLL_SECONDS * FRAME_BYTES)]
            self.candidate_bytes = self.candidate_bytes + len(block) if sound else 0
            if self.candidate_bytes < self.start_bytes:
                return
            self.turn_id += 1
            self.active = True
            self.audio = self.preroll
            self.segment_prefix_bytes = max(0, len(self.audio) - self.candidate_bytes)
            self.preroll = bytearray()
            self.quiet_bytes = 0
            self.unconfirmed_bytes = 0
            self.segment_has_voice = True
            self.emit({"event": "speech_start", "turn_id": self.turn_id})
            self.condition.notify_all()
            return

        self.audio.extend(block)
        if sound:
            self.quiet_bytes = 0
            self.segment_has_voice = True
        else:
            self.quiet_bytes += len(block)
        if self.quiet_bytes >= self.silence_bytes and not self._awaiting_model():
            self._end_turn("silence")
        elif len(self.audio) >= 8 * FRAME_BYTES:
            # Keep a short overlap when there was no natural boundary. The
            # next request can recover a word straddling the eight-second cut.
            self._seal_segment(overlap=True)
        elif self.segment_has_voice:
            if self.fast_preview:
                if self._fast_cut_ready():
                    # An acoustic gap needs no shared audio or text deduplication:
                    # matching words on opposite sides can be genuine repeats.
                    self._seal_segment()
            elif self.quiet_bytes >= round(0.3 * FRAME_BYTES):
                # A phrase can be decoded before the longer end-of-turn silence.
                self._seal_segment(overlap=False)

    def _fast_cut_ready(self):
        # The audio backlog includes the running request. Don't enqueue an early
        # cut behind it; keep accumulating audio up to the normal hard limit.
        if self.pending_bytes:
            return False
        fresh_bytes = len(self.audio) - self.segment_prefix_bytes
        return (
            fresh_bytes >= FAST_PREVIEW_MIN_BYTES
            and max(self.levels[-2], self.levels[-1]) <= self.preview_quiet_level
        )

    def _speech(self, block):
        """Above the calibrated gate and clearly above the recent noise floor."""
        level = _frame_rms(block)
        self.levels.append(level)
        by_level = self._level_speech(level)
        if self.vad is None:
            return by_level
        # Owner decision 2026-12-05: with the local speech model, only a voice
        # the model hears (above the calibrated gate) starts a turn or keeps
        # one open, so a fan switching on never interrupts a reply and
        # changing noise never holds a turn (Reviewer round 5). The model
        # scores 32 ms windows, so a word's first frame can read "no voice":
        # a loud frame it has not confirmed may only delay the end of a turn,
        # for at most VAD_GRACE_SECONDS (see `_awaiting_model`).
        try:
            probability = self.vad(block)
        except Exception as error:
            # A model that fails mid-capture must not stop Live: fall back.
            self.vad = None
            self.vad_error = f"{type(error).__name__}: {error}"
            # No model is left to confirm a pending frame: drop its grace, or
            # the turn could wait for that confirmation for ever (Reviewer 6).
            self.unconfirmed_bytes = 0
            return by_level
        voice = (
            level >= self.threshold
            and probability is not None
            and probability >= (VAD_HOLD if self.active else VAD_START)
        )
        self.unconfirmed_bytes = (
            0 if voice or not by_level else self.unconfirmed_bytes + len(block)
        )
        return voice

    def _awaiting_model(self):
        """A loud frame the model may still confirm defers the end of a turn."""
        return 0 < self.unconfirmed_bytes <= self.vad_grace_bytes

    def _level_speech(self, level):
        """The level-only rule: calibrated gate plus the recent noise floor."""
        if not self.active:
            # Between turns: the quietest recent frame. It needs a few frames
            # of history; until then the gate alone decides (a stream may
            # begin mid-word).
            enough = len(self.levels) * FRAME_SIZE >= self.start_bytes
            self.turn_floor = min(self.levels) if enough else 0.0
        else:
            # Inside a turn too, the floor is the quietest frame of the last
            # 3 s, so background that varies still becomes the floor. The
            # speaker's voice cannot become it: speech dips to the background
            # between words, far more than the hold margin.
            self.turn_floor = min(self.levels)
        if len(self.levels) >= self.steady_frames:
            # A steady sound (noise that began recently) is the floor at once,
            # in or out of a turn.
            recent = list(self.levels)[-self.steady_frames :]
            low = min(recent)
            if max(recent) <= low * self.steady_ratio:
                self.turn_floor = max(self.turn_floor, low)
        margin = self.hold_margin if self.active else self.noise_margin
        return level >= max(self.threshold, self.turn_floor * margin)

    def _seal_segment(self, overlap=False):
        if self.segment_has_voice:
            pcm = bytes(self.audio)
            if self.pending_bytes + len(pcm) > self.max_pending_bytes:
                raise RuntimeError(
                    "Local transcription fell behind live speech; stop Live Voice "
                    "and check the local ASR worker before retrying"
                )
            self.jobs.append(("audio", self.turn_id, pcm, self.segment_overlap))
            self.pending_bytes += len(pcm)
        self.audio = self.audio[-round(0.3 * FRAME_BYTES) :] if overlap else bytearray()
        self.segment_prefix_bytes = len(self.audio)
        self.segment_overlap = overlap
        self.segment_has_voice = False
        self.glimpsed_bytes = 0
        self.condition.notify_all()

    def _glimpse_seconds(self):
        """The time to read the open phrase, judged by the last reading."""
        return self.decode_seconds * max(1, len(self.audio) / self.decoded_bytes)

    def _glimpse_ready(self):
        """The open phrase has enough new voice, and nothing else is waiting."""
        pause = (
            self.silence_bytes - self.quiet_bytes - GLIMPSE_MARGIN_BYTES
        ) / FRAME_BYTES
        return (
            self.fast_preview
            and self.active
            and self.segment_has_voice
            and not self.jobs
            and self.quiet_bytes <= GLIMPSE_QUIET_BYTES
            and self._glimpse_seconds() <= min(GLIMPSE_MAX_SECONDS, pause)
            and len(self.audio) - max(self.glimpsed_bytes, self.segment_prefix_bytes)
            >= GLIMPSE_BYTES
        )

    def _decode(self, pcm):
        started = time.monotonic()
        text = str(self.transcribe(pcm) or "").strip()
        self.decode_seconds = time.monotonic() - started
        self.decoded_bytes = max(1, len(pcm))
        return text

    def _end_turn(self, reason):
        self._seal_segment()
        # This marker follows every audio job, even one already in flight.
        self.jobs.append(("end", self.turn_id, b"", False))
        self.emit({"event": "speech_end", "turn_id": self.turn_id, "reason": reason})
        self.audio.clear()
        self.preroll.clear()
        self.candidate_bytes = 0
        self.quiet_bytes = 0
        self.active = False
        self.condition.notify_all()

    def finish(self, timeout=150):
        with self.condition:
            if not self.done and not self.cancel_event.is_set():
                if self.partial_frame:
                    self._feed_frame(bytes(self.partial_frame))
                    self.partial_frame.clear()
                if self.active:
                    self._end_turn("stop")
                self.done = True
                self.condition.notify_all()
        self.thread.join(timeout=timeout)
        if self.thread.is_alive():
            self.cancel()
            raise TimeoutError("Local live conversation transcription did not finish")
        if self.error:
            raise self.error
        # Final text is emitted once per turn, never duplicated in the helper's
        # final status line and never accumulated across an unlimited session.
        return ""

    def cancel(self):
        with self.condition:
            self.cancel_event.set()
            self.partial_frame.clear()
            self.audio.clear()
            self.preroll.clear()
            self.jobs.clear()
            self.condition.notify_all()
        if self.thread.is_alive() and threading.current_thread() is not self.thread:
            self.thread.join(timeout=0.5)

    def _run(self):
        texts = self.texts
        try:
            while True:
                with self.condition:
                    while not (
                        self.cancel_event.is_set()
                        or self.jobs
                        or self.done
                        or self._glimpse_ready()
                    ):
                        self.condition.wait(
                            0.05 if self.fast_preview and self.active else None
                        )
                    if self.cancel_event.is_set():
                        return
                    glimpse = None
                    if not self.jobs and not self.done:
                        self.glimpsed_bytes = len(self.audio)
                        glimpse = (
                            self.turn_id,
                            bytes(self.audio),
                            self.segment_overlap,
                        )
                if glimpse:
                    turn_id, pcm, overlap = glimpse
                    value = self._decode(pcm)
                    with self.condition:
                        if self.cancel_event.is_set():
                            return
                        # For the screen only. The phrase is read again, once and
                        # whole, for the final text.
                        if value:
                            old = texts.get(turn_id, "")
                            self._partial(
                                turn_id,
                                _join_overlap(old, value)
                                if overlap
                                else " ".join(filter(None, (old, value))),
                            )
                    continue
                with self.condition:
                    if self.cancel_event.is_set():
                        return
                    if not self.jobs:
                        return
                    kind, turn_id, pcm, overlap = self.jobs.popleft()
                value = self._decode(pcm) if kind == "audio" else ""
                with self.condition:
                    if self.cancel_event.is_set():
                        return
                    if kind == "audio":
                        self.pending_bytes -= len(pcm)
                        if value:
                            old = texts.get(turn_id, "")
                            texts[turn_id] = (
                                _join_overlap(old, value)
                                if overlap
                                else " ".join(filter(None, (old, value)))
                            )
                            self._partial(turn_id, texts[turn_id])
                    else:
                        text = texts.pop(turn_id, "")
                        self.last_partial.pop(turn_id, None)
                        self.turns += 1
                        self.emit({"event": "turn", "turn_id": turn_id, "text": text})
        except Exception as error:
            with self.condition:
                if not self.cancel_event.is_set():
                    self.error = error
                self.condition.notify_all()

    def _partial(self, turn_id, text):
        """Report the words so far in an open turn."""
        if not self.partials:
            return
        if text and self.last_partial.get(turn_id) != text:
            self.last_partial[turn_id] = text
            self.emit({"event": "partial", "turn_id": turn_id, "text": text})
