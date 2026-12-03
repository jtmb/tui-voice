"""Native Windows shares the dshow/PowerShell audio family with WSL2."""

from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import audio_backend as backend


class WindowsCaptureTests(unittest.TestCase):
    def test_dshow_arguments_match_the_wsl2_family(self):
        with patch.object(backend, "PLATFORM", backend.WINDOWS):
            self.assertEqual(
                backend.capture_args("Microphone (USB)", streaming=True),
                [
                    "-f",
                    "dshow",
                    "-rtbufsize",
                    "64M",
                    "-audio_buffer_size",
                    "50",
                    "-i",
                    "audio=Microphone (USB)",
                ],
            )

    def test_plain_capture_arguments(self):
        with patch.object(backend, "PLATFORM", backend.WINDOWS):
            self.assertEqual(
                backend.capture_args("Mic"),
                ["-f", "dshow", "-rtbufsize", "64M", "-i", "audio=Mic"],
            )

    def test_device_resolution_keeps_the_raw_name(self):
        with patch.object(backend, "PLATFORM", backend.WINDOWS):
            source = backend.resolve_device("Microphone (USB)")
        self.assertEqual(source.id, "Microphone (USB)")
        self.assertEqual(source.kind, "dshow")


class WindowsPlaybackTests(unittest.TestCase):
    def test_native_path_is_not_translated(self):
        with patch.object(backend, "PLATFORM", backend.WINDOWS):
            self.assertEqual(backend.output_path(r"C:\temp\a.wav"), r"C:\temp\a.wav")

    def test_playback_uses_powershell_soundplayer(self):
        shell = r"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"
        with (
            patch.object(backend, "PLATFORM", backend.WINDOWS),
            patch.object(backend, "powershell", return_value=shell),
        ):
            command = backend.playback_command(r"C:\temp\a.wav")
        self.assertEqual(command[0], shell)
        self.assertEqual(command[1:4], ["-NoProfile", "-NonInteractive", "-Command"])
        self.assertIn("Media.SoundPlayer", command[4])
        self.assertIn(r"C:\temp\a.wav", command[4])
        self.assertIn("Remove-Item", command[4])

    def test_quote_is_escaped(self):
        with (
            patch.object(backend, "PLATFORM", backend.WINDOWS),
            patch.object(backend, "powershell", return_value="powershell.exe"),
        ):
            command = backend.playback_command(r"C:\it's\a.wav")
        self.assertIn("it''s", command[4])

    def test_configured_player_overrides_powershell(self):
        with (
            patch.object(backend, "PLATFORM", backend.WINDOWS),
            patch.object(
                backend.voice_config,
                "audio",
                return_value="C:/tools/silent.exe --quiet {file}",
            ),
        ):
            command = backend.playback_command(r"C:\temp\a.wav")
        self.assertEqual(command, ["C:/tools/silent.exe", "--quiet", r"C:\temp\a.wav"])


class WindowsDiscoveryTests(unittest.TestCase):
    def test_configured_ffmpeg_must_be_executable(self):
        with (
            patch.object(backend, "PLATFORM", backend.WINDOWS),
            patch.object(
                backend.voice_config, "audio", return_value=r"C:\tools\ffmpeg.exe"
            ),
            patch.object(backend, "_executable", return_value=False),
        ):
            with self.assertRaises(backend.AudioBackendError):
                backend.ffmpeg()

    def test_where_exe_returns_native_path(self):
        completed = type(
            "R", (), {"returncode": 0, "stdout": r"C:\tools\ffmpeg.exe" + "\n"}
        )()
        with (
            patch.object(backend, "PLATFORM", backend.WINDOWS),
            patch.object(backend, "_run", return_value=completed),
        ):
            self.assertEqual(backend._where_exe("ffmpeg.exe"), r"C:\tools\ffmpeg.exe")

    def test_devices_use_dshow(self):
        with (
            patch.object(backend, "PLATFORM", backend.WINDOWS),
            patch.object(backend, "_dshow_devices", return_value=["Mic", "Stereo Mix"]),
        ):
            self.assertEqual(backend.devices(), ["Mic", "Stereo Mix"])

    def test_choose_mic_prefers_hardware(self):
        names = ["Stereo Mix", "Microphone (USB)"]
        with (
            patch.object(backend, "PLATFORM", backend.WINDOWS),
            patch.object(backend, "devices", return_value=names),
            patch.object(backend.voice_config, "audio", return_value=None),
        ):
            selected, available = backend.choose_mic()
        self.assertEqual(selected, "Microphone (USB)")
        self.assertEqual(available, names)


class WindowsDetectionTests(unittest.TestCase):
    def test_native_windows_platform_name(self):
        self.assertEqual(
            backend.detect_platform({}, "Linux 6.6", platform_name="nt"),
            backend.WINDOWS,
        )

    def test_wsl2_detection_is_unchanged(self):
        self.assertEqual(
            backend.detect_platform(
                {"WSL_INTEROP": "/run/WSL/1_interop"}, "", platform_name="posix"
            ),
            backend.WSL2,
        )


if __name__ == "__main__":
    unittest.main()
