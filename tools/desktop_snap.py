"""Private Windows Desktop composer renders. Run via artifact_env.py, not on a live profile."""

import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import struct
import subprocess
import tempfile
import zlib

import artifact_env as guard


def run(cmd, cwd, env):
    result = subprocess.run(
        cmd,
        cwd=cwd,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        creationflags=subprocess.CREATE_NO_WINDOW,
        timeout=1200,
    )
    text = result.stdout.decode("utf8", "replace")
    print(Path(cmd[0]).name, cmd[1], result.returncode, text[-1200:], flush=True)
    result.check_returncode()
    return text.strip()


ISSUES = {
    "permission": "Allow microphone access for Desktop",
    "offline": "Reconnect to the local server",
    "device": "Reconnect your microphone",
    "service": "Check local speech and the chat",
}


def feedback_fixture(source, state):
    """Inject display state only into the private overlay render callback."""
    start = source.index(
        "      const entry = liveOwner() || Array.from(entries.values())"
    )
    end = source.index("  const enabled = ctx.services.Store", start)
    overlay = source[start:end]
    embed = overlay.index('ui.embed({ key:"audio"')
    spacer = overlay.index("ui.col({ h:128", embed)
    # Headless Rune has no audio webview. Reserve its exact layout box.
    overlay = (
        overlay[:embed]
        + "ui.col({w:size,h:size,shrink:false}, []),\n        "
        + overlay[spacer:]
    )
    stopped = state == "failure" or state in ISSUES
    entry = dict(
        live=not stopped,
        phase="live-stopped" if stopped else "live",
        issue=state if state in ISSUES else None,
        muted=state == "muted",
        showRecovery=stopped,
    )
    injected = (
        "      const entry = " + json.dumps(entry) + ";\n"
        "      const trusted = () => true, floating = false;\n"
        "      const thinking = " + json.dumps(state == "thinking") + ";\n"
        "      const player = "
        + json.dumps(dict(playing=state == "speaking", paused=state == "paused"))
        + ";\n"
    )
    return (
        source[:start]
        + injected
        + overlay[overlay.index("      if (!entry)") :]
        + source[end:]
    )


def settings_fixture(source, state):
    """Open the registered native page without input or a real audio document."""
    start = source.index("  function liveInfo() {")
    end = source.index("  const page = ctx.AddSettingsPage", start)
    clock = "undefined" if state == "opening" else '{text:()=>"12:34"}'
    owner = (
        "undefined"
        if state in ("off", "guide", "picker")
        else ("{clock:" + clock + ", muted:" + json.dumps(state == "muted") + "}")
    )
    info = source[start:end].replace(
        "const entry = liveOwner()",
        "const entry = "
        + owner
        + "; const trusted = () => "
        + json.dumps(state != "lost"),
    )
    source = source[:start] + info + source[end:]
    source = source.replace(
        "disabled: !liveOn()", "disabled: " + json.dumps(owner == "undefined")
    )
    if state != "guide":
        source = source.replace(
            'Value("voiceIntroSeen", false)', 'Value("voiceIntroSeen", true)'
        )
    if state == "picker":
        source = source.replace(
            "let showGuide = false, browsing = false",
            "let showGuide = false, browsing = true",
            1,
        )
    return source.replace(
        "  enabled.Changed.Connect(applySound)",
        "  task.defer(settings)\n  enabled.Changed.Connect(applySound)",
    )


def virtual_call(source, profile, state, frame):
    """Rune virtual windows only. Never dispatch OS input or focus requests."""

    def chunk(tag, data):
        return (
            struct.pack(">I", len(data))
            + tag
            + data
            + struct.pack(">I", zlib.crc32(tag + data))
        )

    bg = profile / "backdrop.png"
    bg.write_bytes(
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", 1440, 1000, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress((b"\0" + b"\x50\x60\x70" * 1440) * 1000))
        + chunk(b"IEND", b"")
    )
    events = [{"t": 0.1, "focus": True}]
    if state != "focused":
        events.append({"t": 0.4, "focus": False})
    if state in ("return", "mute", "unmute", "speaker"):
        if not frame:
            raise RuntimeError("No virtual call frame for tap")
        x, y = frame[:2]
        offset = {"return": 20, "mute": 68, "unmute": 68, "speaker": 140}[state]
        events.append({"t": 1.0, "type": "tap", "x": x + offset, "y": y + 22})
        if state == "unmute":
            events.append({**events[-1], "t": 1.35})
    script = profile / "focus.json"
    script.write_text(json.dumps(events), encoding="utf8")
    # There is no WebView in the virtual desktop. Keep the actual focus
    # signal, auxiliary window, button and parent activation path.
    source = feedback_fixture(source, "listening").replace(
        "const trusted = () => true, floating = false;", "const trusted = () => true;"
    )
    start = source.index("  function currentCapture() {")
    end = source.index("  let openingDraft", start)
    source = (
        source[:start]
        + """  const fixtureCall = {live:true,phase:"live",fixture:true,muted:false}
  function currentCapture() { return fixtureCall }
  function fixtureMessage(id, data) {
    if (data.control === "mute" && !fixtureCall.muted) {
      fixtureCall.muted = true
      ctx.services.Toast.Info("Fixture muted")
    } else if (data.control === "unmute" && fixtureCall.muted) {
      fixtureCall.muted = false
      ctx.services.Toast.Info("Fixture muted then resumed")
    }
    syncFloat()
  }
"""
        + source[end:]
    )
    source = source.replace(
        "function trusted(entry) {",
        "function trusted(entry) { if (entry.fixture) return true",
    )
    source = source.replace(
        "function routed(entry) {",
        "function routed(entry) { if (entry.fixture) return true",
    )
    source = source.replace(
        'Embeds.PostMessage(entry.embed, {v:1, control:"return"})',
        'ctx.services.Toast.Info("Fixture Return requested")',
    )
    # Substitute only the missing audio document. The button action,
    # window refresh and read-aloud preference run in the plugin.
    source = (
        source.replace(
            "Embeds.PostMessage(entry.embed, {v:1, control:muted",
            "fixtureMessage(entry.embed, {v:1, control:muted",
        )
        .replace(
            "if (entry?.live) Embeds.PostMessage(entry.embed, {v:1, sounds:",
            "if (entry?.fixture) return; if (entry?.live) Embeds.PostMessage(entry.embed, {v:1, sounds:",
        )
        .replace(
            "    setSound(!enabled.Get())",
            '    setSound(!enabled.Get())\n    ctx.services.Toast.Info("Fixture replies " + enabled.Get())',
        )
    )
    source = source.replace(
        '    const id = await Embeds.CreateAsync({title:"Live cloud"',
        '    if (!release.mini) return; const id = await Embeds.CreateAsync({title:"Live cloud"',
    )
    return source, [
        "--desktop",
        bg,
        "--scale",
        "1",
        "--scene",
        "session",
        "--script",
        script,
        "--at",
        "1.7",
    ]


