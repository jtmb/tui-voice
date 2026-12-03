"""Bounded, single-flight local ASR with replaceable live hypotheses."""

from collections import deque
import math
import struct
import threading
import time

RATE = 16000
FRAME_BYTES = RATE * 2
# 20 ms sub-frames: a single click or sample spike must not count as speech.
SUBBLOCK = RATE // 50


def _rms(samples):
    return math.sqrt(sum(x * x for x in samples) / max(1, len(samples)))


def audible(pcm, threshold):
    """Sustained energy in at least one 20 ms sub-frame.

    Peak-sample gating kept `voiced` true on a microphone noise floor, so the
    phrase buffer filled with minutes of near-silence and Whisper decoded it
    (and looped on one token). Speech is sustained energy, not one spike.
    """
    count = len(pcm) // 2
    if not count:
        return False
    samples = struct.unpack(f"<{count}h", pcm[: count * 2])
    for start in range(0, count, SUBBLOCK):
        window = samples[start : start + SUBBLOCK]
        if window and _rms(window) >= threshold:
            return True
    return False


def voiced_span(pcm, threshold, lead_margin=0.6, tail_margin=0.3):
    """The speech with its onset and a short tail, else empty.

    Whisper hallucinates on long silence tails; never send silence to it. The
    leading side is deliberately generous: a quiet first word ("testing") sits
    just before the first loud syllable, and trimming to the gate cut it off.
    """
    count = len(pcm) // 2
    if not count:
        return b""
    samples = struct.unpack(f"<{count}h", pcm[: count * 2])
    levels = []
    for start in range(0, count, SUBBLOCK):
        window = samples[start : start + SUBBLOCK]
        levels.append((start, start + len(window), _rms(window) if window else 0.0))
    peak = max((level for _s, _e, level in levels), default=0.0)
    # Never trim room tone that is the only thing above digital silence, and
    # never demand more than a twentieth of the loudest syllable.
    gate = max(threshold / 8, peak * 0.05, 8)
    first = last = None
    for start, end, level in levels:
        if level >= gate:
            if first is None:
                first = start
            last = end
    if first is None:
        return b""
    lead = int(lead_margin * RATE)
    tail = int(tail_margin * RATE)
    return pcm[max(0, first - lead) * 2 : min(count, last + tail) * 2]


def collapse_repeats(text):
    """Collapse decoder loops such as "four four four ..." to one phrase.

    A local Whisper loop is a decoding failure, not something the speaker said,
    so repeated tokens or short phrases are removed before they reach the draft.
    Comparison ignores punctuation and case; the first occurrence is kept.
    """
    words = str(text or "").split()

    def key(part):
        return [word.strip('.,!?;:"').lower() for word in part]

    result = []
    index = 0
    while index < len(words):
        collapsed = False
        for size in range(1, 5):
            if index + size * 3 > len(words):
                break
            phrase = words[index : index + size]
            wanted = key(phrase)
            count = 1
            while True:
                start = index + size * count
                window = words[start : start + size]
                if len(window) < size or key(window) != wanted:
                    break
                count += 1
            if count >= 3:
                result.extend(phrase)
                index += size * count
                collapsed = True
                break
        if not collapsed:
            result.append(words[index])
            index += 1
    return " ".join(result)


class LiveTranscriber:
    """Capture never waits for ASR; one consumer decodes only the newest preview.

    Sealed phrases are decoded once in order. The open phrase is revised roughly
    once per second, never queued as a backlog of obsolete partial requests.
    """

    def __init__(self, transcribe, emit, threshold=-35, interval=1.0):
        self.transcribe = transcribe
        self.emit = emit
        self.interval = interval
        # The setting is calibrated like a peak-speech gate; an RMS gate needs
        # about 18 dB less headroom to admit the same quiet speech.
        self.threshold = 32768 * math.pow(10, (threshold - 18) / 20)
        self.condition = threading.Condition()
        self.phrases = deque()
        self.audio = bytearray()
        self.quiet = 0.0
        self.voiced = False
        self.done = False
        self.cancelled = False
        self.error = None
        self.text = ""
        self.committed = []
        self.revision = 0
        self.thread = threading.Thread(target=self._run, daemon=True)

    def start(self):
        self.thread.start()

    def feed(self, pcm):
        with self.condition:
            self.audio.extend(pcm)
            self.revision += 1
            duration = len(pcm) / FRAME_BYTES
            sound = audible(pcm, self.threshold)
            if sound:
                self.voiced = True
                self.quiet = 0
            else:
                self.quiet += duration
            if not self.voiced and len(self.audio) > int(0.6 * FRAME_BYTES):
                del self.audio[: -int(0.6 * FRAME_BYTES)]
            # Prefer natural phrase boundaries; cap every request at eight
            # seconds without stopping the capture itself.
            if (self.voiced and self.quiet >= 0.35) or len(
                self.audio
            ) >= 8 * FRAME_BYTES:
                if self.voiced:
                    if sum(map(len, self.phrases)) >= 120 * FRAME_BYTES:
                        raise RuntimeError(
                            "Local transcription fell behind; stop and retry dictation"
                        )
                    self.phrases.append(bytes(self.audio))
                self.audio.clear()
                self.voiced = False
                self.revision += 1
            self.condition.notify_all()
            return sound

    def finish(self):
        with self.condition:
            if self.audio and self.voiced:
                self.phrases.append(bytes(self.audio))
            self.audio.clear()
            self.done = True
            self.condition.notify_all()
        self.thread.join(timeout=150)
        if self.thread.is_alive():
            self.cancel()
            raise TimeoutError("Local live transcription did not finish")
        if self.error:
            raise self.error
        return self.text

    def cancel(self):
        with self.condition:
            self.cancelled = True
            self.audio.clear()
            self.phrases.clear()
            self.condition.notify_all()

    def _run(self):
        last_preview = 0.0
        last_revision = -1
        try:
            while True:
                with self.condition:
                    while True:
                        if self.cancelled:
                            return
                        sealed = bool(self.phrases)
                        if sealed:
                            pcm = self.phrases.popleft()
                            break
                        if self.done:
                            return
                        now = time.monotonic()
                        if (
                            self.voiced
                            and len(self.audio) >= FRAME_BYTES
                            and self.revision != last_revision
                            and now - last_preview >= self.interval
                        ):
                            pcm = bytes(self.audio)
                            last_revision = self.revision
                            last_preview = now
                            break
                        self.condition.wait(timeout=self.interval)
                # Decode speech only: a trimmed span has no silence tail for
                # the model to hallucinate over.
                pcm = voiced_span(pcm, self.threshold)
                value = (
                    collapse_repeats(str(self.transcribe(pcm) or "").strip())
                    if pcm
                    else ""
                )
                with self.condition:
                    if self.cancelled:
                        return
                    if sealed:
                        if value:
                            self.committed.append(value)
                        self.text = " ".join(self.committed)
                    else:
                        self.text = " ".join([*self.committed, value]).strip()
                    self.emit({"event": "partial", "text": self.text})
        except Exception as error:
            self.error = error
