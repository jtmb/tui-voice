"""OpenVoice v2 tone-color conversion on ONNX Runtime, with local references.

The Kokoro voice supplies the words and prosody; this converter applies the
timbre of a short reference recording. It is pure ONNX (no torch, no cloud)
and only runs when the two pinned model files are installed.
"""

import os
from pathlib import Path
import threading
import wave

try:
    import numpy as np
except ImportError:  # the helper can still list clones before the stack exists
    np = None

import clone_store

RATE = 22050
ENCODER = "tone_ref_encoder.onnx"
CONVERTER = "tone_converter.onnx"


def tools_dir():
    override = os.environ.get("TUI_VOICE_OPENVOICE")
    if override:
        return Path(override).expanduser()
    base = os.environ.get("LOCALAPPDATA")
    if not base:
        base = str(Path.home() / "AppData" / "Local")
    return Path(base) / "tui-voice" / "tools" / "openvoice-onnx"


def available():
    directory = tools_dir()
    return (directory / ENCODER).is_file() and (directory / CONVERTER).is_file()


def load_clones():
    """{short_id: {"name": str, "file": str, "base": str}}; empty on any error."""
    return clone_store.load()


def clone_audio_path(entry):
    return clone_store.reference_path(entry)


def read_wav_mono(path):
    with wave.open(str(path), "rb") as handle:
        channels = handle.getnchannels()
        width = handle.getsampwidth()
        rate = handle.getframerate()
        frames = handle.readframes(handle.getnframes())
    if width != 2:
        raise ValueError("Reference samples must be 16-bit PCM")
    audio = np.frombuffer(frames, dtype="<i2").astype(np.float32) / 32768.0
    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)
    return audio, rate


def resample(audio, rate, target=RATE):
    if rate == target:
        return np.asarray(audio, dtype=np.float32)
    audio = np.asarray(audio, dtype=np.float32).reshape(-1)
    if audio.size < 2:
        return audio
    duration = audio.size / float(rate)
    count = max(2, int(round(duration * target)))
    source = np.linspace(0.0, duration, audio.size, endpoint=False)
    destination = np.linspace(0.0, duration, count, endpoint=False)
    return np.interp(destination, source, audio).astype(np.float32)


def spectrogram(audio, n_fft=1024, hop=256, pad=384):
    audio = np.asarray(audio, dtype=np.float32).reshape(-1)
    if audio.size < 2:
        raise ValueError("Reference or source audio is too short")
    padded = np.pad(audio, (pad, pad), mode="reflect")
    frames = np.lib.stride_tricks.sliding_window_view(padded, n_fft)[::hop]
    window = 0.5 - 0.5 * np.cos(2.0 * np.pi * np.arange(n_fft) / n_fft)
    spectrum = np.fft.rfft(frames * window, axis=1)
    magnitude = np.sqrt(spectrum.real**2 + spectrum.imag**2 + 1e-6)
    return magnitude.T.astype(np.float32)  # (513, T)


class OpenVoiceConverter:
    def __init__(self, directory=None):
        if np is None:
            raise RuntimeError(
                "Cloned voices need numpy and onnxruntime; run setup_stack.py --install"
            )
        import onnxruntime as ort

        directory = Path(directory) if directory else tools_dir()
        encoder = directory / ENCODER
        converter = directory / CONVERTER
        if not encoder.is_file() or not converter.is_file():
            raise FileNotFoundError(f"OpenVoice ONNX models are missing in {directory}")
        self.encoder = ort.InferenceSession(
            str(encoder), providers=["CPUExecutionProvider"]
        )
        self.converter = ort.InferenceSession(
            str(converter), providers=["CPUExecutionProvider"]
        )
        self._references = {}
        self._lock = threading.Lock()

    def embedding(self, spec):
        value = self.encoder.run(None, {"spec": spec.T[None, :, :]})[0]
        return value.reshape(1, 256, 1)

    def reference_embedding(self, path):
        path = Path(path)
        try:
            stamp = path.stat().st_mtime_ns
        except OSError as error:
            raise ValueError(f"Reference sample is missing: {path}") from error
        key = str(path)
        with self._lock:
            cached = self._references.get(key)
            if cached and cached[0] == stamp:
                return cached[1]
        audio, rate = read_wav_mono(path)
        value = self.embedding(spectrogram(resample(audio, rate)))
        with self._lock:
            self._references[key] = (stamp, value)
        return value

    def convert(self, audio, rate, reference_path):
        """Return (float32 audio at 22050 Hz, 22050)."""
        source = resample(audio, rate)
        spec = spectrogram(source)
        target = self.reference_embedding(reference_path)
        source_embedding = self.embedding(spec)
        output = self.converter.run(
            None,
            {
                "spec": spec[None, :, :],
                "spec_lengths": np.array([spec.shape[1]], dtype=np.int64),
                "src_g": source_embedding,
                "tgt_g": target,
            },
        )[0]
        converted = np.asarray(output, dtype=np.float32).reshape(-1)
        if converted.size == 0 or not np.isfinite(converted).all():
            raise ValueError("OpenVoice returned empty or non-finite audio")
        return np.clip(converted, -0.98, 0.98), RATE
