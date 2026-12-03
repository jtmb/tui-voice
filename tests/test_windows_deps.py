"""Windows ffmpeg provisioning: pinned download, no admin, idempotent."""

import hashlib
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import audio_backend
import ffmpeg_tool
import platform_deps


def archive_bytes():
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as bundle:
        bundle.writestr("ffmpeg-9.0.2-essentials_build/bin/ffmpeg.exe", b"MZ ffmpeg")
        bundle.writestr("ffmpeg-9.0.2-essentials_build/bin/ffprobe.exe", b"MZ ffprobe")
        bundle.writestr("ffmpeg-9.0.2-essentials_build/doc/readme.txt", b"ignored")
    return stream.getvalue()


class Response(io.BytesIO):
    def __init__(self, payload):
        super().__init__(payload)
        self.headers = {"Content-Length": str(len(payload))}

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False


class PinTests(unittest.TestCase):
    def test_pin_is_versioned_and_hash_complete(self):
        self.assertTrue(ffmpeg_tool.URL.startswith("https://"))
        self.assertIn(ffmpeg_tool.VERSION, ffmpeg_tool.URL)
        self.assertEqual(len(ffmpeg_tool.SHA256), 64)
        int(ffmpeg_tool.SHA256, 16)
        self.assertGreater(ffmpeg_tool.BYTES, 0)


class InstallTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.environ = {"XDG_DATA_HOME": self.directory.name}
        self.payload = archive_bytes()

    def settings(self):
        return (
            patch.object(ffmpeg_tool, "BYTES", len(self.payload)),
            patch.object(
                ffmpeg_tool, "SHA256", hashlib.sha256(self.payload).hexdigest()
            ),
        )

    def test_download_is_verified_and_extracted_without_admin(self):
        size, digest = self.settings()
        with (
            size,
            digest,
            patch.object(
                ffmpeg_tool.urllib.request,
                "urlopen",
                return_value=Response(self.payload),
            ),
        ):
            result = ffmpeg_tool.install(self.environ)
        self.assertTrue(result["installed"])
        binary = ffmpeg_tool.binary(self.environ)
        self.assertEqual(binary.read_bytes(), b"MZ ffmpeg")
        self.assertEqual((binary.parent / "ffprobe.exe").read_bytes(), b"MZ ffprobe")
        self.assertFalse((binary.parent / "readme.txt").exists())
        self.assertEqual(
            binary.parent,
            Path(self.directory.name)
            / "tui-voice"
            / "tools"
            / f"ffmpeg-{ffmpeg_tool.VERSION}"
            / "bin",
        )
        self.assertFalse(list(binary.parent.parent.glob("*.zip")))

    def test_second_install_reuses_the_build(self):
        size, digest = self.settings()
        with (
            size,
            digest,
            patch.object(
                ffmpeg_tool.urllib.request,
                "urlopen",
                return_value=Response(self.payload),
            ),
        ):
            ffmpeg_tool.install(self.environ)
        with patch.object(
            ffmpeg_tool.urllib.request, "urlopen", side_effect=AssertionError("network")
        ):
            again = ffmpeg_tool.install(self.environ)
        self.assertFalse(again["installed"])
        self.assertTrue(again["ok"])

    def test_hash_mismatch_leaves_nothing(self):
        with (
            patch.object(ffmpeg_tool, "BYTES", len(self.payload)),
            patch.object(ffmpeg_tool, "SHA256", "0" * 64),
            patch.object(
                ffmpeg_tool.urllib.request,
                "urlopen",
                return_value=Response(self.payload),
            ),
        ):
            with self.assertRaises(ffmpeg_tool.FfmpegError):
                ffmpeg_tool.install(self.environ)
        self.assertFalse(ffmpeg_tool.binary(self.environ).exists())
        self.assertFalse(list(ffmpeg_tool.install_dir(self.environ).glob("*.zip")))

    def test_short_download_is_rejected(self):
        with (
            patch.object(ffmpeg_tool, "BYTES", len(self.payload) + 10),
            patch.object(
                ffmpeg_tool.urllib.request,
                "urlopen",
                return_value=Response(self.payload),
            ),
        ):
            with self.assertRaises(ffmpeg_tool.FfmpegError):
                ffmpeg_tool.install(self.environ)
        self.assertFalse(ffmpeg_tool.installed(self.environ))


