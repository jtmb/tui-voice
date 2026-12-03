/**
 * The TUI's stop/cancel sequencing, driven at runtime with fake children.
 *
 * `tui.tsx` cannot be imported by `node --test` (TSX plus the host plugin
 * loader), so the two pieces W11d could only source-pin live in
 * `src/voice_control.ts`: cancelling a dictation turn always resolves it, and a
 * helper stop which cannot be written to its endpoint kills the tree instead of
 * leaving OFF waiting.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn, type ChildProcess } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type Server, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { cancelDictationTurn, stopVoiceHelper } from "../src/voice_control.ts"

const TOKEN = "0123456789abcdef0123456789abcdef"

function fakeChild() {
  const signals: (NodeJS.Signals | undefined)[] = []
  const child = {
    pid: 4242,
    exitCode: null,
    signalCode: null,
    kill(signal?: NodeJS.Signals) { signals.push(signal); return true },
    // Simulate a helper which exits as soon as its stop is delivered, so the
    // grace timer is cleared instead of lingering over the test process.
    once(event: string, listener: () => void) {
      if (event === "exit") setImmediate(listener)
      return child
    },
  }
  return {child: child as unknown as ChildProcess, signals}
}

function within<T>(promise: Promise<T>, ms = 10000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), ms)
    promise.then(value => { clearTimeout(timer); resolve(value) },
      error => { clearTimeout(timer); reject(error) })
  })
}

async function endpointFile(accept: (socket: Socket) => void): Promise<{
  server: Server; sockets: Set<Socket>; dir: string; path: string
}> {
  const sockets = new Set<Socket>()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    accept(socket)
  })
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as {port: number}).port
  const dir = mkdtempSync(join(tmpdir(), "tui-voice-control-"))
  const path = join(dir, "voice.ctl")
  writeFileSync(path, JSON.stringify({host: "127.0.0.1", port, token: TOKEN}))
  return {server, sockets, dir, path}
}

async function closeEndpoint(endpoint: {server: Server; sockets: Set<Socket>; dir: string}): Promise<void> {
  for (const socket of endpoint.sockets) socket.destroy()
  await new Promise<void>(resolve => endpoint.server.close(() => resolve()))
  rmSync(endpoint.dir, {recursive: true, force: true})
}

function sleeper(): ChildProcess {
  return spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
    stdio: "ignore", windowsHide: true,
  })
}

test("cancelling a dictation turn signals the helper once and resolves the turn", async () => {
  const {child, signals} = fakeChild()
  let finishes = 0
  let resolveFinished!: () => void
  const finished = new Promise<void>(resolve => { resolveFinished = resolve })
  const expected: ChildProcess[] = []
  const turn = {
    cancelled: false,
    child: child as ChildProcess | null,
    finish: () => { finishes += 1; resolveFinished() },
  }
  cancelDictationTurn(turn, value => expected.push(value))
  assert.equal(turn.cancelled, true)
  assert.deepEqual(signals, ["SIGTERM"])
  assert.equal(turn.child, null)
  assert.deepEqual(expected, [child])
  await within(finished)
  assert.equal(finishes, 1)
})

test("cancelling a turn with no helper still resolves so Live cannot wait forever", async () => {
  let finishes = 0
  const turn = {
    cancelled: false,
    child: null,
    finish: () => { finishes += 1 },
  }
  cancelDictationTurn(turn, () => assert.fail("no helper to expect"))
  assert.equal(turn.cancelled, true)
  assert.equal(finishes, 1)
})

test("an undelivered stop kills the helper tree and marks the exit first", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tui-voice-control-"))
  const missing = join(dir, "never-published.ctl")
  const child = sleeper()
  const expected: ChildProcess[] = []
  try {
    await within(new Promise<void>(resolve => child.once("spawn", () => resolve())))
    const outcome = await stopVoiceHelper(child, missing, {
      onKill: target => expected.push(target),
    })
    assert.equal(outcome, "killed")
    assert.deepEqual(expected, [child])
    const code = await within(new Promise<number | null>(resolve => child.once("exit", resolve)))
    assert.notEqual(code, null)
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill("SIGKILL") } catch {}
    }
    rmSync(dir, {recursive: true, force: true})
  }
})

test("a delivered stop is not killed while its grace runs", async () => {
  const endpoint = await endpointFile(socket => {
    socket.on("error", () => {})
    socket.on("data", () => socket.end())
  })
  const {child, signals} = fakeChild()
  const expected: ChildProcess[] = []
  try {
    const outcome = await stopVoiceHelper(child, endpoint.path, {
      graceMs: 60000,
      onKill: target => expected.push(target),
    })
    assert.equal(outcome, "stopped")
    assert.deepEqual(signals, [], "a delivered stop leaves the helper to exit")
    assert.deepEqual(expected, [])
  } finally {
    await closeEndpoint(endpoint)
  }
})

test("a delivered stop which never exits is killed once its grace expires", async () => {
  const endpoint = await endpointFile(socket => {
    socket.on("error", () => {})
    socket.on("data", () => socket.end())
  })
  const child = sleeper()
  const expected: ChildProcess[] = []
  try {
    await within(new Promise<void>(resolve => child.once("spawn", () => resolve())))
    const outcome = await stopVoiceHelper(child, endpoint.path, {
      graceMs: 30,
      onKill: target => expected.push(target),
    })
    assert.equal(outcome, "stopped")
    const code = await within(new Promise<number | null>(resolve => child.once("exit", resolve)))
    assert.notEqual(code, null)
    assert.deepEqual(expected, [child])
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      try { child.kill("SIGKILL") } catch {}
    }
    await closeEndpoint(endpoint)
  }
})