def check_history_clearance(path, reference=None):
    """At 2x the status is 216 points above the bottom; inspect both flanks."""
    from PIL import Image

    with Image.open(path) as image:
        w, h = image.size
        if (w, h) not in ((1280, 1600), (2560, 1600)):
            raise RuntimeError("Unexpected history render scale")
        # In the pinned sidebar scene a 240-point left rail moves the
        # composer's center by 120 points, i.e. 240 pixels at 2x.
        x = w // 2 + (240 if path.parent.name.startswith("sidebar-") else 0)
        gray = image.convert("L")
        line = [gray.getpixel((i, h - 320)) for i in range(x - 96, x + 97)]
        disc = [i - 96 for i, value in enumerate(line) if abs(value - line[0]) > 8]
        if not disc or abs(disc[0] + disc[-1]) > 4 or len(disc) < 148:
            return False
        if reference:
            # Same filled session and reserved dock, without the overlay.
            # Inspect the entire footprint, including the center where the
            # Return button and label would otherwise hide transcript ink.
            from PIL import ImageChops

            with Image.open(reference) as base:
                area = (12, h - 536, w - 12, h - 222)
                low, high = base.convert("L").crop(area).getextrema()
                diff = ImageChops.difference(gray, base.convert("L")).crop(area)
                ink = diff.getbbox()
                print(
                    "full stack",
                    path.parent.name,
                    "background",
                    low,
                    high,
                    "overlay",
                    ink,
                )
                if high - low > 32 or not ink or ink[1] < 4 or ink[3] > 312:
                    return False
                if (
                    ImageChops.difference(gray, base.convert("L"))
                    .crop((12, 250, w - 12, h - 536))
                    .getbbox()
                ):
                    return False
                image = base.convert("L")
        # Stay inside the transcript even with the session sidebar open.
        # Exclude the centered label and orb, but not their surroundings.
        bands = ((x - 390, x - 96), (x + 96, x + 390))
        for left, right in bands:
            strip = image.crop((left, h - 470, right, h - 246)).convert("L")
            low, high = strip.getextrema()
            if high - low > 32:
                return False
        return True


