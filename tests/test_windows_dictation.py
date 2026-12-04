"""Windows dictation stop channel; POSIX keeps its SIGUSR1 path."""

import json
import os
from pathlib import Path
import socket
import sys
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import voice_helper as helper
import worker_transport


class StartingEventTests(unittest.TestCase):
    def test_starting_event_carries_the_windows_control_endpoint(self):
        class Channel:
            endpoint = "C:/runtime/tui-voice/dictate.ctl"

        class Loader:
            def __init__(self, emit):
                pass

            def ensure(self):
                pass

        events = []
        with (
            patch.object(helper, "ModelLoader", Loader),
            patch.object(helper, "choose_mic", side_effect=RuntimeError("stop here")),
        ):
            with self.assertRaises(RuntimeError):
                helper._dictate(emit=events.append, control=Channel())
        self.assertEqual(
            events[0],
            {"event": "starting", "control": "C:/runtime/tui-voice/dictate.ctl"},
        )

    def test_posix_starting_event_has_no_control_key(self):
        class Loader:
            def __init__(self, emit):
                pass

            def ensure(self):
                pass

        events = []
        with (
            patch.object(helper, "ModelLoader", Loader),
            patch.object(helper, "choose_mic", side_effect=RuntimeError("stop here")),
        ):
            with self.assertRaises(RuntimeError):
                helper._dictate(emit=events.append, control=None)
        self.assertEqual(events[0], {"event": "starting"})


class ChannelFactoryTests(unittest.TestCase):
    def test_posix_yields_no_channel(self):
        with patch.object(helper.host_platform, "is_windows", return_value=False):
            with helper._stop_channel() as channel:
                self.assertIsNone(channel)


@unittest.skipUnless(
    helper.host_platform.is_windows(), "Windows loopback stop channel only"
)
class WindowsChannelTests(unittest.TestCase):
    def setUp(self):
        helper._stop_requested = False
        self.addCleanup(setattr, helper, "_stop_requested", False)
        self.channel = helper._StopChannel()
        self.channel.start()
        self.addCleanup(self.channel.close)

    def test_stop_request_reaches_request_stop(self):
        with worker_transport.connect(self.channel.endpoint, timeout=5) as connection:
            connection.settimeout(5)
            connection.sendall(b"stop\n")
            self.assertEqual(connection.recv(32), b"stopped\n")
        self.assertTrue(helper._stop_requested)
        deadline = time.monotonic() + 3
        while Path(self.channel.endpoint).exists() and time.monotonic() < deadline:
            time.sleep(0.05)
        self.assertFalse(Path(self.channel.endpoint).exists())

    def test_one_packet_stop_is_acknowledged_without_a_reset(self):
        # Desktop sends the token and "stop" together, then half-closes.
        for index in range(10):
            channel = helper._StopChannel(f"stop-test-{os.getpid()}-{index}.ctl")
            channel.start()
            self.addCleanup(channel.close)
            payload = json.loads(Path(channel.endpoint).read_text(encoding="utf-8"))
            with socket.create_connection(
                (payload["host"], payload["port"]), timeout=5
            ) as connection:
                connection.sendall(f"token {payload['token']}\nstop\n".encode())
                connection.shutdown(socket.SHUT_WR)
                received = b""
                while chunk := connection.recv(32):
                    received += chunk
            self.assertEqual(received, b"stopped\n")

    def test_endpoint_is_a_loopback_descriptor(self):
        payload = json.loads(Path(self.channel.endpoint).read_text(encoding="utf-8"))
        self.assertEqual(payload["host"], "127.0.0.1")
        self.assertGreaterEqual(len(payload["token"]), 16)

    def test_migraphx_is_refused_with_the_cpu_default(self):
        import io
        from contextlib import redirect_stdout

        with patch.dict(os.environ, {"TUI_VOICE_TTS_PROVIDER": "migraphx"}):
            output = io.StringIO()
            with redirect_stdout(output):
                with self.assertRaises(SystemExit) as exit_code:
                    helper.say("check", should_play=False)
        self.assertEqual(exit_code.exception.code, 1)
        self.assertIn("not supported on Windows", output.getvalue())
        self.assertIn("TUI_VOICE_TTS_PROVIDER=cpu", output.getvalue())


if __name__ == "__main__":
    unittest.main()
