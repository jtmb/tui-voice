"""Live Conversation's required ASR request over the token transport.

The four worker protocol tests (``test_model_loading.WorkerProtocolTests``) run
the real ASR worker and reach it through ``worker_transport``; on Windows that
is a loopback endpoint with a per-user token instead of an AF_UNIX socket. These
tests cover the Live-specific path those do not: ``warm_transcribe(...,
required=True)`` with cancellation and a whole-response deadline, both carried
through the same transport seam, so they run unchanged on Windows and POSIX.
"""

import json
from pathlib import Path
import socket
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from test_helper_bugs import helper
import worker_transport


def frame(payload):
    data = json.dumps(payload).encode()
    return len(data).to_bytes(4, "big") + data


def transcript(text="Live words"):
    return {
        "text": text,
        "confidence": 0.9,
        "engine": "fake",
        "raw_audio_retained": False,
    }


class LiveWorkerTransportTests(unittest.TestCase):
    """warm_transcribe(required=True) over the platform's own transport."""

    def serve(self, path, behaviour, received):
        """Accept one authenticated client, read its request, then behave."""
        server, state = worker_transport.listen(path)
        release = threading.Event()
        done = threading.Event()

        def run():
            try:
                connection = worker_transport.accept(server, state, deadline_seconds=10)
                with connection:
                    size = int.from_bytes(helper._recv_exact(connection, 4), "big")
                    request = json.loads(helper._recv_exact(connection, size))
                    received.append(request)
                    behaviour(connection, release)
            finally:
                done.set()

        thread = threading.Thread(target=run, daemon=True)
        thread.start()
        # Cleanups run last-registered-first: close the endpoint, release a
        # blocked fake worker, then wait for its thread.
        self.addCleanup(thread.join, 10)
        self.addCleanup(release.set)
        self.addCleanup(worker_transport.close, path)
        self.addCleanup(server.close)
        return done

    def test_required_transcribe_uses_the_platform_transport(self):
        received = []

        def reply(connection, release):
            connection.sendall(frame({"ok": True, "result": transcript()}))

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "asr.sock"
            self.serve(path, reply, received)
            described = worker_transport.describe(path)
            with patch.object(helper, "asr_socket", return_value=path):
                result = helper.warm_transcribe(
                    "RIFF-live-audio", cancel_event=threading.Event(), required=True
                )
        self.assertEqual(result["text"], "Live words")
        self.assertEqual(received[0]["operation"], "transcribe")
        self.assertEqual(received[0]["wav"], "RIFF-live-audio")
        if worker_transport.is_windows():
            # Windows never creates AF_UNIX: the descriptor names the loopback
            # endpoint that carried the token.
            self.assertEqual(described[:6], "tcp://")
        else:
            self.assertEqual(described, str(path))

    def test_stopping_live_cancels_a_blocked_required_read(self):
        received = []

        def hang(connection, release):
            release.wait(10)  # Answer nothing: the read stays blocked.

        cancelled = threading.Event()
        timer = threading.Timer(0.3, cancelled.set)
        timer.start()
        self.addCleanup(timer.cancel)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "asr.sock"
            self.serve(path, hang, received)
            began = time.monotonic()
            with (
                patch.object(helper, "asr_socket", return_value=path),
                self.assertRaisesRegex(InterruptedError, "cancelled"),
            ):
                helper.warm_transcribe(
                    "RIFF-live-audio", cancel_event=cancelled, required=True
                )
        self.assertLess(
            time.monotonic() - began, 3, "cancel must not wait for the worker"
        )
        self.assertEqual(received[0]["operation"], "transcribe")

    def test_required_live_request_keeps_a_whole_response_deadline(self):
        received = []

        def hang(connection, release):
            release.wait(10)

        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "asr.sock"
            self.serve(path, hang, received)
            started = time.monotonic()
            with self.assertRaisesRegex(RuntimeError, "exceeded its timeout"):
                helper.worker_request(
                    path,
                    {"operation": "transcribe", "wav": "RIFF-live-audio"},
                    timeout=0.4,
                    required=True,
                    cancel_event=threading.Event(),
                    worker_kind="ASR",
                )
        self.assertLess(time.monotonic() - started, 5)
        self.assertEqual(received[0]["operation"], "transcribe")

    def test_receive_deadline_applies_without_a_cancel_event(self):
        # A required read keeps its whole-response budget even when the caller
        # did not ask for cancellation; previously the deadline was skipped.
        left, right = socket.socketpair()
        self.addCleanup(left.close)
        self.addCleanup(right.close)
        left.settimeout(0.2)
        started = time.monotonic()
        with self.assertRaisesRegex(TimeoutError, "exceeded its timeout"):
            helper._recv_exact(
                left, 4, cancel_event=None, deadline=time.monotonic() + 0.15
            )
        self.assertLess(time.monotonic() - started, 2)

    def test_live_policy_is_required_and_bounded(self):
        # The Live path must ask for the warm worker, mark it required, and keep
        # the 30 s budget; a cold fallback would hide a missing stack.
        with patch.object(
            helper, "worker_request", return_value=transcript()
        ) as request:
            helper.warm_transcribe(
                "RIFF-live-audio", cancel_event=threading.Event(), required=True
            )
        self.assertEqual(request.call_args.kwargs["timeout"], 30)
        self.assertIs(request.call_args.kwargs["required"], True)
        self.assertEqual(request.call_args.kwargs["worker_kind"], "ASR")

    def test_missing_worker_is_actionable_and_never_falls_back(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "asr.sock"
            with (
                patch.object(helper, "asr_socket", return_value=path),
                patch.object(helper, "cold_voice") as cold,
                self.assertRaisesRegex(RuntimeError, "Required ASR worker unavailable"),
            ):
                helper.warm_transcribe(
                    "RIFF-live-audio", cancel_event=threading.Event(), required=True
                )
        cold.assert_not_called()


if __name__ == "__main__":
    unittest.main()
