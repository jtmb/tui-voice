// Press Voice's real message-box buttons in OpenCode Desktop 2.6.6 or newer, off-screen (Windows only).
//
// Usage (from plugins/tui-voice-gui): VOICE_OFFSCREEN_EXE=<opencode-desktop.exe>
//   node tests/button-press.mjs <out dir> <state>[:<theme>] ...
//   states: idle | recording (mic pressed) | drafted (mic pressed twice: the words are in the message box) |
//           live (Live pressed) | muted (Live, then mic) | ended (Live pressed twice) |
//           device (the helper finds no microphone) | unready (the server half never answers) |
//           opening, writing, starting, stopping (the waits, with a slow stand-in answer) |
//           thinking, speaking (a call whose reply phase is set by the test) |
//           writes (words arrive and are corrected while the microphone is on, after typed text) |
//           says, says-long, sends (a call shows the words being spoken beside the orb) |
//           hover-mic, press-mic, focus-mic, hover-live, press-live, focus-live (pointer or keyboard) |
//           attached (a note but no text: Send must show) |
//           working, working-live (an agent at work with its own tab; Live starts with Ctrl+Alt+L)
//
// Every run also writes <state>-<theme>.<button>.png, the button alone, twice: a waiting one must
// show a turning spinner, and with VOICE_REDUCED=1 everything must hold still. A call
// must leave the tabs above the message box exactly where they were without one.
//
// Real: the app, its script engine, its buttons, gui/ and the click. Stand-in: only the transport to the server half,
// which answers as the local helper would. No microphone, speech engine, server or owner profile is used, and the
// window is never shown. Fails unless the drawn tree and the server's record of the press match the state.
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { spokenTail } from "../src/desktop_channel.ts"

