"""Run isolated frozen server checks inside the Voice artifact guard."""

import base64
import hashlib
import io
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import urllib.request

import artifact_env
import install_native


def install_server_types(root):
    # The filtered workspace omits the root's declaration-only dependency.
    # Take only this exact locked package, not every root development tool.
    destination = root / "node_modules/@types/mime-types"
    if destination.exists():
        return
    digest = "xRMsfuQbnRq1Ef+C+RKaENOxXX87Ygl38W1vDfPHRku02TgQr+Qd8iivLtAMcR0KF5/29xlnFihkTlbqFrGOVQ=="
    entry = (
        '"@types/mime-types": ["@types/mime-types@3.0.1", "", {}, "sha512-'
        + digest
        + '"]'
    )
    if entry not in (root / "bun.lock").read_text(encoding="utf8"):
        raise RuntimeError("Missing pinned mime-types declarations")
    url = "https://registry.npmjs.org/@types/mime-types/-/mime-types-3.0.1.tgz"
    with urllib.request.urlopen(url, timeout=30) as response:
        data = response.read(1_000_000)
    if hashlib.sha512(data).digest() != base64.b64decode(digest):
        raise RuntimeError("Unexpected declaration package")
    destination.mkdir(parents=True)
    with tarfile.open(fileobj=io.BytesIO(data)) as archive:
        for name in ("package.json", "index.d.ts", "LICENSE"):
            member = archive.getmember("mime-types/" + name)
            if not member.isfile():
                raise RuntimeError("Expected regular declaration files")
            (destination / name).write_bytes(archive.extractfile(member).read())


def cleanup_aliases(cache):
    # Bun's version aliases are disposable. Never walk through a junction.
    artifact_env.require_plain_path(cache)
    for directory, children, files in os.walk(cache):
        for name in children.copy() + files:
            path = Path(directory) / name
            if path.is_symlink() or getattr(path, "is_junction", lambda: False)():
                if not path.resolve().is_relative_to(cache):
                    raise RuntimeError("Unexpected external cache alias")
                if name in children:
                    children.remove(name)
                if path.is_symlink():
                    path.unlink()
                else:
                    path.rmdir()


def remove_modules(path):
    if path.name != "node_modules":
        raise ValueError("Not a module directory")
    artifact_env.require_plain_path(path)
    # Deeply nested hoisted packages exceed Windows' legacy path limit.
    shutil.rmtree("\\\\?\\" + str(path) if os.name == "nt" else path)


