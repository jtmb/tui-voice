// A harmless stand-in for `voice_helper.py listen`: it opens no microphone.
// argv: <pidFile> [mode]. It starts one long-lived grandchild (its "recorder",
// like the helper's ffmpeg), records the grandchild's PID in <pidFile>, reports
// it as the helper does ({"event":"capture","pid":N}), prints the startup
// events and waits until it is killed.
//   mode "normal"   (default) as above.
//   mode "crash"    after "listening", the helper exits on its own and leaves
//                   the recorder running, like a crashed helper.
//   mode "stubborn" the recorder ignores SIGTERM (POSIX), like a hung ffmpeg.
//   mode "crash-early" exits right after starting the recorder, before it
//                   reports anything (the pid goes only to <pidFile>.early).
import { spawn } from "node:child_process"
import { basename, dirname } from "node:path"

const [pidFile, mode = "normal"] = process.argv.slice(2)
// The grandchild writes its own PID file only once it is running (and, when
// stubborn, once its SIGTERM handler is installed), so the test never signals
// it before it can show the behaviour under test.
const ready = `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`
const body = mode === "stubborn"
  ? `process.on("SIGTERM", () => {}); ${ready} setInterval(() => {}, 1000)`
  : `${ready} setInterval(() => {}, 1000)`
// It must outlive its parent exactly like the helper's ffmpeg (started by
// Python's subprocess) would. Windows: `detached` keeps it out of Node's
// kill-on-close job object, so only a real tree kill (`taskkill /T`) ends it.
// POSIX: not detached, so it stays in the helper's process group, as ffmpeg
// does; killing only the helper orphans it, a group signal ends it.
// Its last argument is the run's marker (the unique temp folder name holding
// <pidFile>), as a whole argument, so test cleanup can prove identity exactly.
const marker = basename(dirname(pidFile))
const grandchild = spawn(process.execPath, ["-e", body, marker], {
  stdio: "ignore", windowsHide: true, detached: process.platform === "win32",
})
grandchild.unref()
if (mode === "crash-early") {
  // Exit straight after starting the recorder, before telling the owner about
  // it; only the test learns its pid, through a side file.
  (await import("node:fs")).writeFileSync(`${pidFile}.early`, String(grandchild.pid))
  process.exit(4)
}
const out = value => process.stdout.write(JSON.stringify(value) + "\n")
out({ event: "starting" })
out({ event: "capture", pid: grandchild.pid, bound: false })
out({ event: "listening", device: "fixture" })
if (mode === "crash") setTimeout(() => process.exit(3), 200)
else setInterval(() => {}, 1000)
