// Run the documented standalone Node and Python suites.
// This command does not build, install, open Desktop, or use an audio device.
import { spawnSync } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const cwd = fileURLToPath(new URL("../", import.meta.url))
const probe = { cwd, encoding: "utf8", windowsHide: true, timeout: 15_000 }
const windows = process.platform === "win32"
const python = (windows ? [["python"], ["py", "-3"]] : [["python3"], ["python"]])
  .find(([exe, ...args]) => spawnSync(exe, [...args, "--version"], probe).status === 0)
if (!python) throw new Error("Python 3 is required to run the voice checks.")

const stack = spawnSync(python[0], [...python.slice(1), "-B", "voice_config.py", "--python"], probe)
if (stack.status !== 0 || !stack.stdout.trim()) throw new Error("Could not resolve the voice-stack Python.")
const scratch = mkdtempSync(join(tmpdir(), "voice-check-"))
const env = {
  ...process.env,
  TUI_VOICE_LOG_DIR: join(scratch, "logs"),
  TUI_VOICE_ASR_SOCKET: join(scratch, "asr.sock"),
  TUI_VOICE_TTS_SOCKET: join(scratch, "tts.sock"),
  // The settings/cache and scratch paths, not the model paths, are disposable.
  ...(windows ? { LOCALAPPDATA: join(scratch, "local") } : {
    XDG_RUNTIME_DIR: scratch,
    XDG_STATE_HOME: join(scratch, "state"),
  }),
  TMP: scratch, TEMP: scratch, TMPDIR: scratch,
  PYTHONDONTWRITEBYTECODE: "1", PYTHONUTF8: "1",
}
// The interpreter was resolved above. An inherited interpreter override
// makes the installer's synthetic user-owned venv look "external" instead,
// skipping its ownership checks. Never use real user config in fixtures.
for (const key of Object.keys(env)) {
  if (/^TUI_VOICE_(?:PYTHON|ASR_PYTHON|TTS_PYTHON|CONFIG)$/i.test(key)) delete env[key]
}
env.TUI_VOICE_CONFIG = join(scratch, "config.json")

function run(label, exe, args) {
  const runtime = exe === process.execPath ? "node" : label === "Rust" ? "<Python>" : "<voice stack Python>"
  console.log(`${label}: ${runtime} ${args.join(" ")}`)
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
  const panel = run("Panel", process.execPath, ["tools/panel_smoke.cjs"])
  const rust = run("Rust", python[0], [...python.slice(1), "-B", "tools/check_rust.py"])
  if (!node || !py || !panel || !rust) process.exitCode = 1
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}