def main():
    if os.environ.get("VOICE_TEST_DESKTOP") or sys.argv[2:3] == ["package-test"]:
        raise SystemExit(
            "Desktop launch disabled: this runner cannot guarantee a minimized first frame"
        )
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    root = Path(os.environ["TEMP"]) / "voice-native-af61279c"
    if root.parent != artifact_env.RUN / "tmp":
        raise RuntimeError("Expected guarded temporary checkout")
    artifact_env.require_plain_path(root)
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    rev = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=root, creationflags=flags, text=True
    ).strip()
    if rev != "af61279cc079a90a911258eea4d20790a4ad2ac7":
        raise RuntimeError("Wrong server revision")
    bun = Path(sys.argv[1]).resolve(strict=True)
    os.environ["PATH"] = str(bun.parent) + os.pathsep + os.environ["PATH"]
    os.environ["BUN_INSTALL_CACHE_DIR"] = str(root / "voice-cache")
    os.environ["BUN_INSTALL"] = str(root / "voice-bun")
    server = root / "packages/server"

    def run(cwd, *args, env=None):
        result = subprocess.run(
            [bun, *args],
            cwd=cwd,
            env=env,
            creationflags=flags,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            timeout=600,
        )
        if args == ("run", "test"):
            print(result.stdout.decode("utf8", "replace"), flush=True)
        for line in result.stdout.decode("utf8", "replace").splitlines():
            if line.startswith(
                (
                    "Voice Desktop ",
                    "Desktop marks",
                    "Voice capture",
                    "Voice window ",
                    "Captured compact-",
                    "Captured orb-return",
                    "Orb channel delta",
                    "Desktop diagnostics",
                )
            ):
                print(line[:180], flush=True)
        print(
            args,
            result.returncode,
            result.stdout[-2400:].decode("utf8", "replace"),
            flush=True,
        )
        if result.returncode and sys.argv[2] in (
            "release-test",
            "installed-test",
            "package-test",
        ):
            for line in result.stdout.decode("utf8", "replace").splitlines():
                if line.startswith(
                    (
                        "error:",
                        "TypeError:",
                        "ReferenceError:",
                        "SyntaxError:",
                        "Error:",
                    )
                ):
                    print(line[:240], flush=True)
            status = root / "voice-fixture-status.txt"
            if status.is_file():
                print(status.read_text(encoding="utf8")[:140], flush=True)
                status.unlink()
        result.check_returncode()

    def modules():
        for directory, children, _ in os.walk(root):
            children[:] = [
                name
                for name in children
                if name not in (".git", "voice-cache", "node_modules")
            ]
            path = Path(directory) / "node_modules"
            if path.exists():
                yield path

    installation = root / "Voice clean installation"
    installed = False
    if any(modules()):
        raise RuntimeError("Unexpected preexisting dependencies")
    try:
        run(
            root,
            "install",
            "--filter",
            "@opencode/server",
            "--filter",
            "@opencode/script",
            "--frozen-lockfile",
            "--ignore-scripts",
            "--linker",
            "hoisted",
        )
        if sys.argv[2] in ("release-test", "installed-test", "package-test"):
            release = artifact_env.RUN / "build/web-dist" / sys.argv[3]
            if (
                release.parent != artifact_env.RUN / "build/web-dist"
                or not release.name.startswith("voice-release-")
            ):
                raise ValueError("Expected guarded release")
            artifact_env.require_plain_path(release, must_exist=True)
            project = Path(__file__).resolve().parents[1]
            for action in ("check", "apply"):
                install_native.install(root, installation, release, bun, action)
            installed = True

            def inventory():
                paths = [
                    server / "src" / name
                    for name in (*install_native.TARGETS, *install_native.ADDED)
                ]
                paths.extend(p for p in installation.rglob("*") if p.is_file())
                return {
                    p: (install_native.digest(p), p.stat().st_mtime_ns) for p in paths
                }

            suite_failure = None
            if (
                sys.argv[2] == "installed-test"
                and os.getenv("VOICE_TEST_FULL_SERVER") == "1"
            ):
                # The PTY fixture adds two subdirectories and daemon.sock.
                # Keep the socket below the Windows AF_UNIX path limit while
                # staying inside the same inventoried project and volume.
                with tempfile.TemporaryDirectory(
                    dir=artifact_env.PROJECT, prefix="v"
                ) as tmp:
                    artifact_env.require_plain_path(Path(tmp))
                    try:
                        run(
                            server,
                            "run",
                            "test",
                            env=dict(os.environ, TEMP=tmp, TMP=tmp, TMPDIR=tmp),
                        )
                    except subprocess.CalledProcessError as exc:
                        # Still collect the installed listener and typecheck results.
                        suite_failure = exc
            before = inventory()
            for action in ("check", "apply"):
                install_native.install(root, installation, release, bun, action)
            if inventory() != before:
                raise RuntimeError("Repeat installation rewrote files")
            print(
                "Voice repeat check/apply unchanged", len(before), "files", flush=True
            )
            extra = installation / "web" / "unowned empty directory"
            extra.mkdir()
            try:
                try:
                    install_native.install(root, installation, action="rollback")
                except ValueError as error:
                    if str(error) != "Unexpected installation entry":
                        raise
                else:
                    raise RuntimeError("Rollback accepted unowned directory")
                if inventory() != before or not extra.is_dir():
                    raise RuntimeError("Rollback changed files before refusal")
                print(
                    "Voice rollback refused unowned directory without changes",
                    flush=True,
                )
            finally:
                extra.rmdir()
            print("Voice clean source install OK", flush=True)
            if sys.argv[2] in ("installed-test", "package-test"):
                packaged = sys.argv[2] == "package-test"
                dist = server / "dist"
                if packaged and dist.exists():
                    raise RuntimeError(
                        "Refusing to replace existing server distribution"
                    )
                os.environ["TUI_VOICE_RELEASE"] = str(installation)
                os.environ["TUI_VOICE_HELPER"] = str(project / "voice_helper.py")
                test = server / "test/voice-installed.test.ts"
                if test.exists():
                    raise RuntimeError("Unexpected installed test file")
                try:
                    install_server_types(root)
                    source = (project / "native/installed.test.ts").read_text(
                        encoding="utf8"
                    )
                    if packaged:
                        run(server, "run", "build")
                        print(
                            "Voice Desktop server dist/process.js SHA256",
                            install_native.digest(dist / "process.js"),
                        )
                        source = source.replace(
                            '"../src/process"', '"../dist/process.js"'
                        )
                        os.environ["VOICE_TEST_PACKAGE"] = "1"
                    reload_test = os.environ.get("VOICE_TEST_LOCATION_RELOAD") == "1"
                    if reload_test:
                        os.environ["VOICE_TEST_OBSERVER"] = sys.executable
                    if (
                        packaged
                        or reload_test
                        or os.environ.get("VOICE_TEST_HTTP_PLAYBACK") == "1"
                    ):
                        os.environ["HF_HUB_OFFLINE"] = "1"
                        os.environ["TUI_VOICE_HELPER"] = str(
                            project / "tools/native_audio_fixture.py"
                        )
                        os.environ["VOICE_FIXTURE_STATUS"] = str(
                            root / "voice-fixture-status.txt"
                        )
                    test.write_text(source, encoding="utf8")
                    run(server, "run", "test", "test/voice-installed.test.ts")
                    del os.environ["TUI_VOICE_RELEASE"]
                    run(
                        server,
                        "run",
                        "test",
                        "test/request-site.test.ts",
                        "test/process.test.ts",
                        "test/remote-access.test.ts",
                    )
                    run(server, "run", "typecheck")
                    if suite_failure is not None:
                        raise suite_failure
                finally:
                    test.unlink(missing_ok=True)
                    if (
                        packaged
                        or os.environ.get("VOICE_TEST_LOCATION_RELOAD") == "1"
                        or os.environ.get("VOICE_TEST_HTTP_PLAYBACK") == "1"
                    ):
                        (root / "voice-fixture-status.txt").unlink(missing_ok=True)
                    if packaged and dist.exists():
                        shutil.rmtree(dist)
                return
            os.environ["VOICE_TEST_RELEASE"] = str(release)
            os.environ["VOICE_TEST_NODE"] = shutil.which("node") or ""
            os.environ["VOICE_TEST_PANEL"] = str(project / "tools/panel_document.mjs")
            os.environ["VOICE_TEST_ADAPTER"] = str(project / "src/native_request.ts")
            os.environ["VOICE_TEST_HELPER"] = str(
                project / "tools/native_audio_fixture.py"
            )
            os.environ["HF_HUB_OFFLINE"] = "1"
            os.environ["VOICE_FIXTURE_STATUS"] = str(root / "voice-fixture-status.txt")
            test = server / "test/voice-host.test.ts"
            cache = server / "Microsoft/Windows/PowerShell/ModuleAnalysisCache"
            owned_cache = not cache.exists()
            source = (project / "native/voice-host.test.ts").read_bytes()
            with test.open("xb") as output:
                output.write(source)
            try:
                install_server_types(root)
                run(
                    server,
                    "run",
                    "test",
                    "test/voice-host.test.ts",
                    "test/request-site.test.ts",
                    "test/process.test.ts",
                    "test/remote-access.test.ts",
                )
                run(server, "run", "typecheck")
            finally:
                if test.is_file() and test.read_bytes() == source:
                    test.unlink()
                if owned_cache:
                    cache.unlink(missing_ok=True)
            return
        if sys.argv[2:4] in (["run", "typecheck"], ["run", "typecheck:tsc"]):
            install_server_types(root)
        if sys.argv[2:] == ["run", "test"]:
            with tempfile.TemporaryDirectory(
                dir=artifact_env.PROJECT, prefix="v"
            ) as tmp:
                artifact_env.require_plain_path(Path(tmp))
                run(
                    server,
                    "run",
                    "test",
                    env=dict(os.environ, TEMP=tmp, TMP=tmp, TMPDIR=tmp),
                )
            return
        run(server, *sys.argv[2:])
    finally:
        # Workspace links are temporary; the storage guard rejects junctions.
        try:
            for path in modules():
                remove_modules(path)
        finally:
            try:
                cleanup_aliases(root / "voice-cache")
            finally:
                if installed:
                    install_native.install(root, installation, action="rollback")
                    if (
                        installation.exists()
                        or subprocess.run(
                            [
                                "git",
                                "diff",
                                "--exit-code",
                                "HEAD",
                                "--",
                                "packages/server/src",
                            ],
                            cwd=root,
                            creationflags=flags,
                            stdout=subprocess.DEVNULL,
                        ).returncode
                    ):
                        raise RuntimeError("Voice rollback incomplete")
                    print("Voice source rollback OK", flush=True)


if __name__ == "__main__":
    main()
