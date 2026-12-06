"""Local voice-activity detection for Live conversation (Silero VAD, ONNX).

Owner decision 2026-12-05: Live decides "is someone speaking" with a local
speech model, not loudness alone. A loudness gate cannot tell speech whose
quiet parts sit close to its loud parts from noise that varies as much, and a
fan switching on looks like a voice for its first 100 ms. Silero VAD scores
voice, not level.

The model is the one faster-whisper already ships with the local speech stack
(`faster_whisper/assets/silero_vad_v6.onnx`); nothing is downloaded and no
audio leaves the machine. `TUI_VOICE_VAD_MODEL` overrides the path. When
numpy, onnxruntime or the model is missing, `load()` returns None with a reason
and Live falls back to its level-only gate.
"""

import importlib.util
import os
from pathlib import Path

RATE = 16000
WINDOW = 512  # samples per model step (32 ms)
CONTEXT = 64  # samples carried over from the previous step


def model_path():
    """The Silero model path, or None. Never imports faster_whisper itself."""
    override = os.environ.get("TUI_VOICE_VAD_MODEL")
    if override:
        return Path(override) if Path(override).is_file() else None
    spec = importlib.util.find_spec("faster_whisper")
    if spec is None or not spec.origin:
        return None
    path = Path(spec.origin).parent / "assets" / "silero_vad_v6.onnx"
    return path if path.is_file() else None


class SileroStream:
    """Streaming speech probability for mono s16le PCM at 16 kHz.

    `__call__(pcm)` buffers any amount of audio, runs the model on every
    complete 512-sample window and returns the newest probability, or None
    until the first window completes.
    """

    def __init__(self, session, np):
        self.session = session
        self.np = np
        self.pending = bytearray()
        self.probability = None
        self.reset()

    def reset(self):
        np = self.np
        self.h = np.zeros((1, 1, 128), dtype="float32")
        self.c = np.zeros((1, 1, 128), dtype="float32")
        self.context = np.zeros(CONTEXT, dtype="float32")
        self.pending.clear()
        self.probability = None

    def __call__(self, pcm):
        np = self.np
        self.pending.extend(pcm)
        size = WINDOW * 2
        while len(self.pending) >= size:
            chunk = np.frombuffer(bytes(self.pending[:size]), dtype="<i2")
            del self.pending[:size]
            audio = chunk.astype("float32") / 32768.0
            batch = np.concatenate([self.context, audio])[None, :]
            output, self.h, self.c = self.session.run(
                None, {"input": batch, "h": self.h, "c": self.c}
            )
            self.context = audio[-CONTEXT:]
            probability = float(np.asarray(output).reshape(-1)[-1])
            if not 0.0 <= probability <= 1.0:  # NaN fails this too
                # Every score is checked, not only the start-up one: the
                # caller falls back to the level gate on this error.
                raise ValueError(
                    f"speech model returned an invalid score {probability!r}"
                )
            self.probability = probability
        return self.probability


def load():
    """(stream, None) when the local model can run, else (None, reason)."""
    try:
        import numpy as np
        import onnxruntime
    except ImportError as error:
        return None, f"speech model runtime unavailable ({error.name})"
    path = model_path()
    if path is None:
        return None, "speech model file not found (faster-whisper assets)"
    try:
        options = onnxruntime.SessionOptions()
        options.inter_op_num_threads = 1
        options.intra_op_num_threads = 1
        options.enable_cpu_mem_arena = False
        options.log_severity_level = 4
        session = onnxruntime.InferenceSession(
            str(path), providers=["CPUExecutionProvider"], sess_options=options
        )
    except Exception as error:  # a corrupt or incompatible model file
        return None, f"speech model failed to load ({type(error).__name__})"
    return verified(SileroStream(session, np))


def verified(stream):
    """The stream, after proving it can score one window of silence.

    A file can open yet expect different inputs or shapes (an override, a
    newer model); that must fall back here, before Live reports it is ready,
    not fail on the first microphone window (Reviewer round 5). The state is
    reset afterwards so capture starts clean.
    """
    try:
        probability = stream(bytes(WINDOW * 2))
        if probability is None or not 0.0 <= probability <= 1.0:
            raise ValueError(f"unexpected score {probability!r}")
    except Exception as error:
        return None, f"speech model cannot score audio ({type(error).__name__})"
    stream.reset()
    return stream, None
