"""Worker transport seam: POSIX AF_UNIX unchanged, Windows loopback TCP + token."""

import json
import os
from pathlib import Path
import socket
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import worker_transport


class TcpTransportTests(unittest.TestCase):
    def test_round_trip_with_the_token(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "asr.endpoint.json"
            server, state = worker_transport.listen(path, family="windows")
            received = {}

            def serve_once():
                connection = worker_transport.accept(
                    server, state, family="windows", deadline_seconds=10
                )
                with connection:
                    received["data"] = connection.recv(16)
                    connection.sendall(b"pong")

            thread = threading.Thread(target=serve_once)
            thread.start()
            try:
                with worker_transport.connect(
                    path, timeout=5, family="windows"
                ) as client:
                    client.sendall(b"ping")
                    self.assertEqual(client.recv(16), b"pong")
                self.assertEqual(
                    worker_transport.describe(path, family="windows"),
                    "tcp://127.0.0.1:" + str(state["port"]),
                )
            finally:
                thread.join(10)
                server.close()
                worker_transport.close(path, family="windows")
            self.assertEqual(received.get("data"), b"ping")
            self.assertFalse(path.exists())

    def test_wrong_token_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "tts.endpoint.json"
            server, state = worker_transport.listen(path, family="windows")
            payload = json.loads(path.read_text(encoding="utf-8"))
            try:
                attacker = socket.create_connection(
                    (payload["host"], int(payload["port"])), timeout=5
                )
                attacker.sendall(b"token wrong\n")
                with self.assertRaises(TimeoutError):
                    worker_transport.accept(
                        server, state, family="windows", deadline_seconds=2
                    )
                attacker.close()
            finally:
                server.close()
                worker_transport.close(path, family="windows")

    def test_descriptor_is_owner_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "tts.endpoint.json"
            server, state = worker_transport.listen(path, family="windows")
            try:
                payload = json.loads(path.read_text(encoding="utf-8"))
                self.assertEqual(payload["host"], "127.0.0.1")
                self.assertGreaterEqual(len(payload["token"]), 16)
                if hasattr(os, "getuid"):
                    self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            finally:
                server.close()
                worker_transport.close(path, family="windows")


@unittest.skipUnless(hasattr(socket, "AF_UNIX"), "POSIX AF_UNIX only")
class PosixTransportTests(unittest.TestCase):
    def test_socket_path_mode_and_cleanup_are_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "tui-voice" / "asr.sock"
            server, state = worker_transport.listen(path, family="linux")
            try:
                self.assertIsNone(state)
                self.assertTrue(path.is_socket())
                self.assertEqual(path.stat().st_mode & 0o777, 0o600)
                self.assertEqual(
                    worker_transport.describe(path, family="linux"), str(path)
                )
            finally:
                server.close()
                worker_transport.close(path, family="linux")
            self.assertFalse(path.exists())

    def test_round_trip_over_af_unix(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "tui-voice" / "tts.sock"
            server, state = worker_transport.listen(path, family="linux")

            def serve_once():
                connection = worker_transport.accept(server, state, family="linux")
                with connection:
                    self.assertEqual(connection.recv(16), b"ping")
                    connection.sendall(b"pong")

            thread = threading.Thread(target=serve_once)
            thread.start()
            try:
                with worker_transport.connect(
                    path, timeout=5, family="linux"
                ) as client:
                    client.sendall(b"ping")
                    self.assertEqual(client.recv(16), b"pong")
            finally:
                thread.join(10)
                server.close()
                worker_transport.close(path, family="linux")


if __name__ == "__main__":
    unittest.main()
