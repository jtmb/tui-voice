"""The warm recogniser's real serving loop: a client that left must not kill it."""

import base64
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "stack"))
import asr_worker
import worker_transport


class FakeEngine:
    device = "cpu"
    engine = "fake"

    def __init__(self):
        self.gate = threading.Event()
        self.gate.set()
        self.calls = []

    def transcribe(self, wav):
        self.calls.append(len(wav))
        self.gate.wait(10)
        return {
            "text": "final words",
            "confidence": 1.0,
            "engine": "fake",
            "raw_audio_retained": False,
        }


def ask(path, request, timeout=5):
    with worker_transport.connect(path, timeout=timeout) as connection:
        connection.settimeout(timeout)
        asr_worker.send_frame(connection, request)
        return asr_worker.recv_frame(connection)


class ServingLoopTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.path = Path(self.directory.name) / "asr.sock"
        self.engine = FakeEngine()
        self.failure = None

        def run():
            try:
                asr_worker.serve(self.path, self.engine, 0, 1)
            except BaseException as error:  # the loop ended: recorded for the test
                self.failure = error

        self.thread = threading.Thread(target=run, daemon=True)
        self.thread.start()
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline and not self.path.exists():
            time.sleep(0.02)
        self.assertTrue(self.path.exists(), "the worker did not start")
        self.addCleanup(self.stop)

    def stop(self):
        self.engine.gate.set()
        try:
            ask(self.path, {"operation": "shutdown"}, timeout=2)
        except Exception:
            pass
        self.thread.join(5)

    def test_a_status_client_that_has_gone_does_not_end_the_worker(self):
        # Reviewer round 4 (2026-12-06): the answer to a client that already left
        # raised out of the loop and shut the worker down before it could read the
        # transcript that someone was waiting for.
        real = asr_worker.send_frame
        failed = []

        def flaky(connection, message):
            if "pid" in (message.get("result") or {}) and not failed:
                failed.append(True)
                raise BrokenPipeError("the client closed its end")
            return real(connection, message)

        with patch.object(asr_worker, "send_frame", flaky):
            with worker_transport.connect(self.path, timeout=2) as connection:
                asr_worker.send_frame(connection, {"operation": "status"})
            deadline = time.monotonic() + 3
            while time.monotonic() < deadline and not failed:
                time.sleep(0.02)
            self.assertEqual(failed, [True], "the status answer was attempted and failed")
            wav = base64.b64encode(b"\0\0" * 1600).decode()
            answer = ask(self.path, {"operation": "transcribe", "wav": wav})
        self.assertTrue(answer["ok"])
        self.assertEqual(answer["result"]["text"], "final words")
        self.assertIsNone(self.failure, "the serving loop is still running")
        self.assertTrue(self.thread.is_alive())

    def test_the_worker_serves_a_final_after_a_slow_request_whose_client_timed_out(self):
        wav = base64.b64encode(b"\0\0" * 1600).decode()
        self.engine.gate.clear()
        slow = threading.Thread(
            target=lambda: self._quiet(ask, self.path, {"operation": "transcribe", "wav": wav}, 0.3)
        )
        slow.start()  # its client gives up after 0.3 s, as a short request budget would
        slow.join(5)
        self.engine.gate.set()
        answer = ask(self.path, {"operation": "transcribe", "wav": wav})
        self.assertTrue(answer["ok"])
        self.assertEqual(answer["result"]["text"], "final words")
        self.assertIsNone(self.failure)

    @staticmethod
    def _quiet(function, *args):
        try:
            function(*args)
        except Exception:
            pass


if __name__ == "__main__":
    unittest.main()