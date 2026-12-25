"""Exercise the real installer filesystem logic with synthetic Git and Bun."""

from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import json

from tools import install_native as native


class NativeRollback(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.src = self.root / "server/packages/server/src"
        self.dest = self.root / "Private Voice"
        release = self.root / "release"
        (release / "web/install").mkdir(parents=True)
        asset = release / "web/install/test.js"
        asset.write_bytes(b"fixture")
        (release / "release.json").write_text(
            json.dumps(
                {"sha256": {"web/install/test.js": native.digest(asset)}, "desktop": {}}
            )
        )
        (self.src / "handlers").mkdir(parents=True)
        for name in native.TARGETS:
            (self.src / name).write_bytes(b"server")
        self.reversals = 0

        def run(args, **kwargs):
            if args[1] == "rev-parse":
                return native.REV
            if args[1] == "build":
                args[-1].write_bytes(b"fixture bundle")
            if "--reverse" in args and "--check" not in args:
                self.reversals += 1
            return ""

        mock = patch.object(native.subprocess, "check_output", side_effect=run)
        mock.start()
        self.addCleanup(mock.stop)
        self.args = (self.root / "server", self.dest, release, asset)
        native.install(*self.args, action="apply")

    def test_extra_empty_directory_refuses_before_server_reversal(self):
        extra = self.dest / "web/owner folder"
        extra.mkdir()
        for action in ("check", "apply", "rollback"):
            with self.assertRaises(ValueError):
                native.install(*self.args, action=action)
            self.assertTrue(extra.is_dir())
            self.assertEqual(self.reversals, 0)
            self.assertTrue(all((self.src / name).exists() for name in native.ADDED))
        extra.rmdir()
        native.install(*self.args, action="check")
        native.install(*self.args, action="apply")
        native.install(*self.args, action="rollback")
        self.assertEqual(self.reversals, 1)
        self.assertFalse(self.dest.exists())
        self.assertTrue(all(not (self.src / name).exists() for name in native.ADDED))

    def test_changed_location_handler_blocks_rollback(self):
        handler = self.src / "handlers/location.ts"
        handler.write_bytes(b"owner edit")
        with self.assertRaisesRegex(ValueError, "Server changed"):
            native.install(*self.args, action="rollback")
        self.assertEqual(handler.read_bytes(), b"owner edit")
        self.assertEqual(self.reversals, 0)
        self.assertTrue(self.dest.exists())