def render(root, exe, evidence, selection):
    panel = root / "plugins/tui-voice"
    shutil.copytree("gui", panel)
    (panel / "release.js").write_text(
        "module.exports={voices:[],html:undefined,mini:undefined}"
    )
    entry = panel / "init.js"
    original = entry.read_text(encoding="utf8")
    hook = 'ctx.AddCommand({id:"toolbar-mic"'
    if original.count(hook) != 1:
        raise RuntimeError("Unknown Voice entry")
    active = original.replace(
        hook,
        'ctx.AddCommand({id:"toolbar-end",title:"End Live",hidden:true,run(){}});'
        + hook,
    )
    mismatches = []
    labels = {
        "listening": "Listening",
        "thinking": "Thinking",
        "speaking": "Speaking",
        "paused": "Reply paused",
        "muted": "Microphone muted",
        "failure": "Live stopped",
    }
    settings = {
        "guide": "Continue without turning on",
        "picker": "Browse voices",
        "off": "Off. Final speech",
        "opening": "Connecting to the microphone",
        "running": "Mic time 12:34",
        "muted": "Mic paused at 12:34",
        "lost": "Voice disconnected",
    }
    states = ["idle", "typed", "active", "active-typed", "busy", "active-busy"]
    frames = {}
    if selection == "virtual":
        states = ["focused", "blur", "return", "mute", "unmute", "speaker"]
    elif selection == "shortcuts":
        states = [
            "dictate",
            "live",
            "live-chat",
            "rebound",
            "sound",
            "open",
            "escape",
            "reopen",
        ]
    elif selection == "scroll":
        states = ["following", "reading", "growing", "latest", "back"]
    elif selection == "history":
        states = [
            "sidebar",
            "early",
            "later",
            "settled",
            "narrow-end",
            "baseline",
            "filled",
        ]
    elif selection == "1":
        states = list(labels)
    elif selection == "all":
        states.extend(labels)
    elif selection == "menu":
        states = ["nonlocal", "reply", "rated", "stale", "reading"]
    elif selection == "issues":
        states = list(ISSUES)
        labels.update(ISSUES)
    elif selection == "attachments":
        states = ["selected", "removed", "cancelled", "missing", "sent"]
    elif selection == "caret":
        states = ["inside", "range", "end"]
    elif selection in ("settings", "preview"):
        states = (
            list(settings)
            if selection == "settings"
            else ["visible", "closed", "narrow", "listening", "muted", "failure"]
        )
        catalog = json.loads(
            Path("stack/voice-catalog.json").read_text(encoding="utf8")
        )
        settings["picker"] = f"US English · 1 of {len(catalog)}"
        (panel / "release.js").write_text(
            "module.exports="
            + json.dumps(
                {
                    "voices": [
                        {"value": v["id"], "label": v["name"], "lang": v["lang"]}
                        for v in catalog
                    ]
                }
            )
        )
    for mode in [f"{state}-{theme}" for state in states for theme in ("dark", "light")]:
        state, theme = mode.rsplit("-", 1)
        feedback = state in labels
        profile = root / mode
        profile.mkdir()
        env = {k: os.environ[k] for k in ("SystemRoot", "WINDIR", "PATH", "COMSPEC")}
        env.update(
            {
                k: str(profile)
                for k in (
                    "HOME",
                    "USERPROFILE",
                    "APPDATA",
                    "LOCALAPPDATA",
                    "TEMP",
                    "TMP",
                )
            }
        )
        env.update(
            RUNE_DIRS_ROOT=str(profile / "rune"),
            OPENCODE_DISABLE_AUTOUPDATE="1",
            OPENCODE_NO_LOCAL_SERVER="1",
        )
        extra = []
        if selection == "attachments":
            env["VOICE_PICK"] = state
            if state in ("selected", "removed", "sent"):
                (profile / "example.txt").write_text("Synthetic note", encoding="utf8")
            extra = ["--at", "1.2"]
        if "typed" in mode:
            script = profile / "draft.json"
            script.write_text(json.dumps([dict(t=0.1, type="type", text="Draft")]))
            extra = ["--script", script, "--at", "0.6"]
        if "busy" in state or feedback:
            extra = ["--scene", "streaming", "--at", "0.5"]
        source = active if state.startswith("active") else original
        if selection == "shortcuts":
            # Exercise the native shortcut dispatcher without opening a device.
            # Probe only entry to the capture commands; sound and Settings run.
            source = original
            for fn in ("toggle", "toggleLive"):
                marker = f"  function {fn}() {{"
                assert source.count(marker) == 1
                source = source.replace(
                    marker,
                    marker
                    + f'\n    return ctx.services.Toast.Info("Dispatch {fn} observed")\n',
                )
            source = source.replace(
                "    setSound(!enabled.Get())",
                '    setSound(!enabled.Get())\n    ctx.services.Toast.Info("Read aloud now " + enabled.Get())',
            )
            key = {
                "dictate": "v",
                "live": "l",
                "live-chat": "l",
                "rebound": "l",
                "sound": "m",
            }.get(state, "s")
            if state == "rebound":
                source = source.replace('bind: "ctrl+alt+l"', 'bind: "ctrl+alt+j"')

            # Rune's `physical` alone emits only raw scan events. Desktop
            # also matches the translated key from the same press.
            def chord(t, letter):
                return dict(
                    t=t,
                    type="key",
                    name=letter,
                    code="Key" + letter.upper(),
                    cmd=True,
                    ctrl=True,
                    alt=True,
                )

            events = [chord(0.35, key)]
            if state in ("escape", "reopen"):
                events.append(dict(t=0.9, type="key", name="Escape"))
                if state == "reopen":
                    events.append(chord(1.4, "s"))
                else:
                    events.append(dict(t=1.4, type="type", text="After Escape"))
            script = profile / "keys.json"
            script.write_text(json.dumps(events), encoding="utf8")
            extra = ["--script", script, "--at", "1.9" if len(events) > 1 else "0.8"]
            if state == "live-chat":
                extra.extend(["--scene", "session"])
        if selection == "scroll":
            env["VOICE_FILL_HISTORY"] = "1"
            settled = state in ("latest", "back")
            source = feedback_fixture(active, "listening" if settled else "thinking")
            source = source.replace(
                "w:size,h:size,shrink:false",
                'w:size,h:size,shrink:false,radius:size/2,fill:"surface-2"',
            )
            events = []
            if state in ("reading", "growing", "back"):
                events.append(dict(t=3.6, type="wheel", x=290, y=305, dy=420))
            if state == "back":
                events.append(dict(t=9.1, type="wheel", x=290, y=305, dy=-3000))
            at = "10.5" if settled else "7.7" if state == "growing" else "4.8"
            extra = ["--scene", "streaming", "--at", at, "--size", "640x800"]
            if events:
                script = profile / "wheel.json"
                script.write_text(json.dumps(events), encoding="utf8")
                extra.extend(["--script", script])
        if selection == "history":
            # Paint a solid circle in the exact embed footprint: a blank
            # WebView placeholder could conceal overlap with streamed text.
            scene = {
                "sidebar": "sidebar-rows-time-project-server",
                "early": "streaming",
                "later": "streaming",
            }.get(state, "session")
            source = feedback_fixture(
                active, "thinking" if scene != "session" else "listening"
            )
            source = source.replace(
                "w:size,h:size,shrink:false",
                'w:size,h:size,shrink:false,radius:size/2,fill:"surface-2"',
            )
            extra = ["--scene", scene, "--at", "3.5" if state == "later" else "0.5"]
            if state not in ("sidebar", "settled"):
                extra.extend(["--size", "640x800"])
            if state in ("baseline", "filled"):
                env["VOICE_FILL_HISTORY"] = "1"
                extra[3] = "2.5"
                source = source.replace("visible && retained(entry)", "visible && true")
                if state == "baseline":
                    source = source.replace(
                        "const visible = !floating",
                        "const visible = false && !floating",
                    )
        if selection == "virtual":
            if state not in ("focused", "blur") and theme not in frames:
                mismatches.append((mode, "no previous call frame"))
                continue
            source, extra = virtual_call(active, profile, state, frames.get(theme))
        if selection == "caret":
            # Supply only the chat and service facts absent from Home.
            # Keep the native editor, selection APIs and deferred writes.
            start = source.index("  function flush() {")
            end = source.index("  function appendDraft(", start)
            flush = source[start:end].replace(
                "  function flush() {",
                """  function flush() {
    const Sessions = {Routed:()=>({id:"demo"})}, routed = () => true
    const Server = {IsLive:()=>true,CanWrite:()=>true}
""",
            )
            source = source[:start] + flush + source[end:]
            a, b = {"inside": (3, 3), "range": (3, 8), "end": (11, 11)}[state]
            marker = "  enabled.Changed.Connect(applySound)"
            source = source.replace(
                marker,
                marker
                + """
  function waitForTyped(left) {
    if (!left) return
    if (Composer.Text() !== "🎤 My edits") return task.delay(0.05,()=>waitForTyped(left-1))
    const start = %d, stop = %d
    Composer.SetSelection(start,stop)
    function checkSelection(n) {
      if (!n || Composer.Text() !== "🎤 My edits") return
      const range = Composer.Selection()
      if (range.start !== start || range.stop !== stop) return task.delay(0.05,()=>checkSelection(n-1))
      appendDraft({sessionId:"demo",directory:Composer.Directory()},"my words")
    }
    task.delay(0.05,()=>checkSelection(12))
  }
  task.defer(()=>waitForTyped(15))
"""
                % (a, b),
            )
            env["VOICE_CARET"] = state
            script = profile / "draft.json"
            script.write_text(
                json.dumps([dict(t=0.1, type="type", text="🎤 My edits")]),
                encoding="utf8",
            )
            extra = ["--script", script, "--at", "1.6"]
        if selection == "menu":
            extra = ["--scene", "streaming", "--at", "1.2"]
            # Desktop's story is not Source::Live. Keep it as the negative
            # control; for layout only, supply the local service fact in
            # this disposable callback. No server or clipboard is invoked.
            env["VOICE_MENU_STATE"] = state
            if state != "nonlocal":
                start = source.index("  function publicReply(")
                end = source.index("  function replyAction(", start)
                callback = source[start:end]
                if callback.count("Server.IsLocal()") != 1:
                    raise RuntimeError("Unexpected menu locality guard")
                marker = "const chat = Sessions.Routed()"
                if callback.count(marker) != 1:
                    raise RuntimeError("Unexpected menu session lookup")
                lookup = "const Server = {IsLocal:()=>true}; " + marker
                if state == "reading":
                    lookup += """
    if (chat) player = {selected:JSON.stringify([chat.serverId,chat.directory,chat.id,id])}"""
                source = (
                    source[:start] + callback.replace(marker, lookup) + source[end:]
                )
        if feedback:
            source = feedback_fixture(
                original if state == "failure" or state in ISSUES else active, state
            )
        if selection == "settings":
            source = settings_fixture(original, state)
            extra = ["--at", "0.8"]
        if selection == "preview" and not feedback:
            source = settings_fixture(original, "picker")
            # Exercise the real Settings render/refresh loop and Escape.
            # Use an inert preview and report its stop through a test toast.
            source = source.replace(
                "      pageFrame++",
                """      pageFrame++
      if (pageFrame === 1) task.defer(()=>{
        player = {preview:true, playing:true}
        watchPreview(player)
      })""",
            )
            source = source.replace(
                "if (old && old.playing) Audio.Stop()",
                """if (old && old.playing) ctx.services.Toast.Info("Fixture preview released")""",
            )
            extra = ["--at", "2.1"]
            if state == "closed":
                script = profile / "escape.json"
                script.write_text(
                    json.dumps([dict(t=1, type="key", name="Escape")]), encoding="utf8"
                )
                extra.extend(["--script", script])
        if selection == "preview" and (feedback or state == "narrow"):
            extra.extend(["--size", "640x800"])
        entry.write_text(
            source,
            encoding="utf8",
        )
        out, tree = profile / "shot.png", profile / "tree.json"
        transcript = run(
            [
                exe,
                "--snap",
                out,
                "--theme",
                theme,
                "--tree",
                tree,
                "--plugin-dir",
                panel.parent,
                *extra,
            ],
            profile,
            env,
        )
        text = tree.read_text(encoding="utf8")
        if selection == "shortcuts":
            shutil.copyfile(out, evidence / f"shortcut-{mode}.png")
            expected = {
                "dictate": "Dispatch toggle observed",
                "live": "Dispatch toggleLive observed",
                "live-chat": "Dispatch toggleLive observed",
                "rebound": "Choose branch",
                "sound": "Read aloud now true",
                "escape": "After Escape",
            }.get(state, "Reading voice")
            print(
                mode,
                expected,
                text.count(expected),
                "settings",
                text.count("Reading voice"),
                flush=True,
            )
            if expected not in text or (state == "escape" and "Reading voice" in text):
                mismatches.append((mode, expected))
            if state in ("live", "rebound") and (
                "Dispatch toggleLive observed" in text
            ) == ("Choose branch" in text):
                mismatches.append((mode, "expected exactly one action"))
            continue
        if selection == "scroll":
            from PIL import Image, ImageChops

            shutil.copyfile(out, evidence / f"scroll-{mode}.png")
            required = [
                "Toggle microphone",
                "Listening" if settled else "Thinking",
                "End Live" if settled else "Stop",
                "Bottom marker" if settled else "Synthetic history row",
            ]
            missing = [label for label in required if label not in text]
            if not check_history_clearance(out):
                missing.append("clearance")
            compare = {
                "reading": "following",
                "growing": "reading",
                "back": "latest",
            }.get(state)
            delta = None
            if compare:
                # Compare the reading area, not the scrollbar, animated status,
                # composer cursor or jump-to-latest affordance.
                with (
                    Image.open(out) as image,
                    Image.open(evidence / f"scroll-{compare}-{theme}.png") as prior,
                ):
                    diff = ImageChops.difference(
                        image.convert("L"), prior.convert("L")
                    ).crop((32, 280, 920, 824))
                    delta = sum(diff.histogram()[16:])
                    if (state == "reading" and delta < 1000) or (
                        state != "reading" and delta != 0
                    ):
                        missing.append("transcript position")
            print("scroll", mode, "delta", delta, "missing", missing, flush=True)
            if missing:
                mismatches.append((mode, missing))
            continue
        if selection == "history":
            shutil.copyfile(out, evidence / f"history-{mode}.png")
            if state == "baseline":
                if (
                    "Bottom marker" not in text
                    or "Listening" in text
                    or "End Live" not in text
                ):
                    mismatches.append(
                        (mode, "missing filled baseline or incorrect overlay")
                    )
                continue
            clear = check_history_clearance(
                out,
                evidence / f"history-baseline-{theme}.png"
                if state == "filled"
                else None,
            )
            if not clear:
                mismatches.append((mode, "transcript intrudes into Live space"))
            labels_seen = {
                key: text.count(key)
                for key in (
                    "Fix flaky reconnect",
                    "backoff",
                    "Watchdog",
                    "Thinking",
                    "Listening",
                    "End Live",
                    "Stop",
                    "Send",
                    "Start Live",
                    "Toggle microphone",
                )
            }
            print(mode, labels_seen, "clearance", clear, flush=True)
            expected = "Listening" if scene == "session" else "Thinking"
            for label in (
                expected,
                "Toggle microphone",
                "Bottom marker" if state == "filled" else "backoff",
            ):
                if label not in text:
                    mismatches.append((mode, label))
            if state == "filled" and "Return to" not in text:
                mismatches.append((mode, "missing retained-chat control"))
            if "Start Live" in text or (
                "End Live" in text and ("Stop" in text or "Send" in text)
            ):
                mismatches.append((mode, "unexpected Live control"))
            continue
        if selection == "virtual":
            windows = json.loads(text)["windows"]
            print(
                mode,
                windows,
                "Listening",
                text.count("Listening"),
                "Return",
                text.count("Fixture Return requested"),
                flush=True,
            )
            shutil.copyfile(out, evidence / f"virtual-{mode}.png")
            shown = [w for w in windows if w["visible"]]
            if state == "focused":
                if (
                    len(shown) != 1
                    or not shown[0]["focused"]
                    or "Listening" not in text
                ):
                    mismatches.append((mode, "missing focused chat baseline"))
            elif state in ("blur", "mute", "unmute", "speaker"):
                markers = {
                    "blur": [],
                    "mute": ["Fixture muted"],
                    "unmute": ["Fixture muted then resumed"],
                    "speaker": ["Fixture replies true"],
                }[state]
                print("virtual actions", mode, [(m, text.count(m)) for m in markers])
                if any(m not in text for m in markers):
                    mismatches.append((mode, "missing action acknowledgement"))
                if (
                    len(shown) != 2
                    or "Listening" in text
                    or shown[0]["focused"]
                    or not shown[-1]["key"].startswith("plugin-aux-")
                    or shown[-1]["frame"][2:] != [176, 44]
                ):
                    mismatches.append(
                        (mode, "expected one floating call and a hidden main orb")
                    )
                elif state == "blur" and isinstance(shown[-1]["frame"], list):
                    frames[theme] = shown[-1]["frame"]
            elif (
                len(shown) != 1
                or shown[0]["key"] != "main"
                or not shown[0]["focused"]
                or "Listening" not in text
                or "Fixture Return requested" not in text
                or "voice virtual parent focus" not in transcript
            ):
                mismatches.append((mode, "unassisted virtual Return"))
            continue
        if selection == "preview":
            checks = {
                "Browse voices": state != "closed",
                "Playing": state != "closed",
                "Fixture preview released": state == "closed",
            }
            if feedback:
                checks = {labels[state]: True, "Start Live": False, "Stop": True}
            print(mode, {key: text.count(key) for key in checks})
            shutil.copyfile(out, evidence / f"preview-{mode}.png")
            for key, expected in checks.items():
                if (key in text) != expected:
                    mismatches.append((mode, key))
            continue
        if selection == "caret":
            print(mode, "native selection", "native selection verified" in transcript)
            shutil.copyfile(out, evidence / f"caret-{mode}.png")
            if (
                "native selection verified" not in transcript
                or "Send" not in text
                or "Start dictation" not in text
                or any(label in text for label in ("Start Live", "End Live", "Stop"))
            ):
                mismatches.append((mode, "native selection or Send"))
            continue
        if selection == "attachments":
            if f"synthetic attachment queue checked: {state}" not in transcript:
                mismatches.append((mode, "native queue assertion not reached"))
            actions = ("Start dictation", "Start Live", "Send", "Stop", "example.txt")
            print(mode, {key: text.count(key) for key in actions})
            shutil.copyfile(out, evidence / f"attachment-{mode}.png")
            if transcript.count("explicit fixture prompt with example.txt") != int(
                state == "sent"
            ):
                mismatches.append((mode, "unexpected fixture prompt count"))
            if state == "sent":
                if "Start dictation" not in text or "Send" in text:
                    mismatches.append((mode, "composer not cleared"))
                continue
            required = {
                "Start dictation",
                "Send" if state == "selected" else "Start Live",
            }
            if state == "missing":
                # The filename belongs to the refusal toast, not a chip.
                # The native hook checks the empty queue again at 1s.
                if (
                    "Couldn't attach a file" not in text
                    or "cannot find the file" not in text
                ):
                    mismatches.append((mode, "missing file refusal"))
            if state in ("selected", "missing"):
                required.add("example.txt")
            for key in actions:
                if (key in text) != (key in required):
                    mismatches.append((mode, key))
            continue
        if selection == "menu":
            labels_menu = [
                "Copy reply for sharing",
                "Read reply aloud",
                "Helpful (private)",
                "Not helpful (private)",
                "Stop reading",
                "Remove rating (private)",
            ]
            required = set(labels_menu[:4]) if state != "nonlocal" else set()
            if state == "rated":
                required.remove(labels_menu[2])
                required.add(labels_menu[5])
            if state == "reading":
                required.remove(labels_menu[1])
                required.add(labels_menu[4])
            if (
                state in ("rated", "stale")
                and "native rating pick dispatched" not in transcript
            ):
                mismatches.append((mode, "missing native pick"))
            if state == "stale" and "Reply changed. Open its menu again." not in text:
                mismatches.append((mode, "missing stale refusal"))
            print(mode, {key: text.count(key) for key in labels_menu})
            shutil.copyfile(out, evidence / f"menu-{mode}.png")
            for key in labels_menu:
                if (key in text) != (key in required):
                    mismatches.append((mode, key))
            if "Copy message" not in text:
                mismatches.append((mode, "missing native context menu"))
            continue
        if selection == "settings":
            required = [settings[state], "Reading voice", "End Live"]
            if state == "guide":
                required = [
                    "Interrupt a reply",
                    "Choose a voice",
                    "Stay in this chat",
                    "Keep audio on this PC",
                    settings[state],
                ]
            if state == "picker":
                required.extend(["Previous", "Next", "Done", "Preview"])
            print(mode, {key: text.count(key) for key in required})
            shutil.copyfile(out, evidence / f"settings-{mode}.png")
            for key in required:
                if key not in text:
                    mismatches.append((mode, key))
            continue
        if selection == "issues":
            required = ["Live stopped", ISSUES[state], "Dismiss", "Stop"]
            print(mode, {key: text.count(key) for key in required})
            shutil.copyfile(out, evidence / f"issue-{mode}.png")
            for key in required:
                if key not in text:
                    mismatches.append((mode, key))
            for key in ("Listening", "Start Live", "End Live"):
                if key in text:
                    mismatches.append((mode, "unexpected " + key))
            continue
        print(
            mode,
            {
                k: text.count(k)
                for k in (
                    "Start dictation",
                    "Start Live",
                    "End Live",
                    "Toggle microphone",
                    "Draft",
                    "Stop",
                    "Send",
                )
            },
        )
        shutil.copyfile(out, evidence / f"exclusive-{mode}.png")
        if ("Stop" in text or "Send" in text) and (
            "Start Live" in text or "End Live" in text
        ):
            mismatches.append((mode, "waveform alongside Send or Stop"))
        if feedback:
            required = [labels[state], "Stop"]
            required += (
                ["Dismiss", "Check your mic and model"]
                if state == "failure"
                else ["Toggle microphone"]
            )
            print(mode, "required", {key: text.count(key) for key in required})
            for key in required:
                if key not in text:
                    mismatches.append((mode, key))
            if state != "listening" and "Listening" in text:
                mismatches.append((mode, "false Listening"))
            continue
        call = state.startswith("active")
        expected = {"Toggle microphone" if call else "Start dictation"}
        if state == "active":
            expected.add("End Live")
        elif state == "idle":
            expected.add("Start Live")
        if "typed" in mode:
            expected.update(("Draft", "Send"))
        if "busy" in state:
            expected.add("Stop")
        for key in (
            "Start dictation",
            "Start Live",
            "End Live",
            "Toggle microphone",
            "Draft",
            "Stop",
            "Send",
        ):
            if (key in text) != (key in expected):
                mismatches.append((mode, key))
    if mismatches:
        raise RuntimeError(f"Unexpected composer labels: {mismatches}")


