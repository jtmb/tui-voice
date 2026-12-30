// Off-screen captures of the Voice Settings page on Desktop 2.6.6 (Windows only), for the visual review against the
// Kanban visual standard (card 12.5, subtask mxx6umjj-a-9s94mh). A private copy of gui/ has its two transport lines
// (the window's Server and Http services) replaced with made-up answers, and a scratch profile per capture; the copy
// opens its own page with Layout.OpenSettings("voice"). No speech stack, microphone or audio device is used, the
// window is never shown and the owner's profile is never read. Pattern: plugins/plugin-logs/tests/page-appearance.mjs.
// Usage (from plugins/tui-voice-gui): VOICE_OFFSCREEN_EXE=<opencode-desktop.exe> node tests/settings-appearance.mjs
//   <out dir> <state>[:<theme>] ...
//   states: guide (first visit: the guide) | populated (guide seen, a library with one clone) | clone (the clone is the
//           reading voice: Remove shows) | confirm (Remove pressed: the delete confirmation) | browsing (the voice
//           picker) | empty (no clones yet) | error (the library read fails) | narrow (populated at 820 wide) |
//           lower (populated, scrolled to the page's end with a synthetic wheel event: Live conversation and Shortcuts) |
//           live (lower, with Live on: the Status row and its End Live button. Live is owned by an embed that cannot
//           run off-screen, so liveOn() answers true and the Live entry is a stand-in with a made-up 1:15 mic clock)
//   theme:  dark (default) | light
// Writes <state>-<theme>.png and fails unless the drawn tree shows the state's expected text and no "Stopped drawing".
// VOICE_TREE_DIR keeps each tree, VOICE_KEEP_ROOT the scratch folder.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const output = resolve(process.argv[2] || "")
const STATES = ["guide", "populated", "clone", "confirm", "browsing", "empty", "error", "narrow", "lower", "live",
  // The two message-box buttons, in a chat instead of the Settings page.
  "box", "boxtyped", "boxbusy", "boxopening", "boxrecording", "boxstarting", "boxcall", "boxmuted", "boxnarrow", "boxdraft"]
const runs = process.argv.slice(3).map((arg) => { const [state, theme = "dark"] = arg.split(":"); return { state, theme } })
if (!process.argv[2] || !runs.length || runs.some((r) => !STATES.includes(r.state) || !["dark", "light"].includes(r.theme))) {
  throw Error(`Usage: <out dir> <state>[:<theme>] ...; states ${STATES.join(", ")}; themes dark, light`)
}
const exe = process.env.VOICE_OFFSCREEN_EXE
if (!exe || process.platform !== "win32") throw Error("Requires reviewed Windows Desktop 2.6.6 offscreen tooling (VOICE_OFFSCREEN_EXE)")
// The reviewed 2.6.6 build, executable and its library (the one the other plugins' 2.6.6 captures pin).
const sha = (file) => createHash("sha256").update(readFileSync(file)).digest("hex")
if (sha(exe) !== "03133456be9031ada603d87f7870cfbf937683bb932ed18cd2a9184672f1469c" ||
    sha(exe.replace(/\.exe$/i, ".dll")) !== "f03a099f7c0edc8242440ab5b764c938c85ce4c3fea2c651c099d6eb81fd13d9") throw Error("Wrong Desktop build")

const expected = {
  guide: "Ready to try Voice?", populated: "Choose a clone under Reading voice", clone: "Remove",
  confirm: "Delete the selected clone and its recording?", browsing: "Browse voices", empty: "Clones recorded in the terminal Voice settings appear here",
  error: "Library unavailable", narrow: "Choose a clone under Reading voice", lower: "Voice settings", live: "End Live",
  box: "Start Live", boxtyped: "Start dictation", boxbusy: "Start dictation", boxopening: "Starting the microphone", boxrecording: "Finish dictation",
  boxstarting: "Cancel Live", boxcall: "End Live", boxmuted: "Unmute microphone", boxnarrow: "Start Live", boxdraft: "Start Live",
}
const BOX = { boxopening: "opening", boxrecording: "recording", boxstarting: "starting", boxcall: "listening", boxmuted: "listening muted" }
const CLONES = [{ value: "clone:demo-1", label: "Demo clone" }]

