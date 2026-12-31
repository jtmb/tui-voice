"""Build a locked Voice release inside artifact_env.py --rust only."""

import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

import artifact_env

ROOT = Path(__file__).resolve().parents[1]
RUST = ROOT / "rust"
TRUNK = "0.22.2"


def run(*args, cwd=RUST, capture=False, env=None):
    result = subprocess.run(
        args,
        cwd=cwd,
        env=env,
        text=True,
        encoding="utf-8",
        errors="replace",
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    if not capture or result.returncode:
        print(" ".join(args), result.stdout, flush=True)
    result.check_returncode()
    return result.stdout.strip() if capture else None


def destinations(env, root):
    expected = {
        "CARGO_HOME": "cache/cargo",
        "RUSTUP_HOME": "cache/rustup",
        "CARGO_TARGET_DIR": "build/rust-target",
        "TRUNK_BUILD_DIST": "build/web-dist",
        "TRUNK_STAGING_DIR": "build/web-stage",
    }
    for key, suffix in expected.items():
        path = root / suffix
        if not env.get(key) or Path(env[key]).resolve() != path or not path.is_dir():
            raise RuntimeError(f"Expected guarded destination for {key}")
    if env.get("CARGO_NET_OFFLINE") != "true":
        raise RuntimeError("Offline Cargo required")
    return root / expected["CARGO_TARGET_DIR"], root / expected["TRUNK_BUILD_DIST"]


def cloud_module():
    with tempfile.TemporaryDirectory(prefix="voice-cloud-") as tmp:
        path = Path(tmp) / "cloud.wasm"
        run(
            "rustc",
            "--edition=2021",
            "--target=wasm32-unknown-unknown",
            "--crate-type=cdylib",
            "-Cstrip=symbols",
            "-O",
            "-Dwarnings",
            "web/src/cloud.rs",
            "-o",
            str(path),
        )
        module = Path(tmp) / "cloud.mjs"
        module.write_bytes(
            (ROOT / "gui/orb.mjs").read_bytes()
            + (
                '\nconst bytes=Uint8Array.from(atob("'
                + base64.b64encode(path.read_bytes()).decode("ascii")
                + '"),c=>c.charCodeAt(0));'
                + "export const {installCloud,cloudMotion}=renderer(await WebAssembly.compile(bytes));"
            ).encode("ascii")
        )
        run(
            "node",
            "--test",
            "--test-reporter=tap",
            "tests/desktop_orb.test.mjs",
            "tests/orb_reference.test.mjs",
            cwd=ROOT,
            env={**os.environ, "VOICE_CLOUD_MODULE": str(module)},
        )
        return module.read_bytes()


def desktop_panel(output, receipt):
    """Package the exact checked WASM without loading a remote page or sharing cookies."""
    assets = receipt["sha256"]

    def asset(pattern):
        (name,) = [key for key in assets if re.fullmatch(pattern, key)]
        data = (output / name).read_bytes()
        if hashlib.sha256(data).hexdigest() != assets[name]:
            raise ValueError("Desktop asset changed while packaging")
        return data

    wasm = asset(r"web/tui-voice-web-[a-f0-9]+_bg\.wasm")
    glue = asset(r"web/tui-voice-web-[a-f0-9]+\.js")
    css = asset(r"web/voice-[a-f0-9]+\.css").decode("utf8")

    def module_url(source):
        return "data:text/javascript;base64," + base64.b64encode(source).decode("ascii")

    # Keep browser and Desktop on the same capture, resampling and draft code.
    media = asset(r"web/install/media\.mjs").replace(
        b'new URL("./input.js", import.meta.url)',
        json.dumps(module_url(asset(r"web/install/input\.js"))).encode(),
    )
    capture = asset(r"web/install/capture\.mjs").replace(
        b"./media.mjs", module_url(media).encode()
    )
    draft = asset(r"web/install/draft\.mjs").replace(
        b"./capture.mjs", module_url(capture).encode()
    )
    channel = (ROOT / "gui/document.mjs").read_bytes()
    cloud = cloud_module()
    script = (
        'import init, * as bindings from "data:text/javascript;base64,'
        + base64.b64encode(glue).decode("ascii")
        + '";\nconst bytes=Uint8Array.from(atob("'
        + base64.b64encode(wasm).decode("ascii")
        + '"), c=>c.charCodeAt(0));\nawait init({module_or_path:bytes});'
        + 'window.wasmBindings=bindings;document.getElementById("loading").remove();'
        + f'import {{bindDraft}} from "{module_url(draft)}";'
        + f'import {{connectPanel}} from "{module_url(channel)}";'
        + f'import {{installCloud}} from "{module_url(cloud)}";'
        + "function attachVoice(left){"
        + 'if(typeof window.opencode?.postMessage!=="function"){'
        + "if(left>0)setTimeout(()=>attachVoice(left-1),50);return;}"
        + "const phaseChanged=installCloud(window);"
        + "window.voiceShow=phase=>{phaseChanged(phase);bindings.draftState(phase,'');};"
        + "window.voiceDraftAction=bindDraft({...bindings,draftState(phase,text,issue){"
        + "phaseChanged(phase);bindings.draftState(phase,text);window.opencode.postMessage({v:1,op:'phase',phase,issue});"
        + "}},connectPanel(window),window);}attachVoice(120);"
    )
    digest = base64.b64encode(hashlib.sha256(script.encode()).digest()).decode()
    html = (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; '
        f"script-src data: 'wasm-unsafe-eval' 'sha256-{digest}'; "
        "style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\">"
        f"<title>Voice</title><style>{css} {(ROOT / 'gui/orb.css').read_text(encoding='utf8')}</style></head>"
        '<body><p id="loading">Opening Voice…</p>'
        f'<script type="module">{script}</script></body></html>'
    )
    mini_script = (
        f'import {{installCloud}} from "{module_url(cloud)}";'
        'window.addEventListener("opencode:message",({detail:d})=>{'
        "if(d?.v===1)document.documentElement.dataset.speaking=String(d.speaking===true)});"
        'installCloud(window)("live");'
    )
    mini_hash = base64.b64encode(hashlib.sha256(mini_script.encode()).digest()).decode()
    mini = html.replace(script, mini_script).replace(digest, mini_hash)
    panel = output / "gui"
    panel.mkdir()
    for name in ("init.js", "plugin.toml"):
        shutil.copyfile(ROOT / "gui" / name, panel / name)
    shutil.copyfile(ROOT / "gui/composer-controls.js", panel / "composer-controls.js")
    shutil.copyfile(ROOT / "gui/voice-io.js", panel / "voice-io.js")
    (panel / "icons").mkdir()
    for icon in (
        "mic",
        "mic-off",
        "square-pen",
        "volume",
        "volume-off",
        "volume-2",
        "volume-x",
        "voice-wave",
    ):
        shutil.copyfile(
            ROOT / "gui/icons" / f"{icon}.svg", panel / "icons" / f"{icon}.svg"
        )
    catalog = json.loads((ROOT / "stack/voice-catalog.json").read_text(encoding="utf8"))
    payload = {
        "wasm": hashlib.sha256(wasm).hexdigest(),
        "html": html,
        "mini": mini,
        "voices": [
            {"value": v["id"], "label": v["name"], "lang": v["lang"]} for v in catalog
        ],
    }
    (panel / "release.js").write_text(
        "module.exports = " + json.dumps(payload), encoding="utf8"
    )
    receipt["desktop"] = {
        p.relative_to(panel).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
        for p in sorted(panel.rglob("*"))
        if p.is_file()
    }


def manifest(revision, bridge, web):
    if not re.fullmatch("[0-9a-f]{40}", revision):
        raise ValueError("Missing full source revision")
    paths = [bridge, *sorted(web.glob("*")), *sorted((web / "install").glob("*"))]
    hashes = {}
    total = 0
    for path in paths:
        if path == web / "install" and path.resolve() == path and path.is_dir():
            continue
        if path.resolve() != path or not path.is_file() or not path.stat().st_size:
            raise ValueError(
                f"Missing or linked release asset: {path.name} (directory={path.is_dir()})"
            )
        if path != bridge:
            total += path.stat().st_size
            if total > 32 * 1024 * 1024 or len(hashes) > 32:
                raise ValueError("Voice release exceeds native mount limits")
        with path.open("rb") as stream:
            digest = hashlib.sha256()
            for block in iter(lambda: stream.read(65536), b""):
                digest.update(block)
        hashes[path.relative_to(web.parent).as_posix()] = digest.hexdigest()
    required = {
        "web/index.html",
        "web/voice-worker.js",
        "web/install/voice.webmanifest",
    }
    if not required.issubset(hashes) or not all(
        any(
            name.startswith("web/")
            and name != "web/voice-worker.js"
            and name.count("/") == 1
            and name.endswith(ext)
            for name in hashes
        )
        for ext in (".wasm", ".css", ".js")
    ):
        raise ValueError("Incomplete web release")
    return {"revision": revision, "trunk": TRUNK, "sha256": hashes}


def playback_module():
    with tempfile.TemporaryDirectory(prefix="voice-playback-") as tmp:
        path = Path(tmp) / "playback.wasm"
        run(
            "rustc",
            "--edition=2021",
            "--target=wasm32-unknown-unknown",
            "--crate-type=cdylib",
            "-Cstrip=symbols",
            "-O",
            "-Dwarnings",
            "bridge/src/playback.rs",
            "-o",
            str(path),
        )
        run("node", "tools/playback_regression.mjs", str(path), cwd=ROOT)
        run(
            "node",
            "--test",
            "--test-reporter=tap",
            "tests/desktop_overlay.test.mjs",
            cwd=ROOT,
            env={**os.environ, "VOICE_PLAYBACK_WASM": str(path)},
        )
        return path.read_bytes()


def main():
    target, dist = destinations(os.environ, artifact_env.RUN.resolve())
    if not (RUST / "Cargo.lock").is_file():
        raise RuntimeError("Generate and review Cargo.lock before release")
    revision = run("git", "rev-parse", "HEAD", capture=True)
    dirty = bool(
        run(
            "git",
            "status",
            "--porcelain",
            "--",
            ".",
            "../stack/voice-catalog.json",
            "../gui",
            "../tools/build_voice.py",
            capture=True,
        )
    )
    if run("trunk", "--version", capture=True).split()[-1] != TRUNK:
        raise RuntimeError(f"Expected Trunk {TRUNK}")
    run("cargo", "fmt", "--all", "--", "--check")
    run(
        "cargo",
        "clippy",
        "--workspace",
        "--all-targets",
        "--locked",
        "--",
        "-D",
        "warnings",
    )
    run("cargo", "test", "--workspace", "--locked")
    run("cargo", "build", "--locked", "--release", "-p", "tui-voice-bridge")
    output = Path(tempfile.mkdtemp(prefix="voice-release-", dir=dist))
    try:
        web = output / "web"
        run(
            "trunk",
            "build",
            "--release",
            "--locked",
            "--offline",
            "--dist",
            str(web),
            "--public-url",
            "./",
            cwd=RUST / "web",
        )
        bridge = output / (
            "tui-voice-bridge.exe" if os.name == "nt" else "tui-voice-bridge"
        )
        shutil.copy2(target / "release" / bridge.name, bridge)
        # Trunk leaves a zero-byte build lock in dist. It is not a web asset.
        (web / ".trunk-lock").unlink(missing_ok=True)
        receipt = manifest(revision, bridge, web)
        playback = playback_module()
        (output / "playback.wasm").write_bytes(playback)
        receipt["sha256"]["playback.wasm"] = hashlib.sha256(playback).hexdigest()
        desktop_panel(output, receipt)
        receipt["working_tree_modified"] = dirty
        (output / "release.json").write_text(
            json.dumps(receipt, indent=2) + "\n", encoding="utf-8"
        )
        print(output)
        return output
    except BaseException:
        shutil.rmtree(output)
        raise


if __name__ == "__main__":
    main()