def main():
    if (
        os.name != "nt"
        or Path(os.environ["TEMP"]).resolve() != (guard.RUN / "tmp").resolve()
    ):
        raise RuntimeError("Requires guarded Windows scratch")
    guard.rust_admission(18_000_000_000, guard.inventory())
    cargo = guard.RUN / "cache/cargo/bin/cargo.exe"
    if not cargo.is_file():
        raise RuntimeError("Missing guarded Cargo")
    root = Path(tempfile.mkdtemp(dir=guard.RUN / "tmp", prefix="snap-"))
    try:
        repo = root / "repo"
        env = dict(os.environ, GIT_TERMINAL_PROMPT="0")
        run(
            [
                "git",
                "-c",
                "core.autocrlf=false",
                "-c",
                "core.symlinks=false",
                "clone",
                "--quiet",
                "--depth=1",
                "--branch",
                "v2.6.6",
                "https://github.com/anomalyco/opencode.git",
                repo,
            ],
            root,
            env,
        )
        if (
            run(["git", "rev-parse", "HEAD"], repo, env)
            != "bd15a6c20e7fc1af357e209f5627f184e644c40c"
        ):
            raise RuntimeError("Unexpected Desktop revision")
        for name in ("composer", "return", "reply", "offscreen-test"):
            run(
                ["git", "apply", Path(f"native/desktop-{name}.patch").resolve()],
                repo,
                env,
            )
        host = repo / "packages/desktop"
        if (
            "if !rune::is_headless()"
            not in (host / "apps/desktop/src/main.rs").read_text()
        ):
            raise RuntimeError("Missing offscreen guard")
        selection = os.environ.get("VOICE_SNAP_FEEDBACK", "0")
        if selection in ("virtual", "layout"):
            # Headless lib.rs runs one App directly, bypassing windows::launch
            # and its OPEN registry. Keep that exact App's handle for the
            # auxiliary host only. No extra focus or click is synthesized.
            lib = host / "apps/desktop/src/lib.rs"
            main = lib.read_text(encoding="utf8")
            capture = "    let mut ready_handle = Some(app.handle());"
            if main.count(capture) != 1:
                raise RuntimeError("Unknown headless main App")
            lib.write_text(
                main.replace(
                    capture,
                    """    if rune::is_headless() && std::env::args().any(|arg| arg == "--desktop") {
        VOICE_TEST_MAIN.with(|slot| *slot.borrow_mut() = Some(app.handle()));
    }
"""
                    + capture,
                )
                + """
std::thread_local! {
    pub(crate) static VOICE_TEST_MAIN: std::cell::RefCell<Option<rune::AppHandle<App>>> =
        std::cell::RefCell::new(None);
}
""",
                encoding="utf8",
            )
            # Stock headless Desktop renders the auxiliary tree once without
            # registering a Rune window. Route only this disposable --desktop
            # run through Rune's virtual window registry instead.
            aux = host / "apps/desktop/src/plugin_host/aux_windows/mod.rs"
            code = aux.read_text(encoding="utf8")
            marker = "if !crate::headless()\n            && let Some(parent_handle) = app.app_handle()"
            if code.count(marker) != 1:
                raise RuntimeError("Unknown auxiliary window creation branch")
            handle = "app.app_handle().or_else(|| crate::VOICE_TEST_MAIN.with(|s| s.borrow().clone()))"
            code = code.replace(
                "let Some(parent) = app.app_handle()", "let Some(parent) = " + handle
            )
            code = code.replace(
                'let key = entry_key(plugin, "voice-call");',
                'eprintln!("voice virtual Return request"); let key = entry_key(plugin, "voice-call");',
            ).replace(
                "parent.focus();",
                'eprintln!("voice virtual parent focus"); parent.focus();',
            )
            aux.write_text(
                code.replace(
                    marker,
                    """eprintln!("voice virtual creation: {plugin}/{id}, parent={}", app.app_handle().is_some());
        if rune::is_headless()
            && std::env::args().any(|arg| arg == "--desktop")
            && plugin == "tui-voice" && id == "voice-call"
            && let Some(parent_handle) = """
                    + handle,
                ),
                encoding="utf8",
            )
        if selection in ("history", "layout", "scroll"):
            tick = host / "apps/desktop/src/stories/scenes.rs"
            code = tick.read_text(encoding="utf8")
            marker = "pub(crate) fn open_scene(s: &mut App) {"
            assert code.count(marker) == 1
            tick.write_text(
                code.replace(
                    marker,
                    marker
                    + """
    if rune::is_headless() && std::env::var_os("VOICE_FILL_HISTORY").is_some() {
        let rows = (0..24).map(|i| format!("Synthetic history row {i}\\n\\n")).collect::<String>();
        let mut inserted = false;
        for e in s.fixture_run.fixture["stream"]["events"].as_array_mut().unwrap() {
            if e["type"] == "session.text.delta" && !inserted {
                e["data"]["delta"] = format!("{}{}", rows, e["data"]["delta"].as_str().unwrap()).into();
                inserted = true;
            }
            if e["type"] == "session.text.ended" {
                e["data"]["text"] = format!("{}{}", rows, e["data"]["text"].as_str().unwrap()).into();
            }
            if e["type"] == "session.tool.success" && e["data"]["id"] == "call_question_reply" {
                e["data"]["metadata"]["answers"][1][1] = "Bottom marker".into();
            }
        }
    }
""",
                ),
                encoding="utf8",
            )
        if os.environ.get("VOICE_SNAP_FEEDBACK") == "caret":
            tick = host / "apps/desktop/src/tick.rs"
            code = tick.read_text(encoding="utf8")
            marker = "pub(crate) fn poll(s: &mut App, now: f64, tx: &mut Tx) -> bool {"
            if code.count(marker) != 1:
                raise RuntimeError("Unknown Desktop poll hook")
            tick.write_text(
                code.replace(
                    marker,
                    marker
                    + """
    static CHECK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if rune::is_headless() && now > 1.4 && !CHECK.swap(true, std::sync::atomic::Ordering::Relaxed) {
        let expected = "🎤 My edits my words";
        eprintln!("native draft before assertion: {:?} {:?}", s.composer.text, s.composer.range());
        assert_eq!(&s.composer.text[..], expected);
        let range = match std::env::var("VOICE_CARET").unwrap().as_str() {
            "inside" => (5,5), "range" => (5,10), "end" => (expected.len(),expected.len()),
            _ => unreachable!(),
        };
        assert_eq!(s.composer.range(), range);
        eprintln!("native selection verified: {:?}", range);
    }
""",
                ),
                encoding="utf8",
            )
        if os.environ.get("VOICE_SNAP_FEEDBACK") == "attachments":
            send = host / "apps/desktop/src/session/inbox/send.rs"
            code = send.read_text(encoding="utf8")
            fixture = "Source::Fixture => {"
            if code.count(fixture) != 1:
                raise RuntimeError("Unknown fixture send path")
            send.write_text(
                code.replace(
                    fixture,
                    fixture
                    + """
                assert_eq!(std::env::var("VOICE_PICK").unwrap(), "sent");
                assert_eq!(prompt.attachments.len(), 1);
                assert_eq!(prompt.attachments[0].name, "example.txt");
                assert_eq!(prompt.attachments[0].mime, "text/plain");
                assert!(prompt.files.is_empty());
                let path = std::env::current_dir().unwrap().join("example.txt");
                assert_eq!(prompt.attachments[0].path, path.to_string_lossy());
                assert_eq!(prompt.text, format!("Attached file: `{}`", path.display()));
                eprintln!("explicit fixture prompt with example.txt");
""",
                ),
                encoding="utf8",
            )
            tick = host / "apps/desktop/src/tick.rs"
            code = tick.read_text(encoding="utf8")
            marker = "pub(crate) fn poll(s: &mut App, now: f64, tx: &mut Tx) -> bool {"
            if code.count(marker) != 1:
                raise RuntimeError("Unknown Desktop poll hook")
            tick.write_text(
                code.replace(
                    marker,
                    marker
                    + """
    static PICKED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if rune::is_headless() && now > 0.3 && !PICKED.swap(true, std::sync::atomic::Ordering::Relaxed) {
        let mode = std::env::var("VOICE_PICK").unwrap();
        let path = std::env::current_dir().unwrap().join("example.txt");
        assert!(!s.composer_ext.attach.any());
        if mode != "cancelled" { s.attach_path(&path); }
        if matches!(mode.as_str(), "removed" | "selected" | "sent") {
            assert_eq!(s.composer_ext.attach.paths.len(), 1);
            assert_eq!(s.composer_ext.attach.paths[0].name, "example.txt");
            if mode == "removed" { s.composer_ext.attach.as_mut_parts().paths.remove(0); }
        }
        assert_eq!(s.composer_ext.attach.any(), mode == "selected" || mode == "sent");
        use session_view::composer::attachments::{valid_image_bytes, MAX_BYTES};
        let mut image = vec![0; MAX_BYTES + 1];
        image[..8].copy_from_slice(b"\\x89PNG\\r\\n\\x1a\\n");
        image[12..16].copy_from_slice(b"IHDR");
        assert!(valid_image_bytes("image/png", &image[..MAX_BYTES]));
        assert!(!valid_image_bytes("image/png", &image));
        assert!(!valid_image_bytes("image/jpeg", &image[..64]));
        eprintln!("synthetic attachment queue checked: {mode}");
        // A picker result normally arrives via an input event. This
        // synthetic event must also invalidate the cached composer.
        return true;
    }
    static SENT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if rune::is_headless() && now > 0.8 && std::env::var("VOICE_PICK").unwrap() == "sent"
        && !SENT.swap(true, std::sync::atomic::Ordering::Relaxed) {
        assert!(s.composer_ext.attach.any());
        s.send(tx);
        return true;
    }
    if rune::is_headless() && now > 1.0 {
        assert_eq!(s.composer_ext.attach.any(), std::env::var("VOICE_PICK").unwrap() == "selected");
    }
""",
                ),
                encoding="utf8",
            )
        if os.environ.get("VOICE_SNAP_FEEDBACK") == "menu":
            # Test-only: open the host's own drawn context menu, not an OS
            # popup. Use only an assistant message from the built-in fixture.
            tick = host / "apps/desktop/src/tick.rs"
            code = tick.read_text(encoding="utf8")
            marker = "pub(crate) fn poll(s: &mut App, now: f64, tx: &mut Tx) -> bool {"
            if code.count(marker) != 1:
                raise RuntimeError("Unknown Desktop poll hook")
            tick.write_text(
                code.replace(
                    marker,
                    marker
                    + """
    static OPENED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    static PICK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
    if rune::is_headless() && now > 0.3 && !OPENED.load(std::sync::atomic::Ordering::Relaxed)
        && let Some(sid) = s.active_session_id().map(str::to_owned)
        && let Some(mid) = s.transcripts.get(&sid).and_then(|t| t.messages.iter().find_map(|m| match m {
            opencode_kit::model::Message::Assistant(a) if a.completed.is_some() => Some(a.id.clone()),
            _ => None,
        }))
    {
        let mode = std::env::var("VOICE_MENU_STATE").unwrap();
        if matches!(mode.as_str(), "rated" | "stale") {
            if !PICK.swap(true, std::sync::atomic::Ordering::Relaxed) {
                let (role, text) = crate::popup::context::message_role_and_text(s, &sid, &mid).unwrap();
                let items = crate::plugin_host::commands::message_menu_items(s, &sid, &mid, role, &text);
                let key = items.iter().find(|item| item.title == "Helpful (private)").unwrap().key;
                let picked = if mode == "stale" { "Changed fixture text" } else { &text };
                assert!(crate::plugin_host::commands::run_message_menu_item(s, key, &sid, &mid, role, picked, tx));
                eprintln!("native rating pick dispatched");
            }
        }
        if now > 0.7 {
        OPENED.store(true, std::sync::atomic::Ordering::Relaxed);
        let at = session_view::images::menu::MenuAt {session:Some(sid), message:Some(mid), image:None};
        crate::popup::context::show(s, at, (500.0, 240.0).into(), true, tx);
        }
    }
""",
                ),
                encoding="utf8",
            )
        env.update(
            CARGO_HOME=str(root / "cargo"),
            RUSTUP_HOME=str(guard.RUN / "cache/rustup"),
            RUSTUP_TOOLCHAIN="1.99.1",
            RUSTUP_AUTO_INSTALL="0",
            CARGO_INCREMENTAL="0",
            CARGO_TERM_COLOR="never",
            CARGO_TARGET_DIR=str(root / "target"),
        )
        env["PATH"] = str(cargo.parent) + os.pathsep + env["PATH"]
        run(
            [cargo, "fetch", "--locked", "--target", "x86_64-pc-windows-msvc"],
            host,
            env,
        )
        guard.rust_admission(15_000_000_000, guard.inventory())
        env["CARGO_NET_OFFLINE"] = "true"
        run(
            [
                cargo,
                "build",
                "--locked",
                "--offline",
                "--profile",
                "dev-fast",
                "-p",
                "opencode-desktop",
                "--bin",
                "opencode-desktop",
            ],
            host,
            env,
        )
        exe = root / "target/dev-fast/opencode-desktop.exe"
        print(hashlib.sha256(exe.read_bytes()).hexdigest())
        groups = (
            ("scroll", "shortcuts", "history", "virtual", "all", "preview")
            if selection == "layout"
            else (selection,)
        )
        failed = []
        for group in groups:
            case = root / ("case-" + group) if selection == "layout" else root
            if case != root:
                case.mkdir()
            evidence = Path("docs/planning/evidence/rust-pwa")
            if selection == "virtual":
                evidence = evidence / "virtual-actions"
                evidence.mkdir(exist_ok=True)
            if selection == "layout":
                evidence = evidence / "layout-scroll"
                evidence.mkdir(exist_ok=True)
            try:
                render(case, exe, evidence, group)
            except RuntimeError as error:
                if not str(error).startswith("Unexpected composer labels:"):
                    raise
                failed.append((group, str(error)))
        if failed:
            raise RuntimeError(f"Failed render groups: {failed}")
    finally:
        before = shutil.disk_usage(root.parent).free

        def retry(fn, path, error):
            os.chmod(path, stat.S_IWRITE)
            fn(path)

        shutil.rmtree("\\\\?\\" + str(root), onexc=retry)
        print(
            "Removed checkout and target; free bytes delta",
            shutil.disk_usage(root.parent).free - before,
        )


if __name__ == "__main__":
    main()
