"""The H output guard accepts only the real Windows H drive."""

import json
from pathlib import Path
import stat
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import artifact_env


def mount(source, fstype="9p", target="/mnt/h"):
    return {"target": target, "source": source, "fstype": fstype}


class HMountTests(unittest.TestCase):
    def test_both_wsl_spellings_of_drive_h_are_accepted(self):
        self.assertTrue(artifact_env.is_h_mount(mount("H:\\", "9p")))
        self.assertTrue(artifact_env.is_h_mount(mount("H:", "drvfs")))

    def test_other_drives_and_linux_storage_are_refused(self):
        for bad in (
            mount("C:\\"),
            mount("G:"),
            mount("/dev/sdc", "ext4"),
            mount("H:\\", "ext4"),
            mount("H:\\", "9p", target="/mnt"),
            mount("none", "tmpfs"),
        ):
            with self.subTest(bad=bad):
                self.assertFalse(artifact_env.is_h_mount(bad))

    def test_the_numeric_ceiling_is_unchanged(self):
        self.assertEqual(artifact_env.LIMIT, 100_000_000_000)
        self.assertEqual(artifact_env.MIN_FREE_BYTES, 15 * 1024**3)


class NativeGuardTests(unittest.TestCase):
    def test_rust_admission_requires_both_volumes_and_combined_budget(self):
        floor = 50_000_000_000
        for checkout, output, charge, message in [
            (floor - 1, floor * 2, 0, "checkout"),
            (floor, floor, 0, "output"),
            (floor, floor * 2, floor - 1, "ceiling"),
        ]:
            with (
                self.subTest(message=message),
                patch.object(
                    artifact_env.shutil,
                    "disk_usage",
                    side_effect=[
                        SimpleNamespace(free=checkout),
                        SimpleNamespace(free=output),
                    ],
                ),
                self.assertRaisesRegex(RuntimeError, message),
            ):
                artifact_env.rust_admission(100, {"charged_bytes": charge})

    def test_rust_paths_are_inside_accounted_output_without_creation(self):
        with TemporaryDirectory() as temp:
            project = Path(temp).resolve()
            run = project / "run"
            with (
                patch.object(artifact_env, "PROJECT", project),
                patch.object(artifact_env, "RUN", run),
            ):
                env = artifact_env.environment(report=True, rust=True)
            for key in (
                "CARGO_HOME",
                "RUSTUP_HOME",
                "CARGO_TARGET_DIR",
                "TRUNK_STAGING_DIR",
                "TRUNK_BUILD_DIST",
            ):
                self.assertTrue(Path(env[key]).is_relative_to(run))
            self.assertEqual(env["CARGO_NET_OFFLINE"], "true")
            self.assertTrue(env["PATH"].startswith(str(run / "cache/cargo/bin")))
            self.assertFalse(run.exists())

    def test_windows_mount_rejects_same_volume_before_path_checks(self):
        with (
            patch.object(artifact_env, "IS_WINDOWS", True),
            patch.object(
                artifact_env,
                "windows_fixed_volume",
                side_effect=["Volume-A", "volume-a"],
            ),
            patch.object(artifact_env, "require_plain_path") as paths,
        ):
            with self.assertRaisesRegex(RuntimeError, "mapped to the C: volume"):
                artifact_env.verify_h_mount()
            paths.assert_not_called()

    def test_windows_inventory_counts_bytes_and_rejects_reparse_entries(self):
        with TemporaryDirectory() as temp:
            root = Path(temp).resolve() / "inventory"
            root.mkdir()
            (root / "data").write_bytes(b"test")
            self.assertEqual(
                artifact_env.windows_apparent_bytes(root), root.stat().st_size + 4
            )
            self.assertEqual(artifact_env.windows_apparent_bytes(root / "missing"), 0)
            reparse = SimpleNamespace(
                st_mode=stat.S_IFDIR,
                st_file_attributes=stat.FILE_ATTRIBUTE_REPARSE_POINT,
            )
            with patch.object(artifact_env.os, "scandir") as children:
                children.return_value.__enter__.return_value = [
                    SimpleNamespace(path=root / "junction", stat=lambda **_: reparse)
                ]
                with self.assertRaisesRegex(RuntimeError, "reparse point"):
                    artifact_env.windows_apparent_bytes(root)
            original = Path.lstat
            with patch.object(
                Path, "lstat", lambda p: reparse if p == root else original(p)
            ):
                with self.assertRaisesRegex(RuntimeError, "linked or redirected"):
                    artifact_env.require_plain_path(root / "missing")

    def test_carry_forward_requires_the_expected_root_and_a_positive_charge(self):
        with TemporaryDirectory() as temp:
            run = Path(temp).resolve()
            receipt = run / "receipts/storage-report.json"
            receipt.parent.mkdir()
            data = {
                "mount": mount("H:"),
                "windows_h_root": str(run),
                "budget": {"charged_bytes": 1234},
            }
            with patch.object(artifact_env, "RUN", run):
                receipt.write_text(json.dumps(data), encoding="utf-8")
                self.assertEqual(
                    artifact_env.carried_wsl_usage()["reserved_bytes"],
                    1234 + artifact_env.MIN_FREE_BYTES,
                )
                for changed, msg in [
                    ({"budget": {"charged_bytes": True}}, "valid prior charge"),
                    ({"windows_h_root": "different"}, "different artifact root"),
                    ({"mount": mount("C:")}, "authorized H mount"),
                ]:
                    receipt.write_text(json.dumps(data | changed), encoding="utf-8")
                    with self.assertRaisesRegex(RuntimeError, msg):
                        artifact_env.carried_wsl_usage()

    def test_over_budget_refuses_before_writes_or_launch(self):
        with (
            patch.object(
                sys, "argv", ["artifact_env.py", "--reserve-bytes", "100", "--", "fake"]
            ),
            patch.object(artifact_env, "verify_h_mount"),
            patch.object(artifact_env, "check_reserves"),
            patch.object(
                artifact_env,
                "inventory",
                return_value={"charged_bytes": artifact_env.LIMIT},
            ),
            patch.object(artifact_env, "environment") as env,
            patch.object(artifact_env.subprocess, "run") as run,
        ):
            with self.assertRaisesRegex(RuntimeError, "Insufficient budget"):
                artifact_env.main()
            env.assert_not_called()
            run.assert_not_called()

    def test_both_free_space_floors_are_enforced(self):
        floor = artifact_env.MIN_FREE_BYTES
        for values, drive in [([floor - 1, floor * 2], "C"), ([floor, floor], "H")]:
            with (
                self.subTest(drive=drive),
                patch.object(
                    artifact_env.shutil,
                    "disk_usage",
                    side_effect=[SimpleNamespace(free=n) for n in values],
                ),
            ):
                with self.assertRaisesRegex(RuntimeError, rf"{drive} .*below"):
                    artifact_env.check_reserves(1)


if __name__ == "__main__":
    unittest.main()
