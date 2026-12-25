"""Opt-in local model check. No microphone, speaker, worker start or saved WAV."""

import base64
from contextlib import nullcontext, redirect_stdout
import io
import json
from pathlib import Path
import re
import sys
import os
import struct
import subprocess
from unittest.mock import patch
import wave

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import voice_helper as helper


def main():
    # Select only the existing cold fallback. Never substitute either model.
    pipe = io.StringIO()
    with (
        patch.object(helper, "warm_speak", return_value=None),
        patch.object(helper, "warm_speech_soon"),
        patch.object(helper, "play", side_effect=AssertionError),
        patch.object(helper, "scratch_dir", side_effect=AssertionError),
        redirect_stdout(pipe),
    ):
        result = helper.say(
            "Please tell me about the weather tomorrow."
            if "--second-utterance" in sys.argv
            else "The quick brown fox jumps over the lazy dog.",
            browser_audio=True,
        )
    if result["played"] or result["chunks"] != 1:
        raise RuntimeError("Unexpected local playback or chunk count")
    audio = bytearray()
    for line in pipe.getvalue().splitlines():
        event = json.loads(line)
        if event["event"] != "audio" or event["offset"] != len(audio):
            raise RuntimeError("Unexpected browser audio sequence")
        audio.extend(base64.b64decode(event["wav"], validate=True))
    with wave.open(io.BytesIO(audio), "rb") as wav:
        if (wav.getnchannels(), wav.getsampwidth()) != (1, 2):
            raise RuntimeError("Expected mono PCM16 synthesis")
        rate = wav.getframerate()
        samples = wav.readframes(wav.getnframes())
    # Fixture conversion only; the browser handles its own capture rate.
    pcm = bytearray()
    for i in range((len(samples) // 2) * 16000 // rate):
        pos = 2 * (i * rate // 16000)
        pcm.extend(samples[pos : pos + 2])
    if "--stream-source" in sys.argv:
        sys.stdout.buffer.write(pcm)
        return
    live = "--live-events" in sys.argv
    if live:
        if not {"--provider-transcript", "--bridge"}.issubset(sys.argv):
            raise ValueError("Live fixture requires packaged provider mode")
        pcm.extend(bytes(64000))  # two seconds at 16 kHz mono PCM16
    source = io.BytesIO()
    for pos in range(0, len(pcm), 960):
        block = pcm[pos : pos + 960]
        source.write(len(block).to_bytes(2, "big"))
        source.write(block)
    source.write(b"\0\0")
    source.seek(0)
    if "--bridge" in sys.argv:
        target = (
            Path(os.environ["VOICE_TEST_RELEASE"])
            if "--provider-transcript" in sys.argv
            else Path(os.environ["CARGO_TARGET_DIR"]) / "release"
        )
        bridge = target / (
            "tui-voice-bridge.exe" if os.name == "nt" else "tui-voice-bridge"
        )
        wire = bytearray()
        for sequence, pos in enumerate(range(0, len(pcm), 960)):
            block = pcm[pos : pos + 960]
            wire.extend(
                struct.pack(">HBQQQH", 27 + len(block), 1, 7, 8, sequence, len(block))
            )
            wire.extend(block)
        wire.extend(b"\0\0")
        received = subprocess.run(
            [bridge, "7", "8"],
            input=wire,
            stdout=subprocess.PIPE,
            check=True,
            timeout=30,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ).stdout
        if received != source.getvalue():
            raise RuntimeError("Bridge changed framed PCM")
        print(f"Release bridge preserved {len(pcm)} PCM bytes and explicit drain")
        source = io.BytesIO(received)
    events = []
    with (
        patch.object(helper, "warm_speech_soon"),
        patch.object(helper.ModelLoader, "ensure", return_value=live),
        patch.object(
            helper,
            "warm_transcribe",
            side_effect=lambda encoded, **kw: helper.cold_voice().transcribe(encoded),
        )
        if live
        else nullcontext(),
        patch.object(helper, "choose_mic", side_effect=AssertionError),
        patch.object(helper, "start_recorder", side_effect=AssertionError),
    ):
        draft = helper._dictate(
            browser_input=source, conversation=live, emit=events.append
        )
    if live:
        capture = [
            e
            for e in events
            if e["event"] in ("speech_start", "speech_end", "partial", "turn")
        ]
        if (
            [e["event"] for e in capture] != ["speech_start", "speech_end", "turn"]
            or capture[1]["reason"] != "silence"
            or any(e["turn_id"] != 1 for e in capture)
            or draft["turns"] != 1
            or draft["raw_audio_retained"] is not False
        ):
            raise RuntimeError("Expected exactly one silence-ended Live turn")
        draft = capture[-1]
    words = re.findall("[a-z]+", draft["text"].lower())
    if words != "the quick brown fox jumps over the lazy dog".split():
        raise RuntimeError("Recognized text did not match the synthetic phrase")
    if "--provider-transcript" in sys.argv:
        if "--bridge" not in sys.argv:
            raise RuntimeError("Provider fixture requires the release bridge")
        print(
            json.dumps(
                {
                    "transcript": draft["text"],
                    "pcmBytes": len(pcm),
                    "events": capture if live else [],
                }
            )
        )
        return
    print(
        f"Cold local round trip: {rate} Hz WAV, {len(words)} words matched, no device I/O"
    )


if __name__ == "__main__":
    main()