mkdirSync(output, { recursive: true })
const root = mkdtempSync(join(tmpdir(), "voice-look-"))
try {
  const dir = join(root, "plugins", "tui-voice")
  cpSync(resolve("gui"), dir, { recursive: true })
  const initFile = join(dir, "init.js")
  const source = readFileSync(initFile, "utf8").replace(/\r\n/g, "\n")
  // The transport lines and the page-open point, replaced: everything else is the real window half.
  const SERVER = "const { Embeds, Layout, Server, Composer, Sessions } = ctx.services"
  const HTTP = "const Http = ctx.services.Http"
  const OPEN = "  enabled.Changed.Connect(applySound)"
  const INTRO = 'ctx.services.Store.Value("voiceIntroSeen", false)'
  const VOICE = 'ctx.services.Store.Value("voice", "heart")'
  const BROWSE = "let showGuide = false, browsing = false"
  const LIVE_ON = "const liveOn = () => Array.from(entries.values()).some(entry => entry.live)"
  const LIVE_OWNER = "  function liveInfo() {\n    const entry = liveOwner()\n    if (!entry) return \"Off. Final speech goes to the selected model, which may be remote.\"\n    if (!trusted(entry)) return \"Voice disconnected. End Live and try again.\""
  for (const line of [SERVER, HTTP, OPEN, INTRO, VOICE, BROWSE, LIVE_ON, LIVE_OWNER]) {
    if (!source.includes(line)) throw Error(`gui/init.js changed: update the capture's stand-in (${line})`)
  }

  for (const { state, theme } of runs) {
    const name = `${state}-${theme}`
    const profile = join(root, name)
    mkdirSync(profile)
    const clones = state === "empty" ? [] : CLONES
    const FIXTURES = `const captureState = ${JSON.stringify(state)};
const captureClones = ${JSON.stringify(clones)};
const captureServer = {
  IsLocal: () => true, IsLive: () => true, CanWrite: () => true,
  RpcAsync(id, method, input) {
    if (method === "status") return Promise.resolve({ ok: true, status: 200, json: { output: JSON.stringify({ ready: true, desktopPort: 4321 }) } });
    const body = JSON.parse(input.body);
    if (body.op === "clones" && captureState === "error") return Promise.resolve({ ok: false, status: 500, json: { message: "made-up failure" } });
    const answer = body.op === "clones" ? { clones: captureClones } : {};
    return Promise.resolve({ ok: true, status: 200, json: { output: JSON.stringify({ status: 200, body: answer }) } });
  },
};
const captureHttp = { FetchAsync: () => Promise.resolve({ ok: true, status: 200, json: { token: "made-up-token" } }) };
`
    const seen = state !== "guide"
    const after = state === "confirm" ? '; setTimeout(() => { confirmClone = voice.Get(); page.Refresh() }, 300)' : ""
    const live = state === "live"
    const patched = FIXTURES + source
      .replace(LIVE_ON, live ? "const liveOn = () => true" : LIVE_ON)
      .replace(LIVE_OWNER, live ? "  function liveInfo() {\n    const entry = { muted: true, clock: { text: () => \"1:15\" } }" : LIVE_OWNER)
      .replace(SERVER, "const { Embeds, Layout, Composer, Sessions } = ctx.services; const Server = captureServer")
      .replace(HTTP, "const Http = captureHttp")
      .replace(INTRO, `ctx.services.Store.Value("voiceIntroSeen", ${seen})`)
      .replace(VOICE, `ctx.services.Store.Value("voice", ${JSON.stringify(state === "clone" || state === "confirm" ? "clone:demo-1" : "heart")})`)
      .replace(BROWSE, `let showGuide = false, browsing = ${state === "browsing"}`)
      .replace(OPEN, `  setTimeout(() => { Layout.OpenSettings("voice")${after} }, 0)\n` + OPEN)
    const box = state.startsWith("box")
    // The real slot, with only the phase made up.
    const BOX_STATE = "  function composerState() {\n"
    if (!source.includes(BOX_STATE)) throw Error("gui/init.js changed: update the capture's stand-in (composerState)")
    writeFileSync(initFile, !box ? patched : patched.replace(/  setTimeout\(\(\) => \{ Layout\.OpenSettings.*\n/, "")
      .replace(BOX_STATE, BOX[state] ? BOX_STATE + `    return ${JSON.stringify(BOX[state])}\n` : BOX_STATE))
    const env = { OPENCODE_NO_LOCAL_SERVER: "1", OPENCODE_DISABLE_AUTOUPDATE: "1", RUNE_DIRS_ROOT: profile }
    env.SEER_HEX = join(profile, "no-hex") // Without the Hex app Desktop draws no microphone of its own.
    for (const k of ["SystemRoot", "WINDIR", "PATH", "COMSPEC"]) env[k] = process.env[k]
    for (const k of ["HOME", "USERPROFILE", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA", "OPENCODE_CONFIG_DIR", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) env[k] = profile
    const png = join(output, `${name}.png`)
    const script = join(profile, "actions.json")
    // A wheel scroll over the page (negative dy scrolls down), as plugins/orchestration-plugin/tests/gui-appearance.mjs.
    if (state === "lower" || live) writeFileSync(script, JSON.stringify([{ t: 1.2, type: "scroll", x: 800, y: 500, dy: -1600 }]))
    if (state === "boxtyped") writeFileSync(script, JSON.stringify([{ t: 1, type: "click", key: "composer" }, { t: 1.2, type: "ime", commit: "Typed words" }]))
    const scripted = state === "lower" || live || state === "boxtyped"
    const res = spawnSync(exe, ["--snap", png, "--theme", theme, "--size", state === "narrow" ? "820x800" : state === "boxnarrow" ? "560x800" : "1160x800",
      "--plugin-dir", join(root, "plugins"), "--scene", state === "boxdraft" ? "draft" : box && state !== "boxbusy" ? "session" : "streaming", "--at", scripted ? "2" : "1", "--tree", join(profile, "tree.json"),
      ...(scripted ? ["--script", script] : [])],
    { env, cwd: profile, windowsHide: true, timeout: 30000, encoding: "utf8" })
    console.log(name, res.status)
    if (process.env.VOICE_DEBUG) console.log(String(res.stdout).slice(-1500), String(res.stderr).slice(-2500))
    if (res.status !== 0) throw res.error || Error((res.stderr || "").slice(-400))
    if (!existsSync(png) || statSync(png).size === 0) throw Error(`No capture written for ${name}`)
    const tree = readFileSync(join(profile, "tree.json"), "utf8")
    if (process.env.VOICE_TREE_DIR) writeFileSync(join(process.env.VOICE_TREE_DIR, `${name}.tree.json`), tree)
    if (!tree.includes(expected[state])) throw Error(`Missing ${expected[state]} in ${name}`)
    if ((state === "boxtyped" || state === "boxbusy") && tree.includes("Start Live")) throw Error(`Live is offered in ${name}`)
    if (tree.includes("Stopped drawing")) throw Error(`The page stopped drawing in ${name}`)
  }
} finally {
  if (process.env.VOICE_KEEP_ROOT) console.log("kept", root)
  else rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
