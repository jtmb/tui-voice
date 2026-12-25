import hashlib
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import build_voice


class VoiceReleaseTests(unittest.TestCase):
    def test_no_build_without_accounted_destinations(self):
        with TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            with self.assertRaisesRegex(RuntimeError, "CARGO_HOME"):
                build_voice.destinations({}, root)
            self.assertEqual(list(root.iterdir()), [])

    def test_manifest_tracks_bridge_and_web_and_rejects_missing_bootstrap(self):
        with TemporaryDirectory() as temp:
            root = Path(temp).resolve()
            web = root / "web"
            (web / "install").mkdir(parents=True)
            bridge = root / "tui-voice-bridge"
            bridge.write_bytes(b"fixture")
            for name in (
                "index.html",
                "voice-worker.js",
                "install/voice.webmanifest",
                "voice.css",
                "tui_voice_web_bg.wasm",
                "tui_voice_web.js",
            ):
                (web / name).write_bytes(name.encode())
            result = build_voice.manifest("a" * 40, bridge, web)
            self.assertEqual(len(result["sha256"]), 7)
            self.assertEqual(
                result["sha256"][bridge.name], hashlib.sha256(b"fixture").hexdigest()
            )
            self.assertIn("web/install/voice.webmanifest", result["sha256"])
            (web / "tui_voice_web.js").unlink()
            with self.assertRaisesRegex(ValueError, "Incomplete"):
                build_voice.manifest("a" * 40, bridge, web)