const STATES = {
  idle: { clicks: [], has: ["Start dictation", "Start Live"], not: ["Finish dictation", "Listening"] },
  recording: { clicks: ["voice-mic"], has: ["Finish dictation", "Recording. Press the microphone again to finish."], not: ["Dictation stopped"] },
  drafted: { clicks: ["voice-mic", "voice-mic"], has: ["made-up words", "Start dictation"], not: ["Finish dictation", "Recording."] },
  live: { clicks: ["voice-live"], has: ["Listening", "End Live"], not: ["Live stopped"] },
  muted: { clicks: ["voice-live", "voice-mic"], has: ["Microphone muted"], not: ["Live stopped"] },
  ended: { clicks: ["voice-live", "voice-live"], has: ["Start Live"], not: ["Listening", "Live stopped"] },
  device: { clicks: ["voice-mic"], has: ["Dictation stopped", "Reconnect your microphone"], not: ["Finish dictation"] },
  unready: { clicks: ["voice-mic"], has: ["Voice could not start"], not: ["Finish dictation"] },
  opening: { clicks: ["voice-mic"], has: ["Starting the microphone"], not: ["Finish dictation"], button: "voice-mic", spins: true },
  writing: { clicks: ["voice-mic", "voice-mic"], has: ["Writing your words"], not: ["Finish dictation"], button: "voice-mic", spins: true },
  starting: { clicks: ["voice-live"], has: ["Starting Live", "Cancel Live"], not: ["End Live"], button: "voice-live" },
  stopping: { clicks: ["voice-live", "voice-live"], has: ["Ending Live"], not: ["End Live", "Live stopped"], button: "voice-live", spins: true },
  thinking: { clicks: ["voice-live"], has: ["End Live", "Thinking"], not: ["Live stopped"], button: "voice-live", doing: "thinking" },
  speaking: { clicks: ["voice-live"], has: ["End Live", "Speaking"], not: ["Live stopped"], button: "voice-live", doing: "speaking" },
  // What the server half answers at each poll: [from poll, words so far].
  writes: { clicks: ["voice-mic"], typed: "Note:", polls: [[2, "please open this"], [5, "Please open the Settings page"], [8, "Please open the Settings page and check the colours"]],
    has: ["Note: Please open the Settings page and check the colours", "Finish dictation"], not: ["open this", "Dictation stopped"] },
  says: { clicks: ["voice-live"], away: true, polls: [[2, "what is the"], [5, "What is the weather like tomorrow"]],
    has: ["What is the weather like tomorrow", "Listening", "End Live"], not: ["Live stopped"], empty: true },
  "says-long": { clicks: ["voice-live"], away: true, polls: [[2, spokenTail("Before you change anything, please have a look at the colours that I saved, because yesterday they were gone after I closed the window and opened it again, and after that please also check whether the sidebar still remembers which chat was open last")]],
    has: ["\u2026", "which chat was open last", "Listening"], not: ["Live stopped"], empty: true },
  sends: { clicks: ["voice-live"], away: true, polls: [[2, "What is the weather like tomorrow?", true]], has: ["What is the weather like tomorrow?", "Sending"], not: ["Live stopped"], empty: true },
  "hover-mic": { clicks: [], pointer: ["move", "voice-mic"], has: ["Start dictation"], not: [], button: "voice-mic", unlike: "idle" },
  "press-mic": { clicks: [], pointer: ["down", "voice-mic"], has: ["Start dictation"], not: [], button: "voice-mic", unlike: "hover-mic" },
  "hover-live": { clicks: [], pointer: ["move", "voice-live"], has: ["Start Live"], not: [], button: "voice-live", unlike: "idle" },
  "press-live": { clicks: [], pointer: ["down", "voice-live"], has: ["Start Live"], not: [], button: "voice-live", unlike: "hover-live" },
  "focus-mic": { clicks: [], focus: "voice-mic", has: ["Start dictation"], not: [], button: "voice-mic", unlike: "idle" },
  "focus-live": { clicks: [], focus: "voice-live", has: ["Start Live"], not: [], button: "voice-live", unlike: "idle" },
  working: { clicks: [], scene: "busy-subagents", has: ["Start dictation"], not: ["Start Live"] },
  attached: { clicks: [], attach: true, has: ["made-up note"], not: ["Start Live"] },
  "working-live": { clicks: [], live: true, scene: "busy-subagents", has: ["Listening", "Mute microphone"], not: ["Start Live", "End Live", "Live stopped"] },
}
// Where Send or Stop has the place, the waveform must be gone.
for (const state of ["recording", "drafted", "opening", "writing", "writes", "working", "working-live", "attached"]) STATES[state].send = true
// The pointer stays where it clicked, so a state that shows its own look moves it away first.
Object.assign(STATES.recording, { button: "voice-mic", away: true })
Object.assign(STATES.live, { button: "voice-live", away: true })
Object.assign(STATES.thinking, { away: true })
Object.assign(STATES.speaking, { away: true })
Object.assign(STATES.idle, { button: "voice-live" })
Object.assign(STATES.muted, { button: "voice-mic", away: true })
const output = resolve(process.argv[2] || "")
const runs = process.argv.slice(3).map(arg => { const [state, theme = "dark"] = arg.split(":"); return { state, theme } })
const exe = process.env.VOICE_OFFSCREEN_EXE
if (!process.argv[2] || !runs.length || runs.some(r => !STATES[r.state] || !["dark", "light"].includes(r.theme)))
  throw Error(`Usage: <out dir> <state>[:<theme>] ...; states ${Object.keys(STATES).join(", ")}`)
if (!exe || process.platform !== "win32" || !existsSync(exe)) throw Error("Set VOICE_OFFSCREEN_EXE to opencode-desktop.exe")

