// The Desktop build installer on made-up app folders: no real app, process or profile is touched (-NoProcess).
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"

const script = fileURLToPath(new URL("../tools/install_desktop_build.ps1", import.meta.url))
const skip = process.platform === "win32" ? false : "Windows only"

function setup(t, { built = "2.6.6" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "voice-install-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const make = (name, version, body) => {
    const dir = join(root, name)
    mkdirSync(dir)
    writeFileSync(join(dir, "version.txt"), version)
    writeFileSync(join(dir, "opencode-desktop.exe"), body + " exe")
    writeFileSync(join(dir, "opencode-desktop.dll"), body + " dll")
    return dir
  }
  const app = make("app", "2.6.6", "signed"), stage = make("stage", built, "patched"), backup = join(root, "backup")
  const run = (...args) => {
    const r = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, ...args, "-App", app, "-Backup", backup, "-NoProcess"],
      { encoding: "utf8", windowsHide: true })
    return { code: r.status, out: r.stdout + r.stderr }
  }
  return { app, stage, backup, run, dll: () => readFileSync(join(app, "opencode-desktop.dll"), "utf8") }
}

test("install backs up the stock files, swaps both, and restore puts them back", { skip }, (t) => {
  const s = setup(t)
  assert.match(s.run("-Status").out, /installed: stock 2\.6\.6/)
  const done = s.run("-Install", "-WithoutUpdates", "-Stage", s.stage)
  assert.equal(done.code, 0, done.out)
  assert.equal(s.dll(), "patched dll")
  assert.equal(readFileSync(join(s.backup, "opencode-desktop.dll"), "utf8"), "signed dll")
  assert.match(s.run("-Status").out, /installed: voice 2\.6\.6/)
  assert.ok(!existsSync(join(s.app, "voice-next")) && !existsSync(join(s.app, "voice-previous")))
  // A second build over the first must not replace the stock backup with a patched file.
  writeFileSync(join(s.stage, "opencode-desktop.dll"), "patched again")
  assert.equal(s.run("-Install", "-WithoutUpdates", "-Stage", s.stage).code, 0)
  assert.equal(readFileSync(join(s.backup, "opencode-desktop.dll"), "utf8"), "signed dll")
  assert.equal(s.run("-Restore").code, 0)
  assert.equal(s.dll(), "signed dll")
})

test("a build that would turn updates off is refused unless that is asked for", { skip }, (t) => {
  const s = setup(t)
  const r = s.run("-Install", "-Stage", s.stage)
  assert.equal(r.code, 1)
  assert.match(r.out, /turns OpenCode's updates off/)
  assert.equal(s.dll(), "signed dll")
  assert.ok(!existsSync(s.backup))
})

test("a build for another version is refused and nothing changes", { skip }, (t) => {
  const s = setup(t, { built: "2.6.5" })
  const r = s.run("-Install", "-WithoutUpdates", "-Stage", s.stage)
  assert.equal(r.code, 1)
  assert.match(r.out, /The build is 2\.6\.5 but 2\.6\.6 is installed/)
  assert.equal(s.dll(), "signed dll")
  assert.ok(!existsSync(s.backup))
})

test("an app that does not start is rolled back to the previous files", { skip }, (t) => {
  const s = setup(t)
  writeFileSync(join(s.app, "fail-start"), "")
  const r = s.run("-Install", "-WithoutUpdates", "-Stage", s.stage)
  assert.equal(r.code, 1)
  assert.match(r.out, /Put the previous app back/)
  assert.equal(s.dll(), "signed dll")
  assert.match(s.run("-Status").out, /installed: stock/)
})

test("an unrecognised app is left alone, and an old backup never replaces a newer app", { skip }, (t) => {
  const s = setup(t)
  assert.equal(s.run("-Install", "-WithoutUpdates", "-Stage", s.stage).code, 0)
  writeFileSync(join(s.app, "opencode-desktop.dll"), "someone else")
  assert.match(s.run("-Install", "-WithoutUpdates", "-Stage", s.stage).out, /neither the stock app nor a build/)
  writeFileSync(join(s.app, "version.txt"), "2.6.7")
  const r = s.run("-Restore")
  assert.equal(r.code, 1)
  assert.match(r.out, /The backup is 2\.6\.6 but 2\.6\.7 is installed/)
  assert.equal(s.dll(), "someone else")
})
