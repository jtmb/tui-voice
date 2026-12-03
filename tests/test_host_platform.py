"""Host platform facts: family matrix, directories, venv layout, spawn flags."""

import os
from pathlib import Path
import subprocess
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import host_platform


class FamilyTests(unittest.TestCase):
    def test_windows_name_is_windows(self):
        self.assertEqual(
            host_platform.family(environ={}, platform_name="nt"),
            host_platform.WINDOWS,
        )

    def test_wsl_environment_marker_is_wsl2(self):
        self.assertEqual(
            host_platform.family(
                environ={"WSL_DISTRO_NAME": "Ubuntu"}, platform_name="posix"
            ),
            host_platform.WSL2,
        )

    def test_container_on_a_wsl2_kernel_is_native_linux(self):
        self.assertEqual(
            host_platform.family(
                environ={"container": "docker"},
                platform_name="posix",
                proc_version="Linux version 6.6 microsoft-standard-WSL2",
            ),
            host_platform.LINUX,
        )

    def test_proc_version_marker_is_wsl2(self):
        self.assertEqual(
            host_platform.family(
                environ={},
                platform_name="posix",
                proc_version="Linux version 6.6 microsoft-standard-WSL2",
            ),
            host_platform.WSL2,
        )

    def test_plain_host_is_linux(self):
        self.assertEqual(
            host_platform.family(
                environ={}, platform_name="posix", proc_version="Linux 6.6"
            ),
            host_platform.LINUX,
        )


class UserTokenTests(unittest.TestCase):
    def test_posix_token_is_the_uid(self):
        if not hasattr(os, "getuid"):
            self.skipTest("no getuid on this host")
        self.assertEqual(
            host_platform.user_token(environ={}, platform_name="posix"),
            str(os.getuid()),
        )

    def test_windows_token_is_path_safe(self):
        self.assertEqual(
            host_platform.user_token(
                environ={"USERNAME": "John Doe"}, platform_name="nt"
            ),
            "John-Doe",
        )


class VenvLayoutTests(unittest.TestCase):
    def test_windows_venv_layout(self):
        self.assertEqual(
            host_platform.venv_python("C:/v", platform_name="nt"),
            Path("C:/v/Scripts/python.exe"),
        )
        self.assertEqual(
            host_platform.venv_bin("C:/v", platform_name="nt"), Path("C:/v/Scripts")
        )

    def test_posix_venv_layout(self):
        self.assertEqual(
            host_platform.venv_python("/v", platform_name="posix"),
            Path("/v/bin/python"),
        )
        self.assertEqual(
            host_platform.venv_bin("/v", platform_name="posix"), Path("/v/bin")
        )


class SpawnTests(unittest.TestCase):
    def test_windows_hides_the_console(self):
        expected = {
            "creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
        }
        self.assertEqual(
            host_platform.hidden_subprocess_kwargs(platform_name="nt"), expected
        )

    def test_posix_adds_no_flags(self):
        self.assertEqual(
            host_platform.hidden_subprocess_kwargs(platform_name="posix"), {}
        )

    def test_windows_detaches_the_worker_without_a_console(self):
        flags = host_platform.detached_subprocess_kwargs(platform_name="nt")
        self.assertTrue(flags["close_fds"])
        self.assertTrue(flags["creationflags"] & 0x08000000)
        self.assertTrue(flags["creationflags"] & 0x00000200)

    def test_posix_detaches_with_a_new_session(self):
        self.assertEqual(
            host_platform.detached_subprocess_kwargs(platform_name="posix"),
            {"start_new_session": True, "close_fds": True},
        )

    def test_windows_token_survives_a_stripped_environment(self):
        token = host_platform.user_token({}, platform_name="nt", user=None)
        self.assertTrue(token)
        self.assertNotIn(" ", token)


class DirectoryTests(unittest.TestCase):
    def test_windows_dirs_are_rooted_in_the_profile(self):
        environment = {
            "LOCALAPPDATA": r"C:\Users\someone\AppData\Local",
            "APPDATA": r"C:\Users\someone\AppData\Roaming",
        }
        local = Path(r"C:\Users\someone\AppData\Local")
        roaming = Path(r"C:\Users\someone\AppData\Roaming")
        self.assertEqual(
            host_platform.data_dir(environment, platform_name="nt"), local / "tui-voice"
        )
        self.assertEqual(
            host_platform.state_dir(environment, platform_name="nt"),
            local / "tui-voice" / "state",
        )
        self.assertEqual(
            host_platform.config_dir(environment, platform_name="nt"),
            roaming / "tui-voice",
        )

    def test_posix_dirs_keep_their_xdg_names(self):
        environment = {
            "XDG_DATA_HOME": "/data",
            "XDG_STATE_HOME": "/state",
            "XDG_CONFIG_HOME": "/config",
        }
        self.assertEqual(
            host_platform.data_dir(environment, platform_name="posix"),
            Path("/data/tui-voice"),
        )
        self.assertEqual(
            host_platform.state_dir(environment, platform_name="posix"),
            Path("/state/tui-voice"),
        )
        self.assertEqual(
            host_platform.config_dir(environment, platform_name="posix"),
            Path("/config/tui-voice"),
        )


if __name__ == "__main__":
    unittest.main()
