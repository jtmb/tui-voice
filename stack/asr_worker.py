#!/usr/bin/env python3
"""Warm local Whisper worker for tui-voice (installed by setup_stack.py).

Native Windows prefers a pinned whisper.cpp Vulkan server (AMD/Intel/NVIDIA)
and falls back to the pinned faster-whisper CPU model. Requests reach this
worker over a uid-owned AF_UNIX socket (POSIX) or a token loopback descriptor
(Windows). The Vulkan server is a warm loopback HTTP process with a random
request path; audio bytes stay in memory in the multipart body. No cloud.

  asr-worker.py --start          # detached, idle-exits
  asr-worker.py --status
  asr-worker.py --stop
  asr-worker.py --run            # foreground
"""

import argparse
import io
import json
import os
import secrets
from pathlib import Path
import socket
import stat
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request

try:
    import worker_transport
    import host_platform
except ImportError:  # installed adapters keep the module beside them
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    import worker_transport
    import host_platform

MAX_FRAME = 16 * 1024 * 1024
MAX_RESPONSE = 16 * 1024 * 1024
START_TIMEOUT = 45.0
MAX_THREADS = 8
MAX_IDLE_SECONDS = 7 * 24 * 3600


def _default_threads():
    """Match physical cores (logical CPUs / 2), capped at MAX_THREADS.

    Keeps a standalone worker from oversubscribing low-core machines when it
    is started without an explicit --threads argument.
    """
    try:
        available = len(os.sched_getaffinity(0))
    except AttributeError:
        available = os.cpu_count() or 4
    return max(1, min(MAX_THREADS, available // 2 or 1))


DEFAULT_THREADS = _default_threads()
VOICE_DIR = Path(
    os.environ.get("TUI_VOICE_VOICE_DIR") or Path(__file__).resolve().parent
)
MODEL_DIR = Path(
    os.environ.get("TUI_VOICE_ASR_MODEL") or (VOICE_DIR / "models/whisper-base.en")
)
ENGINE = "Whisper base.en / faster-whisper / CPU int8 (local)"

# Native Windows can use the prebuilt whisper.cpp Vulkan server (AMD/Intel or
# older NVIDIA). It is a warm loopback HTTP process with a random request path;
# audio bytes travel in the multipart body and are never written to disk.
VULKAN_DIR = Path(
    os.environ.get("TUI_VOICE_WHISPER_CPP")
    or (Path(os.environ.get("LOCALAPPDATA") or Path.home())
        / "tui-voice" / "tools" / "whisper-vulkan")
)
VULKAN_EXE = VULKAN_DIR / "whisper-server.exe"
VULKAN_MODEL = Path(
    os.environ.get("TUI_VOICE_GGML_MODEL")
    or (VULKAN_DIR / "models" / "ggml-base.en.bin")
)
VULKAN_ENGINE = "Whisper base.en / whisper.cpp Vulkan (local GPU)"


def vulkan_available():
    return (
        host_platform.is_windows()
        and VULKAN_EXE.is_file()
        and VULKAN_MODEL.is_file()
    )


def server_text(payload):
    """Whisper.cpp's server returns a leading space and newline."""
    text = str((payload or {}).get("text") or "")
    # whisper.cpp writes this marker for silence; it is never dictated text.
    text = text.replace("[BLANK_AUDIO]", " ")
    return collapse_repeats(" ".join(text.split()))


def _free_loopback_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class FasterWhisperEngine:
    device = "cpu"
    engine = ENGINE

    def __init__(self, threads):
        self.model = load_model(threads)

    def transcribe(self, raw):
        return transcribe(self.model, raw)

    def close(self):
        pass


class VulkanEngine:
    device = "vulkan"
    engine = VULKAN_ENGINE

    def __init__(self, threads):
        self.port = _free_loopback_port()
        self.token = secrets.token_hex(8)
        self.log_path = VULKAN_DIR / "server.log"
        try:
            if self.log_path.stat().st_size > 2_000_000:
                self.log_path.unlink()
        except OSError:
            pass
        self.log = self.log_path.open("ab", buffering=0)
        command = [
            str(VULKAN_EXE),
            "--model", str(VULKAN_MODEL),
            "--host", "127.0.0.1",
            "--port", str(self.port),
            "--threads", str(max(1, int(threads))),
            "--language", "en",
            "--request-path", f"/{self.token}",
        ]
        try:
            self.process = subprocess.Popen(
                command,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=self.log,
                cwd=str(VULKAN_DIR),
                **host_platform.hidden_subprocess_kwargs(),
            )
            deadline = time.monotonic() + 30
            while time.monotonic() < deadline:
                if self.process.poll() is not None:
                    raise RuntimeError(
                        f"whisper.cpp Vulkan exited {self.process.returncode}; "
                        f"see {self.log_path}"
                    )
                try:
                    with socket.create_connection(("127.0.0.1", self.port), timeout=0.2):
                        return
                except OSError:
                    time.sleep(0.1)
            raise RuntimeError("whisper.cpp Vulkan did not become ready")
        except Exception:
            self.close()
            raise

    def transcribe(self, raw):
        if not raw.startswith(b"RIFF") or raw[8:12] != b"WAVE":
            raise ValueError("Expected a PCM WAV recording")
        boundary = "----tui-voice-" + secrets.token_hex(8)

        def field(name, value):
            return (
                f"--{boundary}\r\nContent-Disposition: form-data; "
                f'name="{name}"\r\n\r\n{value}\r\n'
            ).encode()

        body = b"".join([
            (
                f"--{boundary}\r\nContent-Disposition: form-data; "
                f'name="file"; filename="clip.wav"\r\n'
                "Content-Type: audio/wav\r\n\r\n"
            ).encode(),
            raw,
            b"\r\n",
            field("response_format", "json"),
            field("language", "en"),
            field("temperature", "0.0"),
            f"--{boundary}--\r\n".encode(),
        ])
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.port}/{self.token}/inference",
            data=body,
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
            method="POST",
        )
        with urllib.request.urlopen(request, timeout=120) as response:
            payload = json.load(response)
        return {
            "text": server_text(payload)[:6000],
            "confidence": 0.0,
            "confidence_kind": "whisper.cpp server does not report confidence",
            "engine": VULKAN_ENGINE,
            "raw_audio_retained": False,
        }

    def close(self):
        process = getattr(self, "process", None)
        if process is not None and process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=3)
        log = getattr(self, "log", None)
        if log is not None:
            try:
                log.close()
            except OSError:
                pass


