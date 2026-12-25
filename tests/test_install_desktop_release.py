import hashlib
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import install_desktop_release as installer

BRIDGE = "tui-voice-bridge.exe" if os.name == "nt" else "tui-voice-bridge"


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def directory_link(link, target):
    if os.name == "nt":
        import subprocess

        result = subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(link), str(target)],
            capture_output=True,
            text=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        if result.returncode != 0:
            raise OSError(result.stderr or result.stdout or "mklink /J failed")
    else:
        os.symlink(target, link, target_is_directory=True)


def build_release(root, *, extra_file=False, receipt_name="../outside"):
    root = Path(root)
    files = {
        BRIDGE: b"fixture bridge",
        "playback.wasm": b"fixture playback",
        "web/index.html": b"<p>Voice</p>",
    }
    desktop = {
        "release.js": b"module.exports={html:'x',mini:'y'}",
        "init.js": b"module.exports=()=>{}",
        "plugin.toml": b'id = "tui-voice"',
    }
    for name, data in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    for name, data in desktop.items():
        path = root / "gui" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    if extra_file:
        (root / "web" / "extra.txt").write_text("not listed", encoding="utf8")
    receipt = {
        "revision": "fixture",
        "sha256": {
            name: hashlib.sha256(data).hexdigest() for name, data in files.items()
        },
        "desktop": {
            name: hashlib.sha256(data).hexdigest() for name, data in desktop.items()
        },
    }
    if receipt_name:
        receipt["sha256"][receipt_name] = "0" * 64
    receipt_path = root / "release.json"
    receipt_path.write_text(json.dumps(receipt), encoding="utf8")
    return receipt_path, receipt


class InstallDesktopReleaseTests(unittest.TestCase):
    def test_installs_and_repeats_an_identical_release(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / "release"
            source.mkdir()
            receipt_path, _ = build_release(source, receipt_name=None)
            dest = root / "data" / "release"
            dest.parent.mkdir()
            gui = root / "gui"
            gui.mkdir()
            installer.install(source, dest, gui)
            pin = digest(receipt_path)
            self.assertEqual(
                (dest / "receipt.sha256").read_text(encoding="utf8"), pin + "\n"
            )
            self.assertEqual(digest(dest / "release.json"), pin)
            self.assertEqual(
                (gui / "release.js").read_bytes(), b"module.exports={html:'x',mini:'y'}"
            )
            self.assertTrue((dest / "gui" / "release.js").is_file())
            installer.install(source, dest, gui)
            self.assertEqual(
                (dest / "receipt.sha256").read_text(encoding="utf8"), pin + "\n"
            )
            self.assertEqual(
                (gui / "release.js").read_bytes(), b"module.exports={html:'x',mini:'y'}"
            )
            self.assertEqual(
                (dest / "receipt.sha256").stat().st_size,
                len(pin) + 1,
            )

    def test_refuses_a_tampered_source_file(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / "release"
            source.mkdir()
            build_release(source, receipt_name=None)
            (source / "playback.wasm").write_bytes(b"tampered")
            with self.assertRaisesRegex(ValueError, "does not match its receipt"):
                installer.verify(source)

    def test_refuses_an_unlisted_source_file(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / "release"
            source.mkdir()
            build_release(source, extra_file=True, receipt_name=None)
            with self.assertRaisesRegex(ValueError, "unexpected files"):
                installer.verify(source)

    def test_refuses_a_receipt_name_outside_the_release_root(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / "release"
            source.mkdir()
            (root / "outside").write_bytes(b"outside")
            build_release(source, receipt_name="../outside")
            with self.assertRaisesRegex(ValueError, "unsafe file"):
                installer.verify(source)

    def test_refuses_a_link_inside_the_release(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / "release"
            source.mkdir()
            build_release(source, receipt_name=None)
            outside = root / "outside"
            outside.mkdir()
            (outside / "index.html").write_text("outside", encoding="utf8")
            try:
                directory_link(source / "web" / "linked", outside)
            except OSError:
                self.skipTest("directory links are not available to this account")
            with self.assertRaisesRegex(ValueError, "contains a link"):
                installer.verify(source)

    def test_refuses_a_destination_with_extra_or_different_files(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / "release"
            source.mkdir()
            build_release(source, receipt_name=None)
            dest = root / "data" / "release"
            dest.parent.mkdir()
            gui = root / "gui"
            gui.mkdir()
            installer.install(source, dest, gui)
            (dest / "web" / "extra.txt").write_text("extra", encoding="utf8")
            with self.assertRaisesRegex(ValueError, "different Voice release"):
                installer.install(source, dest, gui)
            (dest / "web" / "extra.txt").unlink()
            (dest / "playback.wasm").write_bytes(b"other")
            with self.assertRaisesRegex(ValueError, "different Voice release"):
                installer.install(source, dest, gui)
            (dest / "playback.wasm").write_bytes(b"fixture playback")
            (dest / "receipt.sha256").write_text("0" * 64 + "\n", encoding="utf8")
            with self.assertRaisesRegex(ValueError, "different Voice release"):
                installer.install(source, dest, gui)

    def test_refuses_a_linked_destination(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / "release"
            source.mkdir()
            build_release(source, receipt_name=None)
            first = root / "data" / "release"
            first.parent.mkdir()
            gui = root / "gui"
            gui.mkdir()
            installer.install(source, first, gui)
            link = root / "linked-release"
            try:
                directory_link(link, first)
            except OSError:
                self.skipTest("directory links are not available to this account")
            with self.assertRaisesRegex(ValueError, "Destination is a link"):
                installer.install(source, link, gui)

    def test_refuses_a_linked_gui_payload(self):
        with TemporaryDirectory() as temp:
            root = Path(temp)
            source = root / "release"
            source.mkdir()
            build_release(source, receipt_name=None)
            dest = root / "data" / "release"
            dest.parent.mkdir()
            gui = root / "gui"
            gui.mkdir()
            elsewhere = root / "elsewhere"
            elsewhere.mkdir()
            (elsewhere / "release.js").write_text("other", encoding="utf8")
            try:
                directory_link(gui / "release.js", elsewhere)
            except OSError:
                self.skipTest("directory links are not available to this account")
            with self.assertRaisesRegex(ValueError, "GUI release.js is a link"):
                installer.install(source, dest, gui)


if __name__ == "__main__":
    unittest.main()