class BackendTests(unittest.TestCase):
    def test_provisioned_build_wins_over_path(self):
        path = Path("C:/data/tools/ffmpeg-9.0.2/bin/ffmpeg.exe")
        with (
            patch.object(audio_backend, "PLATFORM", audio_backend.WINDOWS),
            patch.object(audio_backend.voice_config, "audio", return_value=None),
            patch.object(audio_backend.ffmpeg_tool, "installed", return_value=True),
            patch.object(audio_backend.ffmpeg_tool, "binary", return_value=path),
            patch.object(audio_backend.shutil, "which") as which,
        ):
            self.assertEqual(audio_backend.ffmpeg(), str(path))
        which.assert_not_called()


class ReportTests(unittest.TestCase):
    def test_windows_detection_is_its_own_family(self):
        info = platform_deps.detect(os_release={}, platform=audio_backend.WINDOWS)
        self.assertEqual(info.family, "windows")
        self.assertIsNone(platform_deps.manager(info.family))

    def test_check_lists_only_ffmpeg_and_no_manager(self):
        with patch.object(platform_deps, "present", return_value=False):
            report = platform_deps.check({}, platform=audio_backend.WINDOWS)
        self.assertEqual([row["key"] for row in report["requirements"]], ["ffmpeg"])
        self.assertIsNone(report["manager"])
        self.assertEqual(report["required_missing"], ["ffmpeg"])
        self.assertIn("doctor", report["fix"])
        self.assertIn("--install", report["fix"])

    def test_auto_install_off_names_the_exact_command(self):
        with patch.object(platform_deps, "present", return_value=False):
            report = platform_deps.ensure(
                install_missing=False,
                platform=audio_backend.WINDOWS,
                environ={"TUI_VOICE_AUTO_INSTALL": "0"},
            )
        self.assertFalse(report["ok"])
        expected = (
            "python voice_helper.py doctor --install"
            if os.name == "nt"
            else "python3 voice_helper.py doctor --install"
        )
        self.assertIn(expected, report["error"])

    def test_native_plan_pins_the_download_instead_of_a_manager(self):
        planned = platform_deps.plan(["ffmpeg"], {}, platform=audio_backend.WINDOWS)
        self.assertTrue(planned["ok"])
        self.assertEqual(planned["commands"], [])
        self.assertEqual(planned["download"]["sha256"], ffmpeg_tool.SHA256)

    def test_native_plan_uses_the_given_environment(self):
        with tempfile.TemporaryDirectory() as root:
            planned = platform_deps.plan(
                ["ffmpeg"], {"XDG_DATA_HOME": root}, platform=audio_backend.WINDOWS
            )
            target = Path(planned["download"]["target"])
        self.assertTrue(target.is_relative_to(Path(root)))
        self.assertEqual(target.name, "ffmpeg.exe")

    def test_install_uses_the_pinned_build_once(self):
        with patch.object(
            platform_deps.ffmpeg_tool,
            "install",
            return_value={"ok": True, "installed": True, "path": "x"},
        ) as install:
            report = platform_deps._install_locked(
                ["ffmpeg"], platform=audio_backend.WINDOWS
            )
        install.assert_called_once()
        self.assertTrue(report["ok"])
        self.assertEqual(report["installed"], ["ffmpeg"])

    def test_other_keys_have_no_windows_mapping(self):
        with patch.object(platform_deps.ffmpeg_tool, "install") as install:
            report = platform_deps._install_locked(
                ["pactl"], platform=audio_backend.WINDOWS
            )
        install.assert_not_called()
        self.assertFalse(report["ok"])

    def test_install_is_skipped_when_ffmpeg_is_present(self):
        with (
            patch.object(platform_deps, "_present", return_value=True),
            patch.object(platform_deps, "_install_locked") as locked,
        ):
            report = platform_deps.install(
                ["ffmpeg"], environ={}, platform=audio_backend.WINDOWS
            )
        locked.assert_not_called()
        self.assertEqual(report["skipped"], ["ffmpeg"])


if __name__ == "__main__":
    unittest.main()