mkdirSync(output, { recursive: true })
const root = mkdtempSync(join(tmpdir(), "voice-press-"))
const reduced = process.env.VOICE_REDUCED === "1"
const looks = new Map()
// Every element of the drawn tree with its key and box.
function* boxes(node) {
  if (Array.isArray(node)) { for (const item of node) yield* boxes(item); return }
  if (!node || typeof node !== "object") return
  if (node.key && node.rect) yield [node.key, node.rect]
  for (const value of Object.values(node)) if (value && typeof value === "object") yield* boxes(value)
}
let tabsGap
try {
  const dir = join(root, "plugins", "tui-voice")
  cpSync(resolve("gui"), dir, { recursive: true })
  // A stand-in for the Goal tab: the same kind of capsule, from another plugin.
  const goal = join(root, "plugins", "made-up-goal")
  mkdirSync(goal)
  writeFileSync(join(goal, "plugin.toml"), 'id = "made-up-goal"\nname = "Made-up goal"\nversion = "1.0.0"\ncontract = "1.21"\nentry = "init.js"\n')
  writeFileSync(join(goal, "init.js"), 'module.exports = require("@opencode/plugin").defineWindow(ctx => { ctx.AddComposerPill({ id: "goal", show: () => ({ label: "Goal: made-up work" }) }) })\n')
  const initFile = join(dir, "init.js")
  const source = readFileSync(initFile, "utf8").replace(/\r\n/g, "\n")
  const SERVICES = "const { Embeds, Layout, Server, Composer, Sessions } = ctx.services"
  const HTTP = "const Http = ctx.services.Http"
  const DOING = 'const doing = player?.playing && !player.paused ? "speaking" : thinking ? "thinking" : "listening"'
  const ACTIVITY = 'const activity = player?.playing'
  for (const line of [SERVICES, HTTP, DOING, ACTIVITY]) if (!source.includes(line)) throw Error("gui/init.js changed: " + line)
  for (const { state, theme } of runs) {
    const name = `${state}-${theme}`, wanted = STATES[state]
    const profile = join(root, name)
    mkdirSync(profile)
    writeFileSync(initFile, `const pressState = ${JSON.stringify(state)}, pressWords = ${JSON.stringify(wanted.polls || [])};
let pressCall, pressTurn = 1;
const pressAnswer = body => {
  if (body.op === "start" || body.op === "live") {
    if (body.capture !== "helper") return [400, {}];
    pressCall = { live: body.op === "live", polls: 0 };
    return [200, { key: "made-up", run: "1", turn: "1" }];
  }
  if (body.op === "listen") {
    if (!pressCall) return [403, {}];
    if (pressCall.muted) return [200, { muted: true }];
    if (pressState === "device") return [200, { ended: true, issue: "device" }];
    pressCall.polls++;
    const seen = pressWords.filter(step => step[0] <= pressCall.polls).length;
    const said = seen && seen !== body.seen ? { seen, words: pressWords[seen - 1][1], sending: pressWords[seen - 1][2] } : {};
    return [200, { ...said, listening: pressState !== "opening" && pressState !== "starting", level: 0.2 }];
  }
  if (body.op === "mute") { pressCall.muted = true; return [200, {}]; }
  if (body.op === "unmute") { pressCall.muted = false; return [200, { run: "1", turn: String(++pressTurn) }]; }
  if (body.op === "finish") { pressCall = undefined; return [200, { text: "made-up words" }]; }
  if (body.op === "cancel") { pressCall = undefined; return [200, {}]; }
  return [200, { clones: [] }];
};
const pressServer = {
  IsLocal: () => true, IsLive: () => true, CanWrite: () => true,
  RpcAsync(id, method, input) {
    if (pressState === "unready") return Promise.resolve({ ok: false, status: 503 });
    if (method === "status") return Promise.resolve({ ok: true, status: 200, json: { output: JSON.stringify({ ready: true, desktopPort: 4321, live: true, capture: "helper" }) } });
    const asked = JSON.parse(input.body), [status, body] = pressAnswer(asked);
    const answer = { ok: true, status: 200, json: { output: JSON.stringify({ status, body }) } };
    if ((pressState === "writing" && asked.op === "finish") || (pressState === "stopping" && asked.op === "cancel"))
      return new Promise(resolve => task.delay(30, () => resolve(answer)));
    return Promise.resolve(answer);
  },
};
const pressHttp = { FetchAsync: () => Promise.resolve({ ok: true, status: 200, json: { token: "made-up-token" } }) };
` + source
      .replace(SERVICES, "const { Embeds, Layout, Composer, Sessions } = ctx.services; const Server = pressServer" +
        (wanted.attach ? "; task.delay(1, () => Composer.AttachNote({ title: 'made-up note', text: 'made-up note' }))" : ""))
      .replace(HTTP, "const Http = pressHttp")
      .replace(ACTIVITY, wanted.doing ? `const activity = "${wanted.doing === "speaking" ? "Speaking" : "Thinking"}"; void player?.playing` : ACTIVITY)
      .replace(DOING, wanted.doing ? `const doing = "${wanted.doing}"` : DOING))
    const env = { OPENCODE_NO_LOCAL_SERVER: "1", OPENCODE_DISABLE_AUTOUPDATE: "1", RUNE_DIRS_ROOT: profile }
    // Desktop's own microphone shows only where the Hex app is installed: not here.
    env.SEER_HEX = join(profile, "no-hex")
    for (const k of ["SystemRoot", "WINDIR", "PATH", "COMSPEC"]) env[k] = process.env[k]
    for (const k of ["HOME", "USERPROFILE", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA", "OPENCODE_CONFIG_DIR", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) env[k] = profile
    const script = join(profile, "actions.json"), png = join(output, `${name}.png`), treeFile = join(profile, "tree.json")
    const events = wanted.clicks.map((key, i) => ({ t: 1.5 + i * 1.5, type: "click", key }))
    if (wanted.typed) events.unshift({ t: 0.3, type: "type", text: wanted.typed })
    let last = events.at(-1)?.t ?? 1
    if (wanted.away) events.push({ t: last += 0.4, type: "move", x: 30, y: 400 })
    if (wanted.live) events.push({ t: last += 0.5, type: "key", name: "l", cmd: true, alt: true })
    if (wanted.focus) events.push({ t: last += 0.6, focus_key: wanted.focus, ring: true })
    if (wanted.pointer) events.push({ t: last += 0.6, type: wanted.pointer[0], key: wanted.pointer[1] })
    writeFileSync(script, JSON.stringify(events))
    let at = last + (state === "unready" ? 12 : 3)
    const draw = (file, time, extra) => {
      const res = spawnSync(exe, ["--snap", file, "--theme", theme, "--size", process.env.VOICE_SIZE || "1160x800", "--plugin-dir", join(root, "plugins"),
        "--scene", wanted.scene || "session", "--at", String(time), ...(reduced ? ["--prefer", "reduce-motion"] : []),
        ...(events.length ? ["--script", script] : []), ...extra],
      { env, cwd: profile, windowsHide: true, timeout: 60000, encoding: "utf8" })
      if (process.env.VOICE_DEBUG) console.log(String(res.stdout).slice(-1500), String(res.stderr).slice(-2500))
      if (res.status !== 0) throw res.error || Error(`${name}: ${(res.stderr || "").slice(-600)}`)
    }
    // Presses are answered in real time, so a loaded computer needs a later look.
    let tree, missing, extra
    for (let look = 0; look < 3; look++) {
      if (look) at += 4
      draw(png, at, ["--tree", treeFile])
      tree = readFileSync(treeFile, "utf8")
      missing = wanted.has.filter(text => !tree.includes(text))
      extra = wanted.not.filter(text => tree.includes(text))
      if (!missing.length && !extra.length) break
    }
    if (process.env.VOICE_TREE_DIR) writeFileSync(join(process.env.VOICE_TREE_DIR, `${name}.tree.json`), tree)
    if (missing.length || extra.length || tree.includes("Stopped drawing"))
      throw Error(`${name}: missing ${JSON.stringify(missing)}, unexpected ${JSON.stringify(extra)}`)
    const box = new Map(boxes(JSON.parse(tree)))
    const tabs = box.get("activity-lane"), composer = box.get("composer")
    if (!tabs || !composer || !tree.includes("Goal: made-up work")) throw Error(`${name}: the tabs above the message box are not drawn`)
    const gap = Math.round(composer[1] - tabs[1] - tabs[3])
    tabsGap ??= gap
    if (gap !== tabsGap || gap < 0 || gap > 16) throw Error(`${name}: the tabs stand ${gap} above the message box, not ${tabsGap}`)
    // Owner reports 2026-12-30 and rules.md: the microphone stands beside Send, and the blue waveform, Send and
    // Stop share one place. The waveform must cover all of Send, or not be there at all.
    const mic = box.get("voice-mic"), send = box.get("submit"), cover = box.get("voice-over-send"), blue = box.get("voice-live")
    if (!mic || !send) throw Error(`${name}: no microphone or no Send`)
    const room = Math.round(send[0] - mic[0] - mic[2])
    if (room < 0 || room > 12) throw Error(`${name}: the microphone stands ${room} from Send, not beside it`)
    if (!!cover !== !!blue || !!blue === !!wanted.send) throw Error(`${name}: ${blue ? "the waveform shows where Send belongs" : "the waveform is missing"}`)
    if (blue && (cover[0] > send[0] - 1 || cover[1] > send[1] - 1 || cover[0] + cover[2] < send[0] + send[2] + 1 || cover[1] + cover[3] < send[1] + send[3] + 1 ||
        Math.abs(blue[0] + blue[2] / 2 - send[0] - send[2] / 2) > 0.6 || Math.abs(blue[1] + blue[3] / 2 - send[1] - send[3] / 2) > 0.6)) // Centres: a pressed button shrinks.
      throw Error(`${name}: Send shows beside the waveform: ${send} / ${cover}`)
    const orb = box.get("audio"), words = box.get("words")
    if (wanted.empty) {
      if (!words || words[1] + words[3] > orb[1]) throw Error(`${name}: the spoken words are not above the orb`)
      const text = box.get("words-text")
      if (!text || text[0] < words[0] || text[0] + text[2] > words[0] + words[2] + 1 || text[1] + text[3] > words[1] + words[3] + 1 || words[0] < 0 || words[1] < 0)
        throw Error(`${name}: the spoken words run out of their box ${text} / ${words}`)
    }
    if (orb && orb[3] > 40 && orb[1] + orb[3] > tabs[1]) throw Error(`${name}: the orb covers the tabs`)
    if (wanted.button) {
      const look = [0, 0.37].map((later, i) => {
        const file = join(output, `${name}.${wanted.button}${i ? "-later" : ""}.png`)
        draw(file, at + later, ["--crop", wanted.button])
        return readFileSync(file)
      })
      looks.set(name + wanted.button, look[0])
      if (state === "idle") {
        const file = join(output, `${name}.voice-mic.png`)
        draw(file, at, ["--crop", "voice-mic"])
        looks.set(name + "voice-mic", readFileSync(file))
      }
      const changes = !look[0].equals(look[1])
      if (wanted.spins && !reduced && !changes) throw Error(`${name}: the button holds still`)
      if (reduced && changes) throw Error(`${name}: the button moves although motion is reduced`)
      const other = wanted.unlike && looks.get(`${wanted.unlike}-${theme}${wanted.button}`)
      if (wanted.unlike && !other) throw Error(`${name}: draw ${wanted.unlike}:${theme} first, to compare the two`)
      if (other?.equals(look[0])) throw Error(`${name}: looks the same as ${wanted.unlike}`)
    }
    console.log(name, "ok")
  }
} finally {
  if (process.env.VOICE_KEEP_ROOT) console.log("kept", root)
  else rmSync(root, { recursive: true, force: true, maxRetries: 3 })
}
