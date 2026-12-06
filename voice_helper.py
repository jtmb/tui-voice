#!/usr/bin/env python3
"""Local dictation helper for the tui-voice OpenCode plugin.

Records through the local microphone (Windows on WSL2; PipeWire, PulseAudio or
ALSA on native Linux) with ffmpeg, stops on silence, and returns text from the
existing local Whisper stack. No cloud service or TV.
"""

import argparse
import base64
from contextlib import contextmanager
import fcntl_compat as fcntl
import io
import json
import math
import os
from pathlib import Path
import re
import signal
import socket
import stat
import struct
import subprocess
import sys
import threading
import time
import traceback
import wave

import audio_backend
import clone_store
import host_platform
import openvoice_clone
import platform_deps
import worker_transport
import worker_state
import setup_stack
import voice_config
from tts_worker import (
    CPU_PROVIDER,
    requested_provider,
    startup_timeout,
    validate_backend,
)
from live_dictation import FRAME_BYTES, LiveTranscriber
from live_conversation import LiveConversation
import live_vad

# No repository or home-directory default: see voice_config for the lookup order.
SERVICE = voice_config.service()
VOICE_DIR = voice_config.voice()
HERE = Path(__file__).resolve().parent
ASR_WORKER = VOICE_DIR / "asr-worker.py"
TTS_WORKER = HERE / "tts_worker.py"
ASR_PYTHON = Path(voice_config.asr_python())
TTS_PYTHON = Path(voice_config.tts_python())


def _bounded_env_int(name, default, maximum):
    """Keep worker arguments inside the range its own CLI accepts."""
    try:
        value = int(os.environ.get(name, str(default)))
    except (TypeError, ValueError):
        value = default
    return max(1, min(value, maximum))


