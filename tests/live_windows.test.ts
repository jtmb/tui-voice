/**
 * Live Conversation on Windows: the stop channel and the TTS tree kill.
 *
 * Node has no SIGUSR1 on Windows, so the helper publishes a token-protected
 * loopback endpoint and the plugin asks it to stop there. These tests exercise
 * that client against a real listener and check that a helper's whole process
 * tree really ends, which is what stops a detached PowerShell player.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { TUI_VOICE_BINDS } from "../src/keybinds.ts"
import { readFileSync } from "node:fs"
import {
  killTree,
  readStopDescriptor,
  sendStop,
  stopHelper,
  type StopDescriptor,
} from "../src/helper_control.ts"

const tuiSource = readFileSync(new URL("../tui.tsx", import.meta.url), "utf8")
const helperSource = readFileSync(new URL("../voice_helper.py", import.meta.url), "utf8")

const TOKEN = "0123456789abcdef0123456789abcdef"

function within<T>(promise: Promise<T>, ms = 5000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), ms)
    promise.then(value => { clearTimeout(timer); resolve(value) },
      error => { clearTimeout(timer); reject(error) })
  })
}

function descriptorFile(descriptor: unknown): {dir: string; path: string} {
  const dir = mkdtempSync(join(tmpdir(), "tui-voice-stop-"))
  const path = join(dir, "live.ctl")
  writeFileSync(path, typeof descriptor === "string" ? descriptor : JSON.stringify(descriptor))
  return {dir, path}
}

test("the helper stop endpoint receives the token and the stop line", async () => {
  const received: string[] = []
  let sawStop!: () => void
  const stopped = new Promise<void>(resolve => { sawStop = resolve })
  const server = createServer(socket => {
    socket.setEncoding("utf8")
    let data = ""
    socket.on("data", chunk => {
      data += chunk
      if (data.includes("stop\n")) {
        received.push(data)
        sawStop()
        socket.end()
      }
    })
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as any).port
  const {dir, path} = descriptorFile({host: "127.0.0.1", port, token: TOKEN, pid: 42})
  try {
    const sent = await sendStop(path)
    assert.equal(sent, true)
    await within(stopped)
    assert.equal(received.length, 1)
    assert.equal(received[0], `token ${TOKEN}\nstop\n`)
  } finally {
    server.close()
    rmSync(dir, {recursive: true, force: true})
  }
})

test("a closed loopback port reports the stop undelivered and stopHelper kills the helper", async () => {
  // Reserve then close a port so it is closed when the stop is attempted.
  const probe = createServer()
  await new Promise<void>(resolve => probe.listen(0, "127.0.0.1", resolve))
  const port = (probe.address() as any).port
  await new Promise<void>(resolve => probe.close(() => resolve()))
  const {dir, path} = descriptorFile({host: "127.0.0.1", port, token: TOKEN, pid: 4242})
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
    stdio: "ignore", windowsHide: true,
  })
  try {
    await within(new Promise<void>(resolve => child.once("spawn", () => resolve())))
    assert.equal(await sendStop(path), false, "connect/write failure is not a delivered stop")
    assert.equal(await stopHelper(child, path, {graceMs: 50}), "killed")
    const code = await within(new Promise<number | null>(resolve => child.once("exit", resolve)), 10000)
    assert.notEqual(code, null)
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill("SIGKILL") } catch {}
    }
    rmSync(dir, {recursive: true, force: true})
  }
})

test("an unreadable or remote endpoint is refused instead of guessed", async () => {
  const {dir, path} = descriptorFile({host: "10.0.0.5", port: 9, token: TOKEN})
  const short = descriptorFile({host: "127.0.0.1", port: 9, token: "short"})
  const broken = descriptorFile("{not json")
  try {
    assert.equal(readStopDescriptor(path), null, "a non-loopback host is never dialled")
    assert.equal(await sendStop(path), false)
    assert.equal(readStopDescriptor(short.path), null)
    assert.equal(readStopDescriptor(broken.path), null)
    assert.equal(readStopDescriptor(join(dir, "missing.ctl")), null)
    assert.equal(await sendStop(join(dir, "missing.ctl")), false)
  } finally {
    rmSync(dir, {recursive: true, force: true})
    rmSync(short.dir, {recursive: true, force: true})
    rmSync(broken.dir, {recursive: true, force: true})
  }
})

test("killTree ends a real helper process so a detached player cannot outlive it", async () => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
    stdio: "ignore", windowsHide: true,
  })
  try {
    await within(new Promise<void>(resolve => child.once("spawn", () => resolve())))
    killTree(child)
    const code = await within(new Promise<number | null>(resolve => child.once("exit", resolve)), 10000)
    assert.notEqual(code, null)
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill("SIGKILL") } catch {}
    }
  }
})

test("a delayed kill never signals a helper which has already exited", () => {
  let killed = 0
  const fake = (exitCode: number | null) => ({
    pid: 424242, exitCode, signalCode: null,
    kill: () => { killed++ },
  }) as any
  killTree(fake(0), false)
  assert.equal(killed, 0, "an exited child is left alone even on a delayed timer")
  killTree(fake(null), false)
  assert.equal(killed, 1)
})

test("Live stop and TTS stop use the control endpoint, with SIGUSR1 only on POSIX", () => {
  const capture = tuiSource.slice(tuiSource.indexOf("function liveCapture"),
    tuiSource.indexOf("function configureLiveMode"))
  // The starting event carries the endpoint; the stop uses it on Windows.
  assert.match(capture, /if \(typeof event\.control === "string"\) control = event\.control/)
  assert.match(capture, /if \(WINDOWS\) \{/)
  assert.match(capture, /stopHelperChild\(child, control, \{/)
  assert.match(capture, /graceMs: LIVE_STOP_GRACE_MS/)
  // POSIX keeps SIGUSR1 and it is never reached on Windows.
  assert.match(capture, /try \{ child\.kill\("SIGUSR1"\) \} catch \{\}/)
  const windows = capture.slice(capture.indexOf("if (WINDOWS) {"), capture.indexOf("try { child.kill(\"SIGUSR1\")"))
  assert.doesNotMatch(windows, /\.kill\(/)

  // Live speech stops the helper's own player first, then the tree.
  const speech = tuiSource.slice(tuiSource.indexOf("function stopLiveSpeech"),
    tuiSource.indexOf("function liveCapture"))
  assert.match(speech, /stopHelperChild\(child, state\.control\)/)
  assert.match(speech, /killTree\(child\)/)

  // The helper still publishes the endpoint and accepts the listen command.
  assert.match(helperSource, /starting\["control"\] = control\.endpoint/)
  assert.match(helperSource, /def listen\(/)
  assert.match(helperSource, /STACK_COMMANDS = \("dictate", "listen"/)
})

test("Live never writes read-aloud and dictation completion always resolves", () => {
  const live = tuiSource.slice(tuiSource.indexOf("function stopLiveSpeech"),
    tuiSource.indexOf("async function toggleMute"))
  assert.doesNotMatch(live, /writeReadAloud|saveSetting\("readAloud"/)
  assert.doesNotMatch(live, /setMuted\(!readAloudEnabled\(\)\)/)
  assert.match(tuiSource, /ownedMode\.setMuted\(liveMuted\(\)\)/)
  assert.match(tuiSource, /const \[liveMuted, setLiveMuted\] = createSignal\(false\)/)

  // Mute while Live is on routes to Live and returns before the read-aloud gate.
  const mute = tuiSource.slice(tuiSource.indexOf("async function toggleMute"),
    tuiSource.indexOf("function interruptSpeech"))
  assert.match(mute, /if \(livePreparing\(\) \|\| liveMode\?\.busy\)/)
  assert.ok(mute.indexOf("setLiveMuted(muted)") < mute.indexOf("writeReadAloud"))

  // A cancelled or failed dictation resolves `finished`, so Live start cannot hang.
  const cancel = tuiSource.slice(tuiSource.indexOf("function cancelDictation"),
    tuiSource.indexOf("function finishDictation"))
  assert.match(cancel, /cancelDictationTurn\(turn,/)
  assert.doesNotMatch(cancel, /\.kill\(/, "the exported turn cancel owns the signal")
  assert.match(tuiSource, /finished: Promise<void>/)
  assert.match(tuiSource, /await dictation\.finished/)

  // Ordinary read-aloud is suppressed only for replies Live owns.
  assert.match(tuiSource, /!liveMode\?\.ownsMessage\(event\?\.data\?\.assistantMessageID\)/)
  assert.doesNotMatch(tuiSource, /liveMode\?\.sessionID !== event\?\.data\?\.sessionID/)
})

test("Live is off by default, tabbed, and bound to Ctrl+Alt+L", () => {
  assert.match(tuiSource, /const \[liveEnabled, setLiveEnabled\] = createSignal\(false\)/)
  assert.match(tuiSource, /id: "tui\.voice\.live"/)
  // Ctrl+Alt+L stays the default; since 2026-12-04 it is the shared, rebindable
  // `live` voice action (keybinds.ts TUI_VOICE_BINDS.live).
  assert.match(tuiSource, /id: "tui\.voice\.live",[\s\S]*?bind: liveBinds\[0\] \?\? false/)
  assert.deepEqual([...TUI_VOICE_BINDS.live], ["ctrl+alt+l"])
  assert.match(tuiSource, /tabOf\("tui", "live"\)/)
  assert.match(tuiSource, /id: "liveSilence"/)
  assert.match(tuiSource, /liveMode\?\.checkRoute\(\)/)
  assert.match(tuiSource, /\["listen", "--threshold"/)
})

test("a stop descriptor is parsed strictly", () => {
  const good: StopDescriptor = {host: "::1", port: 1234, token: TOKEN}
  const {dir, path} = descriptorFile(good)
  try {
    assert.deepEqual(readStopDescriptor(path), good)
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
})