def default_socket_path():
    if host_platform.is_windows():
        return host_platform.runtime_dir() / "tui-voice" / "asr.sock"
    runtime = os.environ.get("XDG_RUNTIME_DIR") or str(Path.home() / ".cache")
    return Path(runtime) / "tui-voice/asr.sock"


def _recv_exact(connection, size):
    parts = []
    while size:
        part = connection.recv(min(size, 65536))
        if not part:
            raise ConnectionError("peer closed mid-frame")
        parts.append(part)
        size -= len(part)
    return b"".join(parts)


def recv_frame(connection):
    size = int.from_bytes(_recv_exact(connection, 4), "big")
    if not 0 < size <= MAX_FRAME:
        raise ValueError("request outside finite budget")
    return json.loads(_recv_exact(connection, size))


def send_frame(connection, message):
    data = json.dumps(message, separators=(",", ":")).encode()
    if len(data) > MAX_RESPONSE:
        raise ValueError("response outside finite budget")
    connection.sendall(len(data).to_bytes(4, "big") + data)


def admin(operation, path, timeout=3):
    with worker_transport.connect(path, timeout=timeout) as connection:
        send_frame(connection, {"operation": operation})
        return recv_frame(connection)


def ping(path, timeout=0.5):
    try:
        return admin("status", path, timeout).get("ok") is True
    except (OSError, ValueError, ConnectionError):
        return False


def rss_mb():
    try:
        for line in Path("/proc/self/status").read_text().splitlines():
            if line.startswith("VmRSS:"):
                return round(int(line.split()[1]) / 1024, 1)
    except (OSError, ValueError):
        pass
    return None


def peer_uid(connection):
    if worker_transport.is_windows():
        return None  # the loopback transport already verified the token
    try:
        _pid, uid, _gid = struct.unpack(
            "3i",
            connection.getsockopt(
                socket.SOL_SOCKET, getattr(socket, "SO_PEERCRED", 17), 12
            ),
        )
        return uid
    except (OSError, AttributeError):
        return None