def _default_asr_threads():
    """Default ctranslate2 threads to the machine's physical core count.

    os.cpu_count() reports logical CPUs, which is typically twice the physical
    core count on SMT machines. Using the logical count oversubscribes small
    CPUs: on a 2-core/4-thread i5-6200U the same 11s transcript took ~4.4s with
    8 threads and ~2.4s with 2. An explicit TUI_VOICE_ASR_THREADS still wins;
    this only changes the fallback. Capped at 8, the ASR worker's CLI maximum.
    """
    try:
        available = len(os.sched_getaffinity(0))
    except AttributeError:
        available = os.cpu_count() or 4
    return max(1, min(8, available // 2 or 1))


def _env_seconds(name, default):
    try:
        return max(0, int(os.environ.get(name, str(default))))
    except (TypeError, ValueError):
        return default


WARM_IDLE = _env_seconds("TUI_VOICE_WARM_IDLE", 1800)

# asr-worker.py accepts 1..8 and tts_worker.py accepts 1..24. An out-of-range
# override otherwise makes every start die with a bare argparse status 2.
ASR_THREADS = _bounded_env_int("TUI_VOICE_ASR_THREADS", _default_asr_threads(), 8)
TTS_THREADS = _bounded_env_int("TUI_VOICE_TTS_THREADS", 8, 24)
CMD = audio_backend.windows_cmd()
WINDOWS_CWD = str(Path(CMD).parent) if Path(CMD).is_absolute() else "/"
_current = None
_capture_path = None
_capture_job = None
_REAL_POPEN = subprocess.Popen
_stop_requested = False


def _kill_on_close_job():
    """Windows: a new job object that kills its members when its last handle closes.

    Returns the job handle, or None when Windows refuses to create it.
    """
    import ctypes
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    class IoCounters(ctypes.Structure):
        _fields_ = [
            (name, ctypes.c_ulonglong)
            for name in (
                "ReadOperationCount",
                "WriteOperationCount",
                "OtherOperationCount",
                "ReadTransferCount",
                "WriteTransferCount",
                "OtherTransferCount",
            )
        ]

    class BasicLimits(ctypes.Structure):
        _fields_ = [
            ("PerProcessUserTimeLimit", ctypes.c_int64),
            ("PerJobUserTimeLimit", ctypes.c_int64),
            ("LimitFlags", wintypes.DWORD),
            ("MinimumWorkingSetSize", ctypes.c_size_t),
            ("MaximumWorkingSetSize", ctypes.c_size_t),
            ("ActiveProcessLimit", wintypes.DWORD),
            ("Affinity", ctypes.c_size_t),
            ("PriorityClass", wintypes.DWORD),
            ("SchedulingClass", wintypes.DWORD),
        ]

    class ExtendedLimits(ctypes.Structure):
        _fields_ = [
            ("BasicLimitInformation", BasicLimits),
            ("IoInfo", IoCounters),
            ("ProcessMemoryLimit", ctypes.c_size_t),
            ("JobMemoryLimit", ctypes.c_size_t),
            ("PeakProcessMemoryUsed", ctypes.c_size_t),
            ("PeakJobMemoryUsed", ctypes.c_size_t),
        ]

    kernel32.CreateJobObjectW.restype = wintypes.HANDLE
    job = kernel32.CreateJobObjectW(None, None)
    if not job:
        return None
    limits = ExtendedLimits()
    # KILL_ON_JOB_CLOSE (0x2000) ends every member when the last handle closes.
    # BREAKAWAY_OK (0x800) lets a child started with CREATE_BREAKAWAY_FROM_JOB
    # leave: only the long-lived speech workers ask to (``run_worker_launcher``);
    # the recorder never does, so it stays a member.
    limits.BasicLimitInformation.LimitFlags = 0x2000 | 0x800
    if not kernel32.SetInformationJobObject(
        wintypes.HANDLE(job), 9, ctypes.byref(limits), ctypes.sizeof(limits)
    ):  # 9 = JobObjectExtendedLimitInformation
        kernel32.CloseHandle(wintypes.HANDLE(job))
        return None
    return job


def contain_this_process():
    """Windows: make every child this process starts die when it exits.

    This process joins a kill-on-close job whose only handle it holds, before
    it starts any child. Every child is then created inside the job (Windows
    puts a child in its parent's job at creation), so there is no moment at
    which a child exists outside it, and when this process exits for any
    reason (crash, forced kill) the handle closes and the job ends them all.
    Returns True when contained (now or earlier), False when Windows refused,
    and None where it does not apply (not Windows).
    """
    global _capture_job
    if os.name != "nt":
        return None
    # Only real child processes need the guarantee: when a test substitutes
    # Popen with a fake, there is nothing to contain (and the test runner
    # itself must not be put in a job).
    if subprocess.Popen is not _REAL_POPEN:
        return None
    if _capture_job is not None:
        return True
    try:
        import ctypes
        from ctypes import wintypes

        job = _kill_on_close_job()
        if job is None:
            return False
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        # Declared types: the current-process pseudo-handle is a 64-bit value
        # that ctypes cannot pass as a default C int.
        kernel32.GetCurrentProcess.restype = wintypes.HANDLE
        kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        kernel32.AssignProcessToJobObject.restype = wintypes.BOOL
        if not kernel32.AssignProcessToJobObject(job, kernel32.GetCurrentProcess()):
            kernel32.CloseHandle(wintypes.HANDLE(job))
            return False
        # Never closed explicitly: the OS closes it when this process exits,
        # which is exactly when its children must end.
        _capture_job = job
        return True
    except Exception:
        return False


CREATE_BREAKAWAY_FROM_JOB = 0x01000000


def run_worker_launcher(command, **kwargs):
    """Run a speech worker's ``--start`` launcher outside the capture job.

    The warm ASR and TTS workers outlive any one capture by design (they are
    reused by the next turn and unload themselves when idle). When this helper
    is contained (Windows), the launcher is started with
    CREATE_BREAKAWAY_FROM_JOB so the worker it starts is not ended when the
    capture ends. If an enclosing job forbids breakaway, Windows refuses the
    flag; the launcher then runs inside the job as before (the worker ends with
    the capture and is loaded again next time), never failing the capture.
    """
    # Only Voice's own capture job is left. Breakaway would also leave any job
    # the owner runs Voice in (Windows applies it up the job chain), so a
    # process Voice did not contain never asks for it.
    if os.name == "nt" and _capture_job is not None:
        flags = kwargs.get("creationflags", 0)
        try:
            return subprocess.run(
                command,
                **{**kwargs, "creationflags": flags | CREATE_BREAKAWAY_FROM_JOB},
            )
        except OSError as error:
            if getattr(error, "winerror", None) != 5:  # ERROR_ACCESS_DENIED
                raise
            log_event(
                "warning",
                "speech worker could not leave the capture job",
                detail=str(error),
            )
    return subprocess.run(command, **kwargs)


RECORDER_NOT_BOUND = (
    "Could not tie the microphone recorder to the voice helper, so capture was not "
    "started: it could have kept recording after a crash. Try again."
)

CAPTURE_COMMANDS = ("dictate", "listen")

# Playback the owner stops by ending the process tree (Read aloud, Live).
PLAYBACK_COMMANDS = ("say",)


def plays_audio(argv):
    """Whether a `say` command line plays audio, read by the same parser main() uses.

    `say --no-play` (and any abbreviation argparse accepts, such as `--no-pla`)
    only synthesizes. A command line the parser rejects, or `--help`, is treated
    as audible, the safe side; both outputs are swallowed here so main() (in the
    child) prints the error or the help exactly once.
    """
    import contextlib
    import io

    try:
        with (
            contextlib.redirect_stderr(io.StringIO()),
            contextlib.redirect_stdout(io.StringIO()),
        ):
            args, _ = build_parser().parse_known_args(argv)
    except SystemExit:
        return True
    return not getattr(args, "no_play", False)


PLAYBACK_NOT_BOUND = (
    "Could not tie local speech to the voice helper, so it was not started: "
    "a stop could have missed it. Try again."
)


def contain_capture(command):
    """Contain this process before a microphone command starts any child.

    Raises RuntimeError(RECORDER_NOT_BOUND) when Windows refuses, so capture
    never starts without the guarantee; other commands are unaffected.
    """
    if command not in CAPTURE_COMMANDS:
        return None
    contained = contain_this_process()
    if contained is False:
        raise RuntimeError(RECORDER_NOT_BOUND)
    return contained


def start_recorder(command, **kwargs):
    """Start the microphone recorder inside this helper's kill-on-close job.

    Windows: the helper must already be contained (``contain_capture``), so the
    recorder is a job member from its creation. If it is not and containment is
    refused now, nothing is started. Returns ``(process, contained)``.
    """
    contained = contain_this_process()
    if contained is False:
        raise RuntimeError(RECORDER_NOT_BOUND)
    process = subprocess.Popen(command, **kwargs)
    return process, contained


_stop_at = 0.0
_cold_voice = None
_windows_environment = None

LOG_DIR = voice_config.log_dir()
LOG_FILE = LOG_DIR / "voice.log"
LOG_LIMIT = 1_000_000
ASR_CHUNK_SECONDS = 28.0
MAX_SPEECH_CHUNKS = 400
# Match the Desktop speech event contract in src/ipc.ts.
MAX_PLAYBACK_CHUNK_SECONDS = 300
MAX_LIVE_BATCH_CHARS = 700


def log_event(level, message, **fields):
    """Append one JSON line to the local voice log. Logging never breaks a turn."""
    try:
        LOG_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
        if LOG_FILE.is_file() and LOG_FILE.stat().st_size > LOG_LIMIT:
            os.replace(LOG_FILE, LOG_FILE.with_name("voice.log.1"))
        record = {
            "time": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "pid": os.getpid(),
            "level": level,
            "message": str(message),
        }
        record.update(
            {key: value for key, value in fields.items() if value is not None}
        )
        with open(LOG_FILE, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
    except (OSError, ValueError, TypeError):
        pass


def output(payload, code=0):
    print(json.dumps(payload, ensure_ascii=False), flush=True)
    raise SystemExit(code)


def fail(message, **fields):
    log_event("error", message, **fields)
    output({"ok": False, "error": str(message)}, 1)


def stop_child(_signum=None, _frame=None):
    global _current, _capture_path
    if _current is not None and _current.poll() is None:
        try:
            _current.terminate()
        except OSError:
            pass
    if _capture_path:
        try:
            Path(_capture_path).unlink()
        except OSError:
            pass
        _capture_path = None
    raise SystemExit(1)


def request_stop(_signum=None, _frame=None):
    global _current, _stop_requested, _stop_at
    # Remember the request even while microphone enumeration runs: that child
    # has no stdin, so it cannot receive ffmpeg's 'q' yet.
    _stop_requested = True
    _stop_at = time.monotonic()
    log_event("info", "stop requested", child=bool(_current))
    if _current is not None and _current.poll() is None:
        try:
            if _current.stdin:
                _current.stdin.write("q" if _current.text_mode else b"q")
                _current.stdin.flush()
        except (OSError, ValueError):
            try:
                _current.terminate()
            except OSError:
                pass


signal.signal(signal.SIGTERM, stop_child)
signal.signal(signal.SIGINT, stop_child)
_STOP_SIGNAL = getattr(signal, "SIGUSR1", None)
if _STOP_SIGNAL is not None:
    signal.signal(_STOP_SIGNAL, request_stop)
else:  # Windows: the graceful stop channel arrives in M6; SIGTERM is the fallback.
    signal.signal(signal.SIGTERM, request_stop)


def windows_env():
    """Repair a stale inherited WSL interop bridge for our children only.

    A long-lived OpenCode service can retain a dead terminal's bridge. Reuse an
    existing healthy WSL bridge; never restart WSL, change permissions or daemons.
    """
    global _windows_environment
    if _windows_environment is not None:
        return _windows_environment
    inherited = os.environ.get("WSL_INTEROP")
    candidates = list(
        dict.fromkeys(
            filter(
                None,
                [
                    inherited,
                    "/run/WSL/1_interop",
                    "/run/WSL/2_interop",
                ],
            )
        )
    )
    for value in candidates:
        path = Path(value)
        try:
            if not stat.S_ISSOCK(path.stat().st_mode):
                continue
            pid = path.name.removesuffix("_interop")
            if pid.isdigit() and not Path("/proc", pid).exists():
                continue
            env = {**os.environ, "WSL_INTEROP": value}
            probe = subprocess.run(
                [CMD, "/c", "exit", "0"],
                env=env,
                cwd=WINDOWS_CWD,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                timeout=1.5,
            )
            if probe.returncode != 0:
                continue
        except (OSError, subprocess.TimeoutExpired):
            continue
        _windows_environment = env
        if value != inherited:
            log_event(
                "warning",
                "recovered stale Windows interop bridge",
                previous=inherited,
                selected=value,
            )
        return env
    raise RuntimeError(
        "No healthy Windows interop bridge; microphone/speakers are unavailable"
    )


def run(args, timeout=60):
    global _current
    process = subprocess.Popen(
        args,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=windows_env()
        if (
            str(args[0]).lower().endswith(".exe")
            and audio_backend.PLATFORM == audio_backend.WSL2
        )
        else None,
        **host_platform.hidden_subprocess_kwargs(),
    )
    _current = process
    try:
        stdout, stderr = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill()
        process.communicate()
        raise TimeoutError("Command timed out")
    finally:
        _current = None
    return process.returncode, stdout, stderr


def audio_env():
    """Child environment for audio tools: the Windows bridge on WSL only."""
    return windows_env() if audio_backend.PLATFORM == audio_backend.WSL2 else None


def windows_temp():
    code, out, _ = run([CMD, "/c", "echo", "%TEMP%"], timeout=10)
    value = out.strip()
    match = re.fullmatch(r"([A-Za-z]):\\(.*)", value)
    if code != 0 or not match:
        fail("Could not find the Windows temporary directory")
    return Path(
        "/mnt/" + match.group(1).lower() + "/" + match.group(2).replace("\\", "/")
    )


def scratch_dir():
    """Private directory for temporary WAVs on this platform."""
    if audio_backend.PLATFORM == audio_backend.WSL2:
        return windows_temp()
    return audio_backend.scratch_dir()


def to_windows(path):
    try:
        return audio_backend.output_path(path, child_env=audio_env())
    except audio_backend.AudioBackendError as error:
        fail(str(error))


def ffmpeg():
    try:
        return audio_backend.ffmpeg()
    except audio_backend.AudioBackendError as error:
        # A fresh machine may simply not have ffmpeg yet. Install the detected
        # distribution's package once, then retry before giving up.
        if platform_deps.auto_install_enabled():
            report = platform_deps.ensure(install_missing=True)
            if report.get("ok"):
                try:
                    return audio_backend.ffmpeg()
                except audio_backend.AudioBackendError:
                    pass
            log_event(
                "warning",
                "automatic dependency install failed",
                detail=report.get("error"),
                missing=report.get("missing"),
            )
        fail(str(error) + " Install it with: python3 voice_helper.py doctor --install")


def devices():
    try:
        return audio_backend.devices(child_env=audio_env())
    except audio_backend.AudioBackendError as error:
        fail(str(error))


def choose_mic(requested=None):
    try:
        return audio_backend.choose_mic(requested, child_env=audio_env())
    except audio_backend.AudioBackendError as error:
        fail(str(error))


def capture_filters(silence, threshold, gain):
    """Build the FFmpeg chain: gain first, then immediate silence reports."""
    filters = []
    if gain:
        filters.append(f"volume={gain}dB")
    if silence > 0:
        filters.append(f"silencedetect=noise={threshold}dB:d=0.01")
    return filters


def silence_decision(kind, at, heard_sound, pause):
    """Return (heard_sound, timer_seconds) for one silencedetect event.

    The detector reports the start of a silence immediately. The Python timer
    owns the configured pause duration, so it must not be applied twice.
    """
    if kind == "start":
        if at > 0.1:
            heard_sound = True
        return heard_sound, (pause if heard_sound and pause > 0 else None)
    if kind == "end":
        return True, None
    return heard_sound, None


def record(seconds, path=None, mic=None, silence=1.5, threshold=-35, gain=0):
    device, names = choose_mic(mic)
    seconds = max(1, min(120, int(seconds)))
    if not path:
        path = scratch_dir() / ("tui-voice-" + str(os.getpid()) + ".wav")
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    global _current, _capture_path, _stop_requested
    _capture_path = str(path)
    output_file = audio_backend.output_path(path, child_env=audio_env())
    command = [
        ffmpeg(),
        "-hide_banner",
        "-loglevel",
        "info" if silence > 0 else "error",
        *audio_backend.capture_args(device),
        "-t",
        str(seconds),
        "-ac",
        "1",
        "-ar",
        "16000",
        "-sample_fmt",
        "s16",
    ]
    filters = capture_filters(silence, threshold, gain)
    if filters:
        command += ["-af", ",".join(filters)]
    command += ["-y", output_file]

    process = subprocess.Popen(
        command,
        stdin=subprocess.PIPE,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
        encoding="utf-8",
        errors="replace",
        env=audio_env(),
        **host_platform.hidden_subprocess_kwargs(),
    )
    global _current
    _current = process
    timer = {"handle": None}
    lock = threading.Lock()

    def cancel_timer():
        with lock:
            handle = timer["handle"]
            timer["handle"] = None
            if handle:
                handle.cancel()

    def stop_after_silence():
        try:
            if process.stdin:
                process.stdin.write("q")
                process.stdin.flush()
            else:
                process.terminate()
        except (OSError, ValueError):
            try:
                process.terminate()
            except OSError:
                pass

    tail = []
    heard_sound = False

    def read_levels():
        nonlocal heard_sound
        for line in process.stderr:
            tail.append(line.rstrip())
            del tail[:-40]
            match = re.search(r"silence_start:\s*([0-9.]+)", line)
            kind = "start" if match else ("end" if "silence_end" in line else None)
            if not kind:
                continue
            at = float(match.group(1)) if match else 0.0
            heard_sound, wait = silence_decision(kind, at, heard_sound, silence)
            if wait:
                with lock:
                    if timer["handle"]:
                        timer["handle"].cancel()
                    handle = threading.Timer(wait, stop_after_silence)
                    handle.daemon = True
                    timer["handle"] = handle
                    handle.start()
            elif kind == "end":
                cancel_timer()

    reader = threading.Thread(target=read_levels, daemon=True)
    reader.start()
    if _stop_requested:
        _stop_requested = False
        stop_after_silence()

    try:
        process.wait(timeout=seconds + 8)
    except subprocess.TimeoutExpired:
        try:
            process.terminate()
        except OSError:
            pass
        process.wait()
    cancel_timer()
    reader.join(timeout=1)
    _current = None
    _stop_requested = False
    if not path.is_file() or path.stat().st_size <= 44:
        try:
            path.unlink()
        except OSError:
            pass
        _capture_path = None
        fail(
            "Microphone capture failed: ffmpeg returned no audio",
            device=device,
            detail="\n".join(tail[-20:]),
        )
    rms = 0.0
    peak = 0
    try:
        with wave.open(str(path), "rb") as wav:
            frames = wav.readframes(wav.getnframes())
        if frames:
            samples = struct.unpack("<%dh" % (len(frames) // 2), frames)
            rms = (sum(value * value for value in samples) / len(samples)) ** 0.5
            peak = max(abs(value) for value in samples)
    except (wave.Error, OSError):
        pass
    log_event(
        "info",
        "recorded",
        path=str(path),
        device=device,
        seconds=seconds,
        bytes=path.stat().st_size,
        rms=round(rms, 1),
    )
    _capture_path = None
    result = {
        "ok": True,
        "path": str(path),
        "device": device,
        "devices": names,
        "seconds": seconds,
        "silence": silence,
        "threshold": threshold,
        "gain": gain,
        "rms": round(rms, 1),
        "peak": peak,
        "bytes": path.stat().st_size,
    }
    if audio_backend.PLATFORM == audio_backend.WSL2:
        result["windows_path"] = output_file
    return result


# --- cloned voices -------------------------------------------------------

CLONE_MIN_SECONDS = 3.0
CLONE_MAX_SECONDS = 60.0
CLONE_MIN_SPEECH = 0.15
CLONE_MAX_CLIP = 0.005


def clone_event(phase, **fields):
    print(
        json.dumps({"event": "clone", "phase": phase, **fields}, ensure_ascii=False),
        flush=True,
    )


def _clone_temp():
    directory = scratch_dir()
    directory.mkdir(parents=True, exist_ok=True)
    try:
        cutoff = time.time() - 1800
        for stale in directory.glob("tui-voice-clone-*.wav"):
            if stale.stat().st_mtime < cutoff:
                stale.unlink()
    except OSError:
        pass
    return directory / f"tui-voice-clone-{os.getpid()}.wav"


def _decode_to_pcm16(source, destination, limit=90):
    """Read any ffmpeg-supported recording into 16 kHz mono 16-bit PCM."""
    command = [
        ffmpeg(),
        "-hide_banner",
        "-loglevel",
        "error",
        "-y",
        "-i",
        str(source),
        "-t",
        str(limit),
        "-ac",
        "1",
        "-ar",
        "16000",
        "-sample_fmt",
        "s16",
        str(destination),
    ]
    completed = subprocess.run(
        command,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
        errors="replace",
        env=audio_env(),
        **host_platform.hidden_subprocess_kwargs(),
    )
    if completed.returncode != 0:
        tail = completed.stderr.strip().splitlines()
        raise ValueError(
            "Could not read that recording"
            + (": " + tail[-1] if tail else " (ffmpeg failed)")
        )
    return Path(destination)


def analyze_reference(path, frame_ms=20):
    """Trim a 16 kHz mono sample to its speech and reject unusable ones.

    Returns (trimmed samples, seconds, speech ratio, peak). The caller owns the
    WAV; nothing is written here.
    """
    with wave.open(str(path), "rb") as handle:
        if handle.getnchannels() != 1 or handle.getsampwidth() != 2:
            raise ValueError("The sample must be 16-bit mono")
        rate = handle.getframerate()
        frames = handle.readframes(handle.getnframes())
    samples = struct.unpack("<%dh" % (len(frames) // 2), frames)
    if len(samples) < rate:
        raise ValueError("The recording is too short")
    count = max(1, int(rate * frame_ms / 1000))
    blocks = [
        samples[index : index + count]
        for index in range(0, len(samples), count)
        if samples[index : index + count]
    ]
    energies = [
        (sum(value * value for value in block) / len(block)) ** 0.5 for block in blocks
    ]
    peak = max(abs(value) for value in samples)
    if peak < 400:
        raise ValueError("The recording is too quiet; move closer to the microphone")
    gate = max(60.0, peak * 0.02)
    active = [index for index, energy in enumerate(energies) if energy >= gate]
    if not active:
        raise ValueError("No speech was found in the recording")
    first = max(0, active[0] - 5)
    last = min(len(blocks) - 1, active[-1] + 5)
    trimmed = samples[first * count : (last + 1) * count]
    seconds = len(trimmed) / float(rate)
    if seconds < CLONE_MIN_SECONDS:
        raise ValueError(f"Record at least {CLONE_MIN_SECONDS:.0f} seconds of speech")
    if seconds > CLONE_MAX_SECONDS:
        raise ValueError(f"Use a sample of at most {CLONE_MAX_SECONDS:.0f} seconds")
    speech_ratio = len(active) / len(blocks)
    if speech_ratio < CLONE_MIN_SPEECH:
        raise ValueError(
            "That sample is mostly silence or noise; record continuous speech"
        )
    clipped = sum(1 for value in samples if abs(value) >= 32000) / len(samples)
    if clipped > CLONE_MAX_CLIP:
        raise ValueError(
            "The recording is clipping; lower the input gain and try again"
        )
    return trimmed, seconds, speech_ratio, peak


def _store_clone(name, trimmed, rate, seconds, speech_ratio, peak):
    name = " ".join(str(name).split())[:40]
    if not name:
        fail("Give the cloned voice a name")
    clones = clone_store.load()
    identifier = clone_store.new_id(name, clones)
    directory = clone_store.root()
    directory.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(directory, 0o700)
    except OSError:
        pass
    temporary = directory / f"{identifier}.part.wav"
    final = directory / f"{identifier}.wav"
    try:
        with wave.open(str(temporary), "wb") as handle:
            handle.setnchannels(1)
            handle.setsampwidth(2)
            handle.setframerate(rate)
            handle.writeframes(struct.pack("<%dh" % len(trimmed), *trimmed))
        converted = subprocess.run(
            [
                ffmpeg(),
                "-hide_banner",
                "-loglevel",
                "error",
                "-y",
                "-i",
                str(temporary),
                "-ac",
                "1",
                "-ar",
                "22050",
                "-sample_fmt",
                "s16",
                str(final),
            ],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True,
            errors="replace",
            env=audio_env(),
            **host_platform.hidden_subprocess_kwargs(),
        )
        if converted.returncode != 0 or not final.is_file():
            raise ValueError("Could not write the reference sample")
    except Exception:
        for path in (temporary, final):
            try:
                path.unlink()
            except OSError:
                pass
        raise
    finally:
        try:
            temporary.unlink()
        except OSError:
            pass
    try:
        os.chmod(final, 0o600)
    except OSError:
        pass
    entry = {
        "name": name,
        "file": final.name,
        "base": "heart",
        "seconds": round(seconds, 2),
        "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    clips = clone_store.load()
    clips[identifier] = entry
    clone_store.save(clips)
    return identifier, entry


def clone_record(name, seconds=20, mic=None):
    seconds = max(5, min(60, int(seconds)))
    raw = _clone_temp()
    clone_event("recording", seconds=seconds)
    try:
        record(seconds, raw, mic, silence=0, threshold=-35, gain=6)
        try:
            trimmed, length, ratio, peak = analyze_reference(raw)
        except ValueError as error:
            fail(str(error))
        identifier, entry = _store_clone(name, trimmed, 16000, length, ratio, peak)
        log_event(
            "info", "cloned voice stored", id=identifier, seconds=entry["seconds"]
        )
        output({"ok": True, "clone": {"id": identifier, **entry}})
    finally:
        try:
            raw.unlink()
        except OSError:
            pass


def clone_import(name, source):
    path = Path(source).expanduser()
    if not path.is_file():
        fail(f"No recording at {path}")
    temporary = _clone_temp()
    try:
        try:
            _decode_to_pcm16(path, temporary)
            trimmed, length, ratio, peak = analyze_reference(temporary)
        except ValueError as error:
            fail(str(error))
        identifier, entry = _store_clone(name, trimmed, 16000, length, ratio, peak)
        log_event(
            "info", "cloned voice imported", id=identifier, seconds=entry["seconds"]
        )
        output({"ok": True, "clone": {"id": identifier, **entry}})
    finally:
        try:
            temporary.unlink()
        except OSError:
            pass


def clone_list():
    clones = clone_store.load()
    output(
        {
            "ok": True,
            "models": openvoice_clone.available(),
            "clones": [{"id": key, **value} for key, value in sorted(clones.items())],
        }
    )


def clone_setup():
    script = HERE / "tools" / "install_openvoice.py"
    if not script.is_file():
        fail("The cloning installer is missing from this checkout")
    clone_event("setting-up")
    completed = subprocess.run(
        [sys.executable, str(script)],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        errors="replace",
        env=os.environ,
        **host_platform.hidden_subprocess_kwargs(),
    )
    if completed.returncode != 0 or not openvoice_clone.available():
        tail = (completed.stderr or completed.stdout).strip().splitlines()
        fail("Could not install the cloning models" + (": " + tail[-1] if tail else ""))
    log_event("info", "cloning models installed")
    output({"ok": True, "models": True})


def clone_remove(identifier):
    clones = clone_store.load()
    entry = clones.pop(identifier, None)
    if not entry:
        fail("No such cloned voice")
    try:
        clone_store.reference_path(entry).unlink()
    except OSError:
        pass
    clone_store.save(clones)
    log_event("info", "cloned voice removed", id=identifier)
    output({"ok": True, "id": identifier})


class _StopChannel:
    """Windows-only one-shot loopback channel for a graceful dictation stop.

    POSIX keeps the SIGUSR1 signal. On Windows the helper publishes a small
    token-protected endpoint in its "starting" event; a request_stop() call
    runs in the same process as the capture loop, so the ffmpeg "q" handoff
    and the transcript of everything recorded so far are shared code.
    """

    def __init__(self, name="dictate.ctl"):
        self.name = name
        self.endpoint = None
        self._server = None
        self._state = None
        self._closed = False

    def start(self):
        endpoint = runtime_base() / "tui-voice" / self.name
        self._server, self._state = worker_transport.listen(endpoint)
        self.endpoint = str(endpoint)
        threading.Thread(target=self._serve, daemon=True).start()

    def _serve(self):
        try:
            while not self._closed:
                try:
                    connection = worker_transport.accept(
                        self._server, self._state, deadline_seconds=3600
                    )
                except (TimeoutError, OSError):
                    continue
                with connection:
                    connection.settimeout(3)
                    # The channel has one action and the handshake already
                    # authenticated the client. Reading a second line here
                    # races the token frame: a "token ...\nstop\n" write can
                    # arrive as one packet and lose the stop line.
                    log_event("info", "stop channel accepted")
                    request_stop()
                    try:
                        connection.sendall(b"stopped\n")
                        # Closing with the "stop" line unread makes Windows
                        # reset the connection, which can discard the reply
                        # and look like a failed stop. Drain it first.
                        connection.shutdown(socket.SHUT_WR)
                        connection.settimeout(0.25)
                        deadline = time.monotonic() + 1
                        while time.monotonic() < deadline and connection.recv(256):
                            pass
                    except OSError:
                        pass
                    return
        finally:
            self.close()

    def close(self):
        self._closed = True
        server, self._server = self._server, None
        if server is not None:
            try:
                server.close()
            except OSError:
                pass
        if self.endpoint:
            worker_transport.close(self.endpoint)


@contextmanager
def _stop_channel():
    """Yield a Windows stop channel, or None where SIGUSR1 already works."""
    channel = None
    if host_platform.is_windows():
        channel = _StopChannel()
        try:
            channel.start()
        except (OSError, RuntimeError):
            log_event("warning", "could not open the dictation stop channel")
            channel = None
    try:
        yield channel
    finally:
        if channel is not None:
            channel.close()


def _dictate(
    mic=None,
    threshold=-35,
    gain=0,
    emit=None,
    control=None,
    *,
    conversation=False,
    silence=0.8,
    partials=False,
    fast_preview=False,
):
    """Stream local hypotheses until explicitly switched off; no silence/time cutoff.

    ``conversation`` is Live Conversation: turn detection runs locally, each
    completed turn is decoded by the required warm ASR worker, and no cold
    fallback is allowed. Draft dictation keeps its existing behaviour.
    """
    global _current, _stop_requested
    emit = emit or (
        lambda value: print(json.dumps(value, ensure_ascii=False), flush=True)
    )
    emit_lock = threading.Lock()
    send = emit
    cancel_asr = threading.Event()

    def emit(value):  # the loader thread and the capture loop both report events
        with emit_lock:
            # After an explicit stop, a late transcript must not reach the TUI;
            # recognized words already delivered stay in the draft instead.
            if not (conversation and cancel_asr.is_set()):
                send(value)

    loader = ModelLoader(emit)

    def decode(pcm):
        encoded = _encode_wav(pcm, 1, 2, 16000)
        if conversation:
            if cancel_asr.is_set():
                return ""
            if not loader.ensure():
                raise RuntimeError(
                    "Live Voice needs the local ASR worker. Run: " + stack_fix_command()
                )
            result = warm_transcribe(encoded, cancel_event=cancel_asr, required=True)
        else:
            result = warm_transcribe(encoded) if loader.ensure() else None
            if result is None:
                result = cold_voice().transcribe(encoded)
        return result.get("text", "") if result else ""

    # Live decides "someone is speaking" with the local speech model when it
    # can run (owner decision 2026-12-05); otherwise the level-only gate.
    vad = None
    if conversation:
        vad, reason = live_vad.load()
        if vad is None:
            log_event(
                "warning",
                "live speech model unavailable; level gate only",
                reason=reason,
            )
        else:
            log_event("info", "live speech model ready")
    # Validate the conversation settings before any capture process is opened.
    live = (
        LiveConversation(
            decode,
            emit,
            threshold=threshold,
            silence=silence,
            cancel_event=cancel_asr,
            vad=vad,
            partials=partials,
            fast_preview=fast_preview,
        )
        if conversation
        else LiveTranscriber(decode, emit, threshold=threshold)
    )
    # SIGUSR1 is safe only after this handshake; Windows carries the control
    # endpoint instead so the stop arrives while the capture loop owns stdin.
    starting = {"event": "starting"}
    if control is not None:
        starting["control"] = control.endpoint
    emit(starting)
    # Start loading now, in parallel with opening the microphone, so the user is
    # told immediately and nothing waits for the model before recording begins.
    threading.Thread(target=loader.ensure, daemon=True).start()
    if _stop_requested:
        _stop_requested = False
        if conversation:
            cancel_asr.set()
            return {"ok": True, "turns": 0}
        return {"ok": True, "text": ""}
    if conversation:
        # Live speaks every reply. Without the warm speech worker each phrase starts a
        # process that loads the voice model first (about 6 s per phrase on the
        # owner's machine, 2026-12-06), so start it now, while the user is still talking.
        warm_speech_soon()
    # A known device needs no repeated device enumeration on every turn.
    device = mic or choose_mic()[0]
    if _stop_requested:
        _stop_requested = False
        if conversation:
            cancel_asr.set()
            return {"ok": True, "turns": 0}
        return {"ok": True, "text": ""}
    command = (
        [ffmpeg(), "-hide_banner", "-loglevel", "error"]
        + audio_backend.capture_args(device, streaming=True)
        + ["-ac", "1", "-ar", "16000"]
    )
    if gain:
        command += ["-af", f"volume={gain}dB"]
    command += ["-f", "s16le", "pipe:1"]
    # Windows: the recorder dies with this helper, even on a crash, or it is not
    # started at all (start_recorder raises). The owner (Desktop main) still
    # confirms the recorder is gone before it releases the microphone, so it is
    # told the recorder's pid.
    process, bound = start_recorder(
        command,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=audio_env(),
        **host_platform.hidden_subprocess_kwargs(),
    )
    _current = process
    recorder_pid = getattr(process, "pid", None)
    if isinstance(recorder_pid, int) and recorder_pid > 0:
        emit({"event": "capture", "pid": recorder_pid, "bound": bool(bound)})
    tail = bytearray()

    def errors():
        for block in iter(lambda: process.stderr.read(1024), b""):
            tail.extend(block)
            del tail[:-4000]

    reader = threading.Thread(target=errors, daemon=True)
    reader.start()

    live.start()
    received = 0
    stopped = False
    started = time.monotonic()
    last_pcm = [started]
    watchdog_done = threading.Event()

    def stop_capture():
        nonlocal stopped
        if stopped:
            return
        stopped = True
        try:
            process.stdin.write(b"q")
            process.stdin.flush()
        except (OSError, ValueError):
            process.terminate()

    def watch_capture():
        # This is a device-failure watchdog, not a recording limit: silent PCM
        # counts as healthy input and keeps the microphone on indefinitely.
        while not watchdog_done.wait(1):
            if time.monotonic() - last_pcm[0] > 10:
                if process.poll() is None:
                    process.kill()
                return

    watchdog = threading.Thread(target=watch_capture, daemon=True)
    watchdog.start()
    try:
        if conversation and _stop_requested:
            # A toggle can land after Popen starts ffmpeg but before _current is
            # assigned. Honor it before waiting for the very first sample.
            stop_capture()
        while True:
            block = process.stdout.read(FRAME_BYTES // (50 if conversation else 10))
            if not block:
                break
            if len(block) % 2:
                raise ValueError("Microphone returned a truncated PCM sample")
            if not received:
                emit({"event": "listening", "device": device})
            received += len(block)
            last_pcm[0] = time.monotonic()
            live.feed(block)
            if live.error:
                raise live.error
            if _stop_requested:
                stop_capture()
        process.wait(timeout=5)
        watchdog_done.set()
        reader.join(timeout=1)
        # Capture is over: a later stop signal must not touch its pipes while
        # local ASR is still running on the audio already received.
        _current = None
        early_live_stop = conversation and _stop_requested
        if (not received and not early_live_stop) or (
            process.returncode and not stopped and not early_live_stop
        ):
            raise RuntimeError(
                "Microphone capture failed: "
                + (
                    tail.decode("utf-8", errors="replace").strip()
                    or "no audio received"
                )
            )
        emit({"event": "transcribing"})
        text = live.finish()
        log_event(
            "info",
            "live conversation" if conversation else "live dictation",
            device=device,
            bytes=received,
            seconds=round(received / FRAME_BYTES, 2),
            elapsed=round(time.monotonic() - started, 2),
            characters=len(text),
        )
        if getattr(live, "vad_error", None):
            # The model failed mid-capture; Live fell back to the level gate.
            log_event(
                "warning",
                "live speech model failed; level gate used",
                reason=live.vad_error,
            )
        result = {"ok": True, "device": device, "raw_audio_retained": False}
        result.update({"turns": live.turns} if conversation else {"text": text})
        return result
    finally:
        watchdog_done.set()
        live.cancel()
        if process.poll() is None:
            process.kill()
            process.wait(timeout=5)
        for pipe in (process.stdin, process.stdout, process.stderr):
            try:
                pipe.close()
            except (OSError, ValueError, RuntimeError):
                # A late stop signal can close the pipe first; cleanup must not
                # replace the real capture or ASR failure with a pipe error.
                pass
        _current = None
        _stop_requested = False


class StackNotReady(RuntimeError):
    """The local speech stack is missing or still being installed."""


REEXEC_ENV = "TUI_VOICE_REEXEC"


def dictate(mic=None, threshold=-35, gain=0, emit=None):
    """Run one dictation turn with the platform stop channel around it."""
    with _stop_channel() as control:
        return _dictate(mic, threshold, gain, emit, control)


def listen(
    mic=None,
    threshold=-35,
    gain=0,
    silence=0.8,
    emit=None,
    partials=False,
    fast_preview=False,
):
    """Keep listening until switched off, emitting interruption and turn events.

    Live Conversation only. It shares the dictation stop channel so turning it
    off drains the final turn and still returns everything already recognized.
    """
    with _stop_channel() as control:
        return _dictate(
            mic,
            threshold,
            gain,
            emit,
            control,
            conversation=True,
            silence=silence,
            partials=partials,
            fast_preview=fast_preview,
        )


STACK_COMMANDS = ("dictate", "listen", "say", "transcribe", "warm", "clone")


def stack_interpreter():
    """The stack's own interpreter when this process runs a different one.

    The TUI picks an interpreter when it spawns the helper. During a first-run
    install that is the system Python, which lacks numpy and the speech
    packages; once the stack's virtualenv exists the helper moves into it.
    """
    wanted = voice_config.python()
    if os.environ.get(REEXEC_ENV) or not wanted:
        return None
    if os.path.abspath(wanted) == os.path.abspath(sys.executable):
        return None
    if Path(wanted).is_file() and os.access(wanted, os.X_OK):
        return wanted
    return None


def reexec_into_stack(command):
    if command not in STACK_COMMANDS:
        return
    target = stack_interpreter()
    if not target:
        return
    os.environ[REEXEC_ENV] = "1"
    arguments = [target, *sys.argv]
    try:
        if host_platform.is_windows():
            # os.execv does not replace the process on Windows; run the stack
            # interpreter as a hidden child and exit with its status instead.
            # Explicit streams keep the child's output on a redirected pipe,
            # which CREATE_NO_WINDOW would otherwise detach.
            streams = {}
            for name in ("stdin", "stdout", "stderr"):
                stream = getattr(sys, name, None)
                try:
                    if stream is not None and stream.fileno() >= 0:
                        streams[name] = stream
                except (AttributeError, OSError, ValueError):
                    continue
            # Microphone commands: this launcher (the process the owner holds)
            # joins a kill-on-close job before it starts the stack helper, so the
            # helper and its recorder are job members from their creation and
            # end with this launcher, even on a crash. If Windows refuses, the
            # microphone is never opened.
            if command in CAPTURE_COMMANDS:
                try:
                    contain_capture(command)
                except RuntimeError as error:
                    print(json.dumps({"ok": False, "error": str(error)}), flush=True)
                    raise SystemExit(1)
            elif (
                command in PLAYBACK_COMMANDS
                and plays_audio(sys.argv[1:])
                and contain_this_process() is False
            ):
                # Only audible playback needs the guarantee; `say --no-play`
                # (silent synthesis, the warm-worker check) runs as before.
                # Playback is contained the same way: the owner stops a `say`
                # with `taskkill /T`, whose tree snapshot can miss the child this
                # launcher is creating at that moment; the job ends it regardless,
                # so a stopped (barged-in) sentence cannot still play. Without
                # the job a stop could be missed, so nothing is started.
                print(
                    json.dumps({"ok": False, "error": PLAYBACK_NOT_BOUND}), flush=True
                )
                raise SystemExit(1)
            # Other commands (`warm`, `transcribe`, `clone`) are not contained:
            # the warm workers they may start must stay in whatever job the
            # owner runs them in, as before.
            child = subprocess.Popen(
                arguments,
                **host_platform.hidden_subprocess_kwargs(),
                **streams,
            )
            try:
                returncode = child.wait()
            except KeyboardInterrupt:
                child.terminate()
                returncode = child.wait()
            raise SystemExit(returncode)
        os.execv(target, arguments)
    except OSError as error:
        log_event(
            "warning",
            "could not switch to the stack interpreter",
            interpreter=target,
            detail=str(error),
        )


def stack_fix_command():
    return f"{sys.executable} {HERE / 'setup_stack.py'} --install"


def voice():
    module = SERVICE / "web_voice.py"
    if not module.is_file():
        problem = voice_config.problem()
        detail = f" ({problem})" if problem else ""
        raise StackNotReady(
            f"No local speech stack at {SERVICE}{detail}. If its install is still "
            f'running wait for "Local speech is ready"; otherwise run '
            f'{stack_fix_command()} (or point "service" in {voice_config.config_path()} '
            "or TUI_VOICE_SERVICE at the directory that provides web_voice.py)."
        )
    sys.path.insert(0, str(SERVICE))
    # The engine finds its models through this variable; a stack configured only
    # in config.json would otherwise fall back to a sibling directory guess.
    os.environ.setdefault("TUI_VOICE_VOICE_DIR", str(VOICE_DIR))
    try:
        from web_voice import WebVoice
    except ImportError as error:
        raise StackNotReady(
            f"The speech stack is not ready ({error}). If its install is still running "
            f'wait for "Local speech is ready"; otherwise run {stack_fix_command()}.'
        ) from None
    return WebVoice()


def cold_voice():
    """Reuse one cold WebVoice so a chunked turn does not reload the stack."""
    global _cold_voice
    if _cold_voice is None:
        _cold_voice = voice()
    return _cold_voice


def runtime_base():
    if host_platform.is_windows():
        return host_platform.runtime_dir()
    value = os.environ.get("XDG_RUNTIME_DIR")
    return Path(value) if value else Path.home() / ".cache"


def asr_socket():
    value = os.environ.get("TUI_VOICE_ASR_SOCKET")
    if value:
        return Path(value)
    return runtime_base() / "tui-voice/asr.sock"


def tts_socket():
    value = os.environ.get("TUI_VOICE_TTS_SOCKET")
    if value:
        return Path(value)
    return runtime_base() / "tui-voice/tts.sock"


def _recv_exact(connection, size, cancel_event=None, deadline=None):
    def check_cancel_and_deadline():
        if cancel_event is not None and cancel_event.is_set():
            raise InterruptedError("Local voice listening cancelled")
        # The deadline is a whole-response budget: enforce it even when the
        # caller did not ask for cancellation.
        if deadline is not None and time.monotonic() >= deadline:
            raise TimeoutError("Local ASR response exceeded its timeout")

    parts = []
    while size:
        check_cancel_and_deadline()
        try:
            part = connection.recv(min(size, 65536))
        except TimeoutError:
            if deadline is None:
                raise
            if time.monotonic() >= deadline:
                raise TimeoutError("Local ASR response exceeded its timeout") from None
            continue
        if not part:
            raise ConnectionError("Warm worker closed mid-frame")
        parts.append(part)
        size -= len(part)
    # A peer that keeps trickling bytes need never trigger socket.timeout.
    # The final recv must also finish inside the same whole-response budget.
    check_cancel_and_deadline()
    return b"".join(parts)


def _frame(connection, message):
    data = json.dumps(message, separators=(",", ":")).encode()
    connection.sendall(len(data).to_bytes(4, "big") + data)


def _frame_in(connection, cancel_event=None, deadline=None):
    size = int.from_bytes(_recv_exact(connection, 4, cancel_event, deadline), "big")
    if not 0 < size <= 16 * 1024 * 1024:
        raise ValueError("Warm worker frame outside finite budget")
    return json.loads(_recv_exact(connection, size, cancel_event, deadline))


def worker_request(
    path,
    request,
    timeout=180,
    quiet=False,
    required=False,
    cancel_event=None,
    worker_kind="TTS",
):
    """Talk to a worker; required=True raises instead of allowing cold fallback."""
    try:
        with worker_transport.connect(path, timeout=2) as connection:
            if cancel_event is not None and cancel_event.is_set():
                raise InterruptedError("Local voice listening cancelled")
            # A cancel-aware request polls in 0.2 s steps so a blocked read can
            # observe the stop without waiting for the worker to answer.
            connection.settimeout(
                min(timeout, 0.2) if cancel_event is not None else timeout
            )
            _frame(connection, request)
            response = _frame_in(connection, cancel_event, time.monotonic() + timeout)
    except (OSError, ValueError, ConnectionError) as error:
        if cancel_event is not None and cancel_event.is_set():
            raise InterruptedError("Local voice listening cancelled") from error
        if required:
            raise RuntimeError(
                f"Required {worker_kind} worker unavailable at {path}: {error}"
            ) from error
        if not quiet:
            print(
                f"Warm worker unavailable at {path} ({error}); using cold path",
                file=sys.stderr,
            )
            log_event(
                "warning",
                "warm worker unavailable",
                socket=str(path),
                detail=str(error),
            )
        return None
    if not isinstance(response, dict) or response.get("ok") is not True:
        detail = (
            response.get("error")
            if isinstance(response, dict)
            else "malformed response"
        )
        if required:
            raise RuntimeError(
                f"Required {worker_kind} worker rejected request: {detail}"
            )
        if not quiet:
            print(
                f"Warm worker rejected request ({detail}); using cold path",
                file=sys.stderr,
            )
            log_event(
                "warning",
                "warm worker rejected request",
                socket=str(path),
                detail=str(detail),
            )
        return None
    result = response.get("result")
    return result if isinstance(result, dict) else None


def asr_running():
    return (
        worker_request(asr_socket(), {"operation": "status"}, timeout=3, quiet=True)
        is not None
    )


WARM_RETRY_SECONDS = 30
WARM_FAILURE = "warm-failed.json"


def warm_speech_soon():
    """Prewarm or recover TTS without waiting for the worker in the audio path."""
    lock = None
    try:
        path = worker_state.directory(create=True)
        lock = worker_state.try_lock(path)
        if lock is None:
            return
        at = worker_state.read(path, WARM_FAILURE).get("at")
        now = time.monotonic()
        if type(at) in (int, float) and now - WARM_RETRY_SECONDS < at <= now:
            return
        # Reserve before starting a thread. Even a helper killed mid-start or
        # unable to create a thread leaves subsequent helpers a cooldown.
        worker_state.write(path, WARM_FAILURE, {"at": now})

        def run(owned_lock):
            result = {}
            try:
                result = start_worker("tts")
            except Exception as error:  # a broken stack must not end speech
                result = {"error": f"{type(error).__name__}: {error}"}
            try:
                if result.get("ok"):
                    (path / WARM_FAILURE).unlink(missing_ok=True)
                else:
                    # Before unlocking, count the cooldown from failure, not
                    # from the beginning of a potentially slow launch.
                    worker_state.write(path, WARM_FAILURE, {"at": time.monotonic()})
                log_event(
                    "info" if result.get("ok") else "warning",
                    "warm speech worker",
                    state=result.get("state"),
                    error=result.get("error"),
                )
            except OSError as error:
                log_event(
                    "warning",
                    "could not update speech recovery state",
                    detail=str(error),
                )
            finally:
                os.close(owned_lock)

        thread = threading.Thread(
            target=run, args=(lock,), daemon=True, name="tui-voice-warm-speech"
        )
        thread.start()
        lock = None  # the thread now owns the lock
        return thread
    except (OSError, RuntimeError) as error:
        # Unsafe/unwritable state cannot enforce a shared cooldown. Skip
        # automatic recovery rather than trying to launch on every phrase.
        log_event(
            "warning", "could not start automatic speech recovery", detail=str(error)
        )
    finally:
        if lock is not None:
            os.close(lock)


class ModelLoader:
    """Brings the warm ASR worker up while the microphone is already recording.

    Capture never waits for it: audio is buffered and decoded once the model is
    in memory. The events let the UI say so instead of leaving the user talking
    into silence. After an idle unload this runs again on the next dictation.
    """

    RETRY_AFTER = 60.0

    def __init__(self, emit):
        self.emit = emit
        self.lock = threading.Lock()
        self.failed_at = None

    def ensure(self):
        """True when the warm worker is answering; loads it first when it is not."""
        with self.lock:
            if asr_running():
                self.failed_at = None
                return True
            if (
                self.failed_at is not None
                and time.monotonic() - self.failed_at < self.RETRY_AFTER
            ):
                return False
            self.emit({"event": "model", "state": "loading"})
            began = time.monotonic()
            try:
                result = start_worker("asr")
            except Exception as error:  # a broken stack must not end the dictation
                result = {"ok": False, "error": f"{type(error).__name__}: {error}"}
            loaded = bool(result.get("ok")) and asr_running()
            seconds = round(time.monotonic() - began, 1)
            if loaded:
                self.failed_at = None
                self.emit({"event": "model", "state": "ready", "seconds": seconds})
            else:
                self.failed_at = time.monotonic()
                self.emit(
                    {
                        "event": "model",
                        "state": "failed",
                        "seconds": seconds,
                        "error": str(result.get("error") or "the worker did not start")[
                            :300
                        ],
                    }
                )
            log_event(
                "info" if loaded else "warning",
                "voice model load",
                loaded=loaded,
                seconds=seconds,
                error=result.get("error"),
            )
            return loaded


def warm_transcribe(encoded, cancel_event=None, required=False):
    result = worker_request(
        asr_socket(),
        {"operation": "transcribe", "wav": encoded},
        timeout=30 if required else 120,
        cancel_event=cancel_event,
        required=required,
        worker_kind="ASR",
    )
    if (
        result is None
        or not isinstance(result.get("text"), str)
        or not isinstance(result.get("confidence"), (int, float))
        or not isinstance(result.get("engine"), str)
        or result.get("raw_audio_retained") is not False
    ):
        if required:
            raise RuntimeError("Required ASR worker returned a malformed transcript")
        return None
    return result


def warm_speak(text, voice_id):
    required = requested_provider() != CPU_PROVIDER
    result = worker_request(
        tts_socket(),
        {"operation": "speak", "text": text, "voice": voice_id},
        required=required,
    )
    if result is None or not isinstance(result.get("wav"), str):
        if required:
            raise RuntimeError(
                "Required TTS worker returned no audio; CPU fallback is disabled"
            )
        return None
    validate_backend(result)
    return result


def warm_status():
    status = {"asr": None, "tts": None}
    for kind, path in (("asr", asr_socket()), ("tts", tts_socket())):
        status[kind] = worker_request(
            path, {"operation": "status"}, timeout=3, quiet=True
        )
    return status


@contextmanager
def warm_lock(kind="tts"):
    """Serialize starts of one worker kind so concurrent reloads cannot race sockets.

    One lock per kind: the speaker's start (up to 45 s on CPU, minutes on a GPU
    path) must never hold up the microphone's (Reviewer round 2, 2026-12-06).
    """
    directory = tts_socket().parent
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    path = directory / f"warm-{kind}.lock"
    handle = open(path, "a+")
    try:
        os.chmod(path, 0o600)
        fcntl.flock(handle, fcntl.LOCK_EX)
        yield
    finally:
        fcntl.flock(handle, fcntl.LOCK_UN)
        handle.close()


MAX_IDLE_SECONDS = 7 * 24 * 3600


def set_idle(seconds):
    """Save and apply a new idle-unload limit to running workers.

    Workers that predate the `set_idle` operation are stopped instead; they come
    back with the new limit the next time they are needed. 0 means never unload.
    """
    seconds = max(0, min(int(seconds), MAX_IDLE_SECONDS))
    try:
        settings_path = worker_state.directory(create=True)
        worker_state.write(
            settings_path,
            "idle.json",
            {"seconds": seconds, "revision": os.urandom(8).hex()},
        )
    except (OSError, RuntimeError) as error:
        return {
            "ok": False,
            "error": f"Could not save the voice idle limit: {error}",
            "idle_seconds": seconds,
            "idle_saved": False,
            "applied": {},
        }
    applied = {}
    for kind in ("asr", "tts"):
        path = asr_socket() if kind == "asr" else tts_socket()
        try:
            with worker_state.idle_lock(settings_path, kind):
                # A concurrent settings command may have saved a newer choice.
                # Read under the per-worker update lock before applying.
                selection = _idle_record(settings_path)
                if selection is None:
                    applied[kind] = "could not be updated"
                elif (
                    worker_request(path, {"operation": "status"}, timeout=3, quiet=True)
                    is None
                ):
                    applied[kind] = "not running"
                elif _apply_worker_idle(path, selection[0]):
                    applied[kind] = "updated"
                else:
                    stopped = stop_worker(kind)
                    applied[kind] = (
                        "restarts on next use"
                        if stopped.get("ok")
                        else "could not be updated"
                    )
        except OSError:
            applied[kind] = "could not be updated"
    result = {
        "ok": "could not be updated" not in applied.values(),
        "idle_seconds": seconds,
        "idle_saved": True,
        "applied": applied,
    }
    if not result["ok"]:
        result["error"] = (
            "The voice idle limit was saved, but a running worker could not be updated."
        )
    return result


def _apply_worker_idle(path, seconds):
    return (
        worker_request(
            path, {"operation": "set_idle", "seconds": seconds}, timeout=5, quiet=True
        )
        is not None
    )


def _idle_record(path):
    record = worker_state.read(path, "idle.json")
    seconds = record.get("seconds")
    if type(seconds) is int and 0 <= seconds <= MAX_IDLE_SECONDS:
        return seconds, record.get("revision")
    return None


def _remembered_idle_record():
    try:
        return _idle_record(worker_state.directory())
    except (OSError, RuntimeError):
        return None


def remembered_idle(default):
    record = _remembered_idle_record()
    return default if record is None else record[0]


def _apply_idle_changed_during_start(kind, path, started_with, initial_record):
    latest = _remembered_idle_record()
    if latest is None or latest == initial_record:
        return True
    try:
        settings_path = worker_state.directory()
        with worker_state.idle_lock(settings_path, kind):
            # While the endpoint was absent, a settings command could not
            # change it. Now it's ready; reconcile with the latest record.
            latest = _idle_record(settings_path)
            return latest is not None and (
                latest[0] == started_with or _apply_worker_idle(path, latest[0])
            )
    except (OSError, RuntimeError):
        return False


def start_worker(kind, idle_seconds=None):
    with warm_lock(kind):
        path = asr_socket() if kind == "asr" else tts_socket()
        status = worker_request(path, {"operation": "status"}, timeout=3, quiet=True)
        if status is not None:
            if kind == "tts":
                try:
                    validate_backend(status)
                except (RuntimeError, ValueError) as error:
                    return {"ok": False, "error": str(error)}
            return {"ok": True, "state": "already running", "socket": str(path)}
        python = ASR_PYTHON if kind == "asr" else TTS_PYTHON
        script = ASR_WORKER if kind == "asr" else TTS_WORKER
        if not python.is_file():
            log_event("error", f"missing {kind} worker Python", path=str(python))
            return {
                "ok": False,
                "error": f"Missing {kind} worker Python: {python}. "
                f"Set it in {voice_config.config_path()} or the "
                f"TUI_VOICE_{kind.upper()}_PYTHON variable.",
            }
        if not script.is_file():
            log_event("error", f"missing {kind} worker script", path=str(script))
            return {
                "ok": False,
                "error": f"Missing {kind} worker script: {script}. "
                f'Point "voice" in {voice_config.config_path()} or '
                "TUI_VOICE_VOICE_DIR at your speech stack.",
            }
        initial_idle = _remembered_idle_record()
        idle = (
            _env_seconds(
                "TUI_VOICE_WARM_IDLE",
                WARM_IDLE if initial_idle is None else initial_idle[0],
            )
            if idle_seconds is None
            else max(0, int(idle_seconds))
        )
        threads = ASR_THREADS if kind == "asr" else TTS_THREADS
        threads = max(1, min(threads, 8 if kind == "asr" else 24))
        command = [
            str(python),
            str(script),
            "--start",
            "--socket",
            str(path),
            "--idle-seconds",
            str(idle),
            "--threads",
            str(threads),
        ]
        try:
            timeout = startup_timeout() + 15 if kind == "tts" else 45
            completed = run_worker_launcher(
                command,
                capture_output=True,
                text=True,
                timeout=timeout,
                **host_platform.hidden_subprocess_kwargs(),
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            log_event("error", f"{kind} worker start failed", detail=str(error))
            return {"ok": False, "error": f"{kind} worker start failed: {error}"}
        if completed.returncode != 0:
            detail = (completed.stderr or completed.stdout or "").strip()[-400:]
            log_event("error", f"{kind} worker start failed", detail=detail)
            return {"ok": False, "error": f"{kind} worker start failed: {detail}"}
        status = worker_request(path, {"operation": "status"}, timeout=3, quiet=True)
        running = status is not None
        if running and kind == "tts":
            try:
                validate_backend(status)
            except (RuntimeError, ValueError) as error:
                log_event(
                    "error", "TTS worker failed readiness validation", detail=str(error)
                )
                return {"ok": False, "error": str(error), "socket": str(path)}
        if not running:
            log_event(
                "error", f"{kind} worker did not answer after start", socket=str(path)
            )
        elif not _apply_idle_changed_during_start(kind, path, idle, initial_idle):
            error = f"The {kind} worker started but could not apply the new idle limit."
            log_event("error", error)
            return {"ok": False, "error": error, "socket": str(path)}
        return {
            "ok": running,
            "state": "started" if running else "not running",
            "socket": str(path),
            "output": (completed.stdout or "").strip()[-200:],
        }


def stop_worker(kind):
    path = asr_socket() if kind == "asr" else tts_socket()
    # A missing worker is the normal outcome of stopping an idle service; it is
    # not a fallback warning and should not be logged as one.
    result = worker_request(path, {"operation": "shutdown"}, timeout=5, quiet=True)
    if result is None:
        # Distinguish an idle-exited worker from one that is still answering but
        # rejected shutdown.
        alive = worker_request(path, {"operation": "status"}, timeout=1, quiet=True)
        if alive is not None:
            return {
                "ok": False,
                "stopping": False,
                "state": "stop rejected",
                "socket": str(path),
            }
        return {
            "ok": True,
            "stopping": False,
            "state": "not running",
            "socket": str(path),
        }
    stopped = True
    for _ in range(50):
        time.sleep(0.1)
        if (
            worker_request(path, {"operation": "status"}, timeout=0.3, quiet=True)
            is None
        ):
            break
    else:
        stopped = False
    return {"ok": stopped, "stopping": stopped, "socket": str(path)}


def _encode_wav(payload, channels, width, rate):
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setnchannels(channels)
        wav.setsampwidth(width)
        wav.setframerate(rate)
        wav.writeframes(payload)
    return base64.b64encode(buffer.getvalue()).decode("ascii")


def _quietest_cut(raw, channels, width, rate, start_frame, end_frame):
    """Pick a low-energy point near the end so a chunk does not split a word."""
    if width != 2 or channels not in (1, 2):
        return end_frame
    frame_size = width * channels
    window = max(1, int(0.04 * rate))
    step = max(1, int(0.02 * rate))
    position = max(start_frame, end_frame - int(5 * rate))
    best = end_frame
    best_level = None
    while position + window <= end_frame:
        offset = position * frame_size
        samples = struct.unpack(
            "<%dh" % (window * channels), raw[offset : offset + window * frame_size]
        )
        level = sum(sample * sample for sample in samples) / len(samples)
        if best_level is None or level < best_level:
            best_level = level
            best = position + window
        position += step
    if best_level is None or best < start_frame + int(0.5 * rate):
        return end_frame
    return best


def wav_chunks(path, limit=ASR_CHUNK_SECONDS):
    """Split a long recording into ASR-sized WAV chunks under the 32 s budget."""
    with wave.open(str(path), "rb") as wav:
        channels = wav.getnchannels()
        width = wav.getsampwidth()
        rate = wav.getframerate()
        frames = wav.getnframes()
        duration = frames / float(rate) if rate else 0.0
        raw = wav.readframes(frames)
    if duration <= limit:
        yield base64.b64encode(path.read_bytes()).decode("ascii"), duration
        return
    frame_size = max(1, channels * width)
    block = max(1, int(limit * rate))
    position = 0
    while position < frames:
        end = min(frames, position + block)
        if end < frames:
            end = _quietest_cut(raw, channels, width, rate, position, end)
            if end <= position:
                end = min(frames, position + block)
        payload = raw[position * frame_size : end * frame_size]
        if payload:
            yield (
                _encode_wav(payload, channels, width, rate),
                (end - position) / float(rate),
            )
        position = end


def transcribe(path):
    path = Path(path)
    if not path.is_file() or path.stat().st_size <= 44:
        fail("The recording is missing or empty", path=str(path))
    temporary = path.parent == scratch_dir()
    started = time.monotonic()
    try:
        try:
            parts = list(wav_chunks(path))
        except (wave.Error, OSError) as error:
            fail("Could not read the recording: " + str(error), path=str(path))
        texts = []
        confidences = []
        engine = ""
        warm_chunks = 0
        for index, (encoded, duration) in enumerate(parts):
            try:
                result = warm_transcribe(encoded)
                if result is not None:
                    warm_chunks += 1
                else:
                    result = cold_voice().transcribe(encoded)
                if not result:
                    raise ValueError("Local dictation returned no usable result")
            except Exception:
                log_event(
                    "error",
                    "transcription chunk failed",
                    path=str(path),
                    chunk=index + 1,
                    chunks=len(parts),
                    seconds=round(duration, 2),
                    detail=traceback.format_exc()[-3000:],
                )
                raise
            text = str(result.get("text") or "").strip()
            if text:
                texts.append(text)
            confidence = result.get("confidence")
            if isinstance(confidence, (int, float)) and confidence > 0:
                confidences.append(float(confidence))
            engine = engine or str(result.get("engine") or "local ASR")
        merged = {
            "text": " ".join(texts),
            "confidence": round(sum(confidences) / len(confidences), 4)
            if confidences
            else 0,
            "confidence_kind": "Whisper mean word probability; heuristic, not calibrated accuracy",
            "engine": engine or "local ASR",
            "raw_audio_retained": False,
        }
        log_event(
            "info",
            "transcribed",
            path=str(path),
            chunks=len(parts),
            warm_chunks=warm_chunks,
            seconds=round(sum(duration for _, duration in parts), 2),
            elapsed=round(time.monotonic() - started, 2),
            characters=len(merged["text"]),
        )
        if len(parts) > 1:
            merged["chunks"] = len(parts)
        return {"ok": True, **merged}
    except SystemExit:
        raise
    except StackNotReady as error:
        fail(error)
    except Exception as error:
        fail(
            "Local transcription failed: " + str(error),
            detail=traceback.format_exc()[-4000:],
        )
    finally:
        if temporary:
            try:
                path.unlink()
            except OSError:
                pass


def play(path, seconds=None):
    if audio_backend.native_playback():
        try:
            return audio_backend.play_native(path, lambda: _stop_requested)
        except (audio_backend.AudioBackendError, RuntimeError) as error:
            fail("Windows playback failed: " + str(error))
    windows_path = (
        to_windows(path) if audio_backend.PLATFORM == audio_backend.WSL2 else None
    )
    try:
        command = audio_backend.playback_command(path, windows_path=windows_path)
    except audio_backend.AudioBackendError as error:
        fail(str(error))
    label = "Windows" if audio_backend.PLATFORM == audio_backend.WSL2 else "Local"
    try:
        # A blocking player needs time for long, valid audio plus startup.
        limit = max(60, math.ceil(seconds) + 10) if seconds else 60
        code, out, err = run(command, timeout=limit)
    except OSError as error:
        fail(label + " playback failed: " + str(error))
    if code != 0:
        fail(label + " playback failed: " + (err.strip() or out.strip()))
    return True
    result = {"ok": True, "path": str(path)}
    if windows_path:
        result["windows_path"] = windows_path
    return result


def sanitize_text(text):
    """Drop unpaired surrogates from terminal or model text before TTS.

    A decoded byte can surface as a lone surrogate; kokoro's phonemizer then
    raises UnicodeEncodeError and the whole reply goes unspoken.
    """
    return str(text or "").encode("utf-8", "ignore").decode("utf-8")


def chunks(text, limit=420):
    text = sanitize_text(text)
    clean = re.sub(r"```.*?```", " ", text, flags=re.S)
    clean = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", clean)
    clean = re.sub(r"https?://\S+", "", clean)
    clean = re.sub(r"[*_`#>]", " ", clean)
    clean = " ".join(clean.split())
    result = []
    while clean:
        if len(result) >= MAX_SPEECH_CHUNKS:
            raise ValueError("Reply is too long to read aloud")
        if len(clean) <= limit:
            result.append(clean)
            break
        cut = max(
            clean.rfind(". ", 0, limit),
            clean.rfind("? ", 0, limit),
            clean.rfind("! ", 0, limit),
        )
        cut = cut + 1 if cut >= limit // 2 else clean.rfind(" ", 0, limit)
        if cut <= 0:
            cut = limit
        result.append(clean[:cut].strip())
        clean = clean[cut:].strip()
    return [chunk for chunk in result if chunk]


def speech_parts(text):
    if isinstance(text, list):
        if (
            not 2 <= len(text) <= MAX_LIVE_BATCH_CHARS
            or any(not isinstance(phrase, str) or not phrase.strip() for phrase in text)
            or sum(map(len, text)) + len(text) - 1 > MAX_LIVE_BATCH_CHARS
        ):
            fail("Local speech could not read the Live sentence batch.")
        # Desktop already settled each sentence boundary. Keeping it here
        # avoids waiting for an entire paragraph of audio before starting it.
        return [part for phrase in text for part in chunks(phrase)]
    text = sanitize_text(text).strip()
    if not text:
        fail("Nothing to speak")
    return chunks(text)


def say(text, voice_id="heart", should_play=True, start_chunk=0, progress_file=None):
    global _stop_requested, _stop_at
    parts = speech_parts(text)
    if not parts:
        fail("Nothing to speak after removing markup")
    _stop_requested = False
    _stop_at = 0.0
    if requested_provider() != CPU_PROVIDER:
        if host_platform.is_windows():
            fail(
                "TUI_VOICE_TTS_PROVIDER=migraphx is not supported on Windows; "
                "unset it to use the CPU default (TUI_VOICE_TTS_PROVIDER=cpu)"
            )
        # Wait for background GPU prewarming (or restore an idle-exited worker)
        # before requesting audio. Never silently switch an explicit GPU request
        # to the cold CPU service.
        started = start_worker("tts")
        if not started["ok"]:
            fail(started.get("error", "TTS worker stopped before becoming ready"))
    engine = None
    warmed = 0
    engines = set()
    providers = set()
    backends = {}
    gpu_verified = requested_provider() != CPU_PROVIDER
    spoken = 0
    start_chunk = max(0, int(start_chunk or 0))
    if start_chunk >= len(parts):
        fail("No speech remains after the last played chunk")
    directory = scratch_dir()
    # A helper killed before its finally block cannot delete its last chunk;
    # old files are never another live job's audio.
    try:
        cutoff = time.time() - 600
        for stale in directory.glob("tui-voice-reply-*.wav"):
            if stale.stat().st_mtime < cutoff:
                stale.unlink()
    except OSError:
        pass
    engine_lock = threading.Lock()

    def synthesize(chunk):
        nonlocal engine
        result = warm_speak(chunk, voice_id)
        if result is not None:
            return result, True
        # The worker is gone (idle-unloaded, or not up yet): this phrase uses the
        # cold path, the next one should not. No audio is wanted: nothing to warm.
        if should_play:
            warm_speech_soon()
        with engine_lock:
            if engine is None:
                engine = voice()
        return engine.speak(chunk, voice_id), False

    prefetch = None

    def start_prefetch(index, chunk):
        slot = {
            "index": index,
            "done": threading.Event(),
            "result": None,
            "warmed": False,
            "error": None,
        }

        def run():
            try:
                slot["result"], slot["warmed"] = synthesize(chunk)
            except BaseException as error:
                slot["error"] = error
            finally:
                slot["done"].set()

        threading.Thread(target=run, daemon=True).start()
        return slot

    control = None
    stopped = False
    stop_ms = None
    if should_play and host_platform.is_windows():
        # Per-process name: a Live phrase and a read-aloud reply can be spoken
        # by two say helpers at once, and a fixed name let one overwrite or
        # unlink the other's stop descriptor.
        control = _StopChannel(f"say.{os.getpid()}.ctl")
        try:
            control.start()
            # The TUI needs the endpoint before it can mute the player, so it
            # arrives as an event rather than waiting for the final result.
            print(
                json.dumps({"event": "speaking", "control": control.endpoint}),
                flush=True,
            )
        except (OSError, RuntimeError):
            control = None
            log_event("warning", "could not open the read-aloud stop channel")

    try:
        for index, chunk in enumerate(parts):
            if index < start_chunk:
                continue
            if _stop_requested:
                stopped = True
                break
            if progress_file:
                try:
                    progress_path = Path(progress_file)
                    progress_path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
                    progress_path.write_text(
                        json.dumps({"chunk": index, "chunks": len(parts)})
                    )
                except OSError:
                    pass
            if prefetch is not None and prefetch["index"] == index:
                prefetch["done"].wait()
                if prefetch["error"] is not None:
                    raise prefetch["error"]
                result = prefetch["result"]
                was_warm = prefetch["warmed"]
                prefetch = None
            else:
                result, was_warm = synthesize(chunk)
            if was_warm:
                warmed += 1
            if result.get("engine"):
                engines.add(result["engine"])
            providers.update(result.get("providers", []))
            gpu_verified = gpu_verified and result.get("gpu_execution_verified") is True
            if result.get("session_id"):
                backends[result["session_id"]] = {
                    key: result[key]
                    for key in (
                        "session_id",
                        "requested_provider",
                        "model",
                        "model_sha256",
                        "providers",
                        "gpu_execution_verified",
                        "execution_profile",
                    )
                    if key in result
                }
            # Synthesize the next chunk while this one plays. The worker still
            # serializes inference; playback is a separate process.
            if index + 1 < len(parts):
                prefetch = start_prefetch(index + 1, parts[index + 1])
            if _stop_requested:
                # A stop that arrived while this chunk was synthesizing must not
                # start new audio.
                stopped = True
                break
            data = base64.b64decode(result["wav"])
            spoken += 1
            path = directory / (
                "tui-voice-reply-" + str(os.getpid()) + "-" + str(index) + ".wav"
            )
            try:
                path.write_bytes(data)
                if not should_play:
                    continue
                if _stop_requested:
                    stopped = True
                    break
                seconds = audio_backend._wav_seconds(data)
                if seconds is not None and seconds > MAX_PLAYBACK_CHUNK_SECONDS:
                    fail("Local speech chunk exceeds the five-minute playback limit.")
                event = {"event": "playing", "chunk": index}
                if seconds is not None:
                    event["seconds"] = seconds
                print(json.dumps(event), flush=True)
                if play(path, seconds) is False:
                    stopped = True
                    if _stop_at:
                        stop_ms = round((time.monotonic() - _stop_at) * 1000, 1)
                        print(
                            json.dumps({"event": "purged", "ms": stop_ms}), flush=True
                        )
                    break
                # Rearm the base bound for the next synthesis or terminal event.
                print(json.dumps({"event": "played", "chunk": index}), flush=True)
            finally:
                # Also covers playback/SystemExit failures: no private audio is
                # left behind in the Windows temp directory.
                try:
                    path.unlink()
                except OSError:
                    pass
    except Exception as error:
        fail("Local speech failed: " + str(error), traceback=traceback.format_exc())
    finally:
        if control is not None:
            control.close()
    return {
        "ok": True,
        "voice": voice_id,
        "chunks": spoken,
        "played": bool(should_play),
        "stopped": stopped,
        "stop_ms": stop_ms,
        "start": start_chunk,
        "total": len(parts),
        "warm_chunks": warmed,
        "engines": sorted(engines),
        "providers": sorted(providers),
        "gpu_execution_verified": bool(spoken and gpu_verified),
        "backends": list(backends.values()),
    }


def build_parser():
    """The command-line parser (shared by main() and the re-exec launcher)."""
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("devices")
    capture = sub.add_parser("record")
    capture.add_argument("--seconds", type=int, default=60)
    capture.add_argument("--out")
    capture.add_argument("--mic")
    capture.add_argument("--silence", type=float, default=1.5)
    capture.add_argument("--threshold", type=float, default=-35)
    capture.add_argument("--gain", type=float, default=0)

    live = sub.add_parser("dictate", help="stream local dictation as JSON lines")
    live.add_argument("--mic")
    live.add_argument("--threshold", type=float, default=-35)
    live.add_argument("--gain", type=float, default=0)

    conversation = sub.add_parser(
        "listen", help="continuous local voice conversation as JSON lines"
    )
    conversation.add_argument("--mic")
    conversation.add_argument("--threshold", type=float, default=-35)
    conversation.add_argument("--gain", type=float, default=0)
    conversation.add_argument(
        "--silence",
        type=float,
        default=0.8,
        help="end-of-turn silence in seconds (0.2..5; default 0.8)",
    )
    conversation.add_argument(
        "--partials",
        action="store_true",
        help="also report the words so far, phrase by phrase, as `partial` events",
    )
    conversation.add_argument(
        "--fast-preview",
        action="store_true",
        help="commit shorter chunks and report `partial` events (Desktop Live)",
    )

    transcribe_parser = sub.add_parser("transcribe")
    transcribe_parser.add_argument("--wav", required=True)

    play_parser = sub.add_parser("play")
    play_parser.add_argument("--wav", required=True)

    say_parser = sub.add_parser("say")
    say_parser.add_argument("--text")
    stdin_kind = say_parser.add_mutually_exclusive_group()
    stdin_kind.add_argument(
        "--stdin",
        action="store_true",
        help="read the reply from stdin instead of --text (long replies exceed the Windows command line limit)",
    )
    stdin_kind.add_argument(
        "--stdin-phrases",
        action="store_true",
        help="read Desktop Live's bounded JSON array of settled sentences from stdin",
    )
    say_parser.add_argument("--voice", default="heart")
    say_parser.add_argument("--no-play", action="store_true")
    say_parser.add_argument("--start-chunk", type=int, default=0)
    say_parser.add_argument("--progress-file")

    doctor = sub.add_parser("doctor", help="check or install OS audio dependencies")
    doctor.add_argument(
        "--install",
        action="store_true",
        help="install missing packages for the detected distribution",
    )
    doctor.add_argument(
        "--all", action="store_true", help="also install optional helpers"
    )

    clone = sub.add_parser("clone", help="record, import and manage cloned voices")
    clone_sub = clone.add_subparsers(dest="clone_command", required=True)
    clone_sub.add_parser("list")
    clone_sub.add_parser("setup")
    clone_record_parser = clone_sub.add_parser("record")
    clone_record_parser.add_argument("--name", required=True)
    clone_record_parser.add_argument("--seconds", type=int, default=20)
    clone_record_parser.add_argument("--mic")
    clone_import_parser = clone_sub.add_parser("import")
    clone_import_parser.add_argument("--name", required=True)
    clone_import_parser.add_argument("--wav", required=True)
    clone_remove_parser = clone_sub.add_parser("remove")
    clone_remove_parser.add_argument("--id", required=True)

    warm_parser = sub.add_parser("warm", help="manage persistent warm ASR/TTS workers")
    warm_parser.add_argument("--start", action="store_true")
    warm_parser.add_argument("--stop", action="store_true")
    warm_parser.add_argument("--status", action="store_true")
    warm_parser.add_argument("--restart", action="store_true")
    warm_parser.add_argument("--kind", choices=("asr", "tts", "both"), default="both")
    warm_parser.add_argument("--idle-seconds", type=int)
    warm_parser.add_argument(
        "--set-idle",
        type=int,
        metavar="SECONDS",
        help="change the idle-unload limit of running workers (0 = never)",
    )

    return parser


def main():
    args = build_parser().parse_args()
    if args.command == "doctor":
        if args.install:
            report = platform_deps.ensure(
                install_missing=True, include_optional=args.all
            )
        else:
            report = platform_deps.check()
        report["speech"] = setup_stack.status()
        output(report, 0 if report.get("ok") else 1)

    if args.command == "warm":
        kinds = ("asr", "tts") if args.kind == "both" else (args.kind,)
        if args.set_idle is not None:
            result = set_idle(args.set_idle)
            output(result, 0 if result["ok"] else 1)
        if args.status:
            output({"ok": True, "workers": warm_status()})
        if args.stop or args.restart:
            stopped = {kind: stop_worker(kind) for kind in kinds}
            if args.stop:
                result = {
                    "ok": all(item["ok"] for item in stopped.values()),
                    "stopped": stopped,
                }
                output(result, 0 if result["ok"] else 1)
            if not all(item["ok"] for item in stopped.values()):
                result = {
                    "ok": False,
                    "stopped": stopped,
                    "error": "A worker did not stop; refusing to report a clean restart",
                }
                output(result, 1)
            time.sleep(0.2)
        started = {kind: start_worker(kind, args.idle_seconds) for kind in kinds}
        result = {
            "ok": all(item["ok"] for item in started.values()),
            "started": started,
        }
        output(result, 0 if result["ok"] else 1)
    if args.command == "devices":
        names = devices()
        selected, _ = choose_mic()
        output({"ok": True, "devices": names, "selected": selected})
    elif args.command == "record":
        output(
            record(
                args.seconds,
                args.out,
                args.mic,
                args.silence,
                args.threshold,
                args.gain,
            )
        )
    elif args.command == "transcribe":
        output(transcribe(args.wav))
    elif args.command == "dictate":
        output(dictate(args.mic, args.threshold, args.gain))
    elif args.command == "listen":
        output(
            listen(
                args.mic,
                args.threshold,
                args.gain,
                args.silence,
                partials=args.partials,
                fast_preview=args.fast_preview,
            )
        )
    elif args.command == "play":
        output(play(args.wav))
    elif args.command == "clone":
        if args.clone_command == "list":
            clone_list()
        elif args.clone_command == "setup":
            clone_setup()
        elif args.clone_command == "record":
            clone_record(args.name, args.seconds, args.mic)
        elif args.clone_command == "import":
            clone_import(args.name, args.wav)
        elif args.clone_command == "remove":
            clone_remove(args.id)
    elif args.command == "say":
        if args.stdin_phrases:
            budget = MAX_LIVE_BATCH_CHARS * 8  # allow JSON escapes and delimiters
            raw = sys.stdin.read(budget + 1)
            if len(raw) > budget:
                fail("Local speech could not read the Live sentence batch.")
            try:
                text = json.loads(raw)
            except (ValueError, RecursionError):
                fail("Local speech could not read the Live sentence batch.")
            if not isinstance(text, list):
                fail("Local speech could not read the Live sentence batch.")
        else:
            text = sys.stdin.read() if args.stdin else args.text
            if not text:
                fail("Nothing to speak")
        output(
            say(
                text,
                args.voice,
                not args.no_play,
                args.start_chunk,
                args.progress_file,
            )
        )


if __name__ == "__main__":
    # Only the real command line may switch interpreters; tests call main() directly.
    reexec_into_stack(
        next((word for word in sys.argv[1:] if not word.startswith("-")), "")
    )
    try:
        main()
    except SystemExit:
        raise
    except Exception as error:
        log_event(
            "error", "voice helper crashed", detail=traceback.format_exc()[-4000:]
        )
        fail(error)
