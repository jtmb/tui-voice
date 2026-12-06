// Run the documented standalone Node and Python suites against one bundle.
// This command does not build, install, open Desktop, or use an audio device.
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const cwd = fileURLToPath(new URL("../", import.meta.url))
const probe = { cwd, encoding: "utf8", windowsHide: true, timeout: 15_000 }
const windows = process.platform === "win32"
const python = (windows ? [["python"], ["py", "-3"]] : [["python3"], ["python"]])
  .find(([exe, ...args]) => spawnSync(exe, [...args, "--version"], probe).status === 0)
if (!python) throw new Error("Python 3 is required to run the voice checks.")

const stack = spawnSync(python[0], [...python.slice(1), "-B", "voice_config.py", "--python"], probe)
if (stack.status !== 0 || !stack.stdout.trim()) throw new Error("Could not resolve the voice-stack Python.")
const bundle = realpathSync(resolve(
  process.env.TUI_VOICE_GUI_BUNDLE ??
    join(process.env.TUI_VOICE_BUILD_DIR ?? join(cwd, "dist"), "gui-experimental.cjs"),
))
if (bundle !== realpathSync(join(dirname(bundle), "gui-experimental.cjs")))
  throw new Error("The suites need the same gui-experimental.cjs file.")
console.log("Desktop bundle SHA-256:", createHash("sha256").update(readFileSync(bundle)).digest("hex"))
const scratch = mkdtempSync(join(tmpdir(), "voice-check-"))
const env = {
  ...process.env,
  TUI_VOICE_BUILD_DIR: dirname(bundle),
  TUI_VOICE_GUI_BUNDLE: bundle,
  TUI_VOICE_LOG_DIR: join(scratch, "logs"),
  TUI_VOICE_ASR_SOCKET: join(scratch, "asr.sock"),
  TUI_VOICE_TTS_SOCKET: join(scratch, "tts.sock"),
  // The settings/cache and scratch paths, not the model paths, are disposable.
  ...(windows ? { LOCALAPPDATA: join(scratch, "local") } : {
    XDG_RUNTIME_DIR: scratch,
    XDG_STATE_HOME: join(scratch, "state"),
  }),
  TMP: scratch, TEMP: scratch, TMPDIR: scratch,
  GUI_HARNESS_EVIDENCE_DIR: join(scratch, "gui"),
  PYTHONDONTWRITEBYTECODE: "1", PYTHONUTF8: "1",
}
delete env.VOICE_DESKTOP_SOURCE_PROBE

function run(label, exe, args) {
  console.log(`${label}: ${exe === process.execPath ? "node" : "<voice stack Python>"} ${args.join(" ")}`)
  const result = spawnSync(exe, args, { cwd, env, windowsHide: true, stdio: "inherit", timeout: 360_000 })
  if (result.error) console.error(result.error.message)
  console.log(`${label} exit: ${result.status ?? `unavailable (${result.signal ?? "launch failure"})`}`)
  return result.status === 0
}

try {
  const tests = readdirSync(join(cwd, "tests")).filter(f => /\.test\.(?:ts|mjs)$/.test(f)).sort()
  if (!tests.length) throw new Error("No Node tests found.")
  const node = run("Node", process.execPath, ["--test", ...tests.map(f => `tests/${f}`)])
  const py = run("Python", stack.stdout.trim(), ["-B", "-m", "unittest", "discover", "-s", "tests", "-p", "test_*.py"])
  if (!node || !py) process.exitCode = 1
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}