def collapse_repeats(text):
    """Collapse decoder loops such as "four four four ..." to one phrase.

    Whisper repeats tokens when it runs out of confident audio; that is a
    decoding failure, not speech. Comparison ignores punctuation and case; the
    first occurrence is kept. Bounded: at most 6k characters reach here.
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


def summarize(segments):
    words, texts = [], []
    for segment in segments:
        texts.append(segment.text)
        for word in segment.words or ():
            if word.probability is not None:
                words.append(float(word.probability))
    return {
        "text": collapse_repeats(" ".join("".join(texts).split()))[:6000],
        "confidence": round(sum(words) / len(words), 4) if words else 0.0,
        "confidence_kind": "Whisper mean word probability; heuristic, not calibrated accuracy",
        "engine": ENGINE,
        "raw_audio_retained": False,
    }


def load_model(threads):
    model_dir = MODEL_DIR
    missing = [
        name
        for name in ("model.bin", "config.json", "tokenizer.json", "vocabulary.txt")
        if not (model_dir / name).is_file()
    ]
    if missing:
        raise SystemExit(
            f"Missing Whisper model files in {model_dir}: {', '.join(missing)}. "
            "Run: python3 setup_stack.py --install"
        )
    from faster_whisper import WhisperModel

    return WhisperModel(
        str(model_dir),
        device="cpu",
        compute_type="int8",
        cpu_threads=max(1, min(threads, MAX_THREADS)),
    )


def transcribe(model, raw):
    if not raw.startswith(b"RIFF") or raw[8:12] != b"WAVE":
        raise ValueError("Expected a PCM WAV recording")
    segments, _info = model.transcribe(
        io.BytesIO(raw),
        language="en",
        beam_size=5,
        # Temperature fallback and the compression-ratio check are what let
        # Whisper escape a repetition loop. A fixed temperature=0 could not,
        # which produced "four four four ..." on a noise floor.
        temperature=[0.0, 0.2, 0.4, 0.6, 0.8, 1.0],
        compression_ratio_threshold=2.4,
        log_prob_threshold=-1.0,
        no_speech_threshold=0.6,
        condition_on_previous_text=False,
        repetition_penalty=1.15,
        no_repeat_ngram_size=3,
        hallucination_silence_threshold=2.0,
        word_timestamps=True,
        vad_filter=True,
        vad_parameters={"min_silence_duration_ms": 500},
    )
    return summarize(segments)


def reply(connection, message):
    """Answer one client, never dying because that client has already gone.

    A client that gave up (a short timeout, a stopped Live) closes its end; the
    worker answers a moment later and the write fails. That must cost one answer,
    not the worker: the next client may be a transcript someone is waiting for.
    """
    try:
        send_frame(connection, message)
    except (OSError, ConnectionError):
        pass

def serve(path, engine, idle_seconds, threads):
    path = Path(path)
    if not worker_transport.is_windows():
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        if path.parent.stat().st_uid != os.getuid():
            raise SystemExit(
                f"Socket directory {path.parent} is not owned by this user"
            )
        os.chmod(path.parent, 0o700)
    if path.exists():
        if ping(path):
            raise SystemExit(f"Warm ASR already running at {path}")
        if worker_transport.is_windows():
            path.unlink()
        else:
            existing = path.lstat()
            if not stat.S_ISSOCK(existing.st_mode) or existing.st_uid != os.getuid():
                raise SystemExit(f"Refusing to replace non-socket path {path}")
            path.unlink()
    server, transport_state = worker_transport.listen(path)
    started = time.monotonic()
    last = started
    requests = 0
    idle_limit = idle_seconds
    try:
        while True:
            # Checked on every pass, not only when accept() times out: a client
            # that polls status more than once a second must not keep it loaded.
            if idle_limit and time.monotonic() - last > idle_limit:
                break
            try:
                connection = worker_transport.accept(server, transport_state)
            except socket.timeout:
                continue
            with connection:
                owner = peer_uid(connection)
                if owner is not None and owner != os.getuid():
                    continue
                connection.settimeout(120)
                try:
                    request = recv_frame(connection)
                except (OSError, ValueError, ConnectionError):
                    continue
                if not isinstance(request, dict):
                    reply(connection, {"ok": False, "error": "Malformed request"})
                    continue
                operation = request.get("operation")
                if operation == "shutdown":
                    reply(connection, {"ok": True, "result": {"stopping": True}})
                    break
                if operation == "status":
                    reply(
                        connection,
                        {
                            "ok": True,
                            "result": {
                                "pid": os.getpid(),
                                "socket": str(path),
                                "device": engine.device,
                                "engine": engine.engine,
                                "threads": threads,
                                "requests": requests,
                                "uptime_s": round(time.monotonic() - started, 1),
                                "idle_seconds": idle_limit,
                                "rss_mb": rss_mb(),
                            },
                        },
                    )
                    continue
                if operation == "set_idle":
                    seconds = request.get("seconds")
                    if (
                        not isinstance(seconds, int)
                        or isinstance(seconds, bool)
                        or not 0 <= seconds <= MAX_IDLE_SECONDS
                    ):
                        reply(
                            connection,
                            {"ok": False, "error": "seconds must be 0..604800"},
                        )
                        continue
                    idle_limit = seconds
                    last = time.monotonic()  # the new limit counts from now
                    reply(
                        connection, {"ok": True, "result": {"idle_seconds": seconds}}
                    )
                    continue
                if operation != "transcribe":
                    reply(
                        connection, {"ok": False, "error": "Unsupported operation"}
                    )
                    continue
                last = time.monotonic()
                try:
                    import base64

                    response = {
                        "ok": True,
                        "result": engine.transcribe(
                            base64.b64decode(request.get("wav") or "", validate=True),
                        ),
                    }
                    requests += 1
                except Exception as error:  # bounded; no traceback to callers
                    response = {
                        "ok": False,
                        "error": f"{type(error).__name__}: {error}"[:400],
                    }
                last = time.monotonic()
                try:
                    reply(connection, response)
                except OSError:
                    pass
    finally:
        server.close()
        worker_transport.close(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--socket", help="AF_UNIX path (default: XDG_RUNTIME_DIR/tui-voice/asr.sock)"
    )
    parser.add_argument("--threads", type=int, default=DEFAULT_THREADS)
    parser.add_argument(
        "--idle-seconds", type=int, default=900, help="idle exit; 0 = never"
    )
    parser.add_argument("--run", action="store_true")
    parser.add_argument("--start", action="store_true")
    parser.add_argument("--stop", action="store_true")
    parser.add_argument("--status", action="store_true")
    args = parser.parse_args()
    threads = max(1, min(args.threads, MAX_THREADS))
    path = Path(args.socket) if args.socket else default_socket_path()
    if args.status:
        try:
            print(json.dumps(admin("status", path)["result"], indent=2))
        except (OSError, ValueError, KeyError, ConnectionError) as error:
            print(f"warm ASR not running at {path} ({error})")
            raise SystemExit(1)
        return
    if args.stop:
        try:
            print(json.dumps(admin("shutdown", path), indent=2))
        except (OSError, ValueError, ConnectionError) as error:
            print(f"warm ASR not running at {path} ({error})")
            raise SystemExit(1)
        return
    if args.start:
        command = [
            sys.executable,
            str(Path(__file__).resolve()),
            "--run",
            "--socket",
            str(path),
            "--threads",
            str(threads),
            "--idle-seconds",
            str(args.idle_seconds),
        ]
        process = subprocess.Popen(
            command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            **host_platform.detached_subprocess_kwargs(),
        )
        deadline = time.monotonic() + START_TIMEOUT
        while time.monotonic() < deadline:
            if process.poll() is not None:
                print(
                    f"warm ASR exited during startup (status {process.returncode})",
                    file=sys.stderr,
                )
                raise SystemExit(1)
            if ping(path):
                print(f"warm ASR started at {path} (pid {process.pid})")
                return
            time.sleep(0.1)
        print(
            f"warm ASR did not become ready within {START_TIMEOUT:.0f}s",
            file=sys.stderr,
        )
        raise SystemExit(1)
    if not args.run:
        parser.print_help()
        return
    engine = None
    if vulkan_available():
        try:
            engine = VulkanEngine(threads)
        except Exception as error:  # fall back rather than lose dictation
            print(f"Vulkan ASR unavailable: {error}", file=sys.stderr, flush=True)
    if engine is None:
        engine = FasterWhisperEngine(threads)
    print(
        f"warm ASR ready: backend={engine.device} threads={threads} "
        f"rss={rss_mb()}MB socket={path}",
        file=sys.stderr,
        flush=True,
    )
    try:
        serve(path, engine, args.idle_seconds, threads)
    finally:
        engine.close()


if __name__ == "__main__":
    main()
