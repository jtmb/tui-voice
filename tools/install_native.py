"""Opt-in source installation for the pinned OpenCode server. Never starts it."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

PROJECT = Path(__file__).resolve().parents[1]
PATCH = PROJECT / "native/server.patch"
REV = "af61279cc079a90a911258eea4d20790a4ad2ac7"
TARGETS = ("process.ts", "handlers/server.ts", "handlers/location.ts")
ADDED = ("voice-host.ts", "voice-runtime.js", "voice-runtime.d.ts")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def installed_files(dest, runtime):
    # No empty directories are generated: every owned folder is a parent
    # of a recorded file. Inspect entries before descending into them.
    directories = {
        parent.as_posix() for name in runtime for parent in Path(name).parents
    }
    pending = [dest]
    actual = {}
    while pending:
        for path in pending.pop().iterdir():
            name = path.relative_to(dest).as_posix()
            if path.is_symlink() or path.is_junction():
                raise ValueError("Linked installation entry")
            if path.is_dir() and name in directories:
                pending.append(path)
            elif path.is_file() and name in runtime:
                actual[name] = digest(path)
            elif name != "installation.json" or not path.is_file():
                raise ValueError("Unexpected installation entry")
    return actual


def install(root, dest, release=None, bun=None, action="check"):
    root = root.resolve(strict=True)
    dest = dest.absolute()
    src = root / "packages/server/src"
    if dest.resolve() != dest or not dest.parent.is_dir():
        raise ValueError("Expected a plain installation path with an existing parent")

    def run(*args):
        return subprocess.check_output(
            args,
            cwd=root,
            text=True,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ).strip()

    if run("git", "rev-parse", "HEAD") != REV:
        raise ValueError("Unsupported native revision")
    files = [src / name for name in (*TARGETS, *ADDED)]
    if any(path.resolve() != path for path in files):
        raise ValueError("Linked server paths are not supported")
    existing = dest.exists()
    if action == "rollback" or existing:
        if not (dest / "installation.json").is_file() or not all(
            p.is_file() for p in files
        ):
            raise ValueError("Installation would overwrite existing files")
        marker = dest / "installation.json"
        if marker.is_symlink():
            raise ValueError("Linked installation receipt")
        record = json.loads(marker.read_text(encoding="utf8"))
        if record["server"] != [digest(path) for path in files]:
            raise ValueError("Server changed since installation")
        actual = installed_files(dest, record["runtime"])
        if record["runtime"] != actual or record["patch"] != digest(PATCH):
            raise ValueError("Release or patch changed since installation")
        if action == "rollback":
            run("git", "apply", "--reverse", PATCH)
            for name in ADDED:
                (src / name).unlink()
            shutil.rmtree(dest)
            return
        run("git", "apply", "--reverse", "--check", PATCH)
    else:
        if any((src / name).exists() for name in ADDED):
            raise ValueError("Installation would overwrite existing files")
        run("git", "diff", "--exit-code", "HEAD", "--", *files[: len(TARGETS)])
        run("git", "apply", "--check", PATCH)
    release = release.resolve(strict=True)
    receipt = release / "release.json"
    data = json.loads(receipt.read_text(encoding="utf8"))
    assets = dict(data["sha256"])
    assets.update({"gui/" + k: v for k, v in data["desktop"].items()})
    assets["release.json"] = digest(receipt)
    for name, expected in assets.items():
        path = release / name
        if (
            not path.is_relative_to(release)
            or path.resolve() != path
            or ".." in path.parts
            or Path(name).is_absolute()
            or digest(path) != expected
        ):
            raise ValueError("Invalid release asset")
    bun = bun.resolve(strict=True)

    def bundle(output):
        run(
            bun,
            "build",
            PROJECT / "native/runtime.ts",
            "--target=bun",
            "--define",
            "VOICE_RECEIPT=" + json.dumps(assets["release.json"]),
            "--outfile",
            output,
        )

    if existing:
        if actual != {
            **assets,
            "package.json": digest(dest / "package.json"),
        } or digest(src / ADDED[0]) != digest(PROJECT / "native/voice-host.ts"):
            raise ValueError("Different Voice release or host; rollback required")
        with tempfile.TemporaryDirectory(prefix="voice-repeat-") as tmp:
            candidate = Path(tmp) / ADDED[1]
            bundle(candidate)
            if digest(candidate) != digest(src / ADDED[1]):
                raise ValueError("Different Voice runtime; rollback required")
        return
    if action != "apply":
        return
    dest.mkdir()
    added = []
    patched = False
    try:
        for name in assets:
            output = dest / name
            output.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(release / name, output)
        (dest / "package.json").write_text(
            json.dumps(
                {
                    "name": "tui-voice",
                    "version": "0.3.1",
                    "exports": {"./gui-experimental": "./gui/plugin.toml"},
                }
            ),
            encoding="utf8",
        )
        for name in ADDED:
            target = src / name
            target.touch(exist_ok=False)
            added.append(target)
        shutil.copyfile(PROJECT / "native/voice-host.ts", added[0])
        bundle(added[1])
        added[2].write_text(
            'import type { Host } from "./voice-host"\n'
            "export function installed(address: {address:string;port:number} | string | null, password:string): "
            "undefined | ((denied: () => Promise<string | undefined>) => Host)\n",
            encoding="utf8",
        )
        run("git", "apply", PATCH)
        patched = True
        runtime = {name: digest(dest / name) for name in [*assets, "package.json"]}
        if any(runtime[k] != v for k, v in assets.items()):
            raise ValueError("Installed release differs from source")
        (dest / "installation.json").write_text(
            json.dumps(
                {
                    "patch": digest(PATCH),
                    "server": [digest(path) for path in files],
                    "runtime": runtime,
                }
            ),
            encoding="utf8",
        )
    except BaseException:
        if patched:
            run("git", "apply", "--reverse", PATCH)
        for path in added:
            path.unlink(missing_ok=True)
        shutil.rmtree(dest)
        raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["check", "apply", "rollback"])
    for name in ("root", "dest", "release", "bun"):
        parser.add_argument("--" + name, type=Path, required=name in ("root", "dest"))
    args = parser.parse_args()
    if args.action != "rollback" and not (args.release and args.bun):
        parser.error("check/apply need --release and --bun")
    install(**vars(args))
    print("Voice native", args.action, "OK")
