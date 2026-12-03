import { test } from "node:test"
import assert from "node:assert/strict"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  appendBoundedLine,
  rotateIfOversized,
  SETUP_LOG_MAX_BYTES,
  VOICE_LOG_MAX_BYTES,
} from "../src/log_rotation.ts"

function scratch(): string {
  return mkdtempSync(join(tmpdir(), "tui-voice-log-rotation-"))
}

function text(file: string): string[] {
  return readFileSync(file, "utf8").split("\n").filter(Boolean)
}

test("voice.log rolls at its cap and keeps the newest line with one backup", () => {
  assert.equal(VOICE_LOG_MAX_BYTES, 1_000_000)
  const root = scratch()
  try {
    const file = join(root, "voice.log")
    const cap = 512
    for (let index = 0; index < 40; index++) {
      appendBoundedLine(file, `${JSON.stringify({ source: "plugin", index })}\n`, cap)
    }
    assert.ok(statSync(file).size <= cap + 80)
    assert.ok(existsSync(`${file}.1`))
    assert.ok(!existsSync(`${file}.2`))
    const active = text(file).map((line) => JSON.parse(line) as { index: number })
    assert.equal(active.at(-1)?.index, 39)
    const backup = text(`${file}.1`).map((line) => JSON.parse(line) as { index: number })
    assert.ok(backup.length > 0)
    assert.ok(backup.every((entry) => Number.isInteger(entry.index)))
    const retained = [...backup, ...active].map((entry) => entry.index)
    assert.deepEqual(
      retained,
      Array.from({ length: retained.length }, (_, i) => i + 40 - retained.length),
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test("setup.log rotates before a new installer run and has one backup", () => {
  assert.equal(SETUP_LOG_MAX_BYTES, 2_000_000)
  const root = scratch()
  try {
    const file = join(root, "setup.log")
    const cap = 256
    writeFileSync(file, "installer output\n".repeat(30))
    assert.equal(rotateIfOversized(file, cap), true)
    assert.equal(existsSync(file), false)
    assert.equal(existsSync(`${file}.1`), true)
    assert.equal(text(`${file}.1`).length, 30)
    writeFileSync(file, "next run\n")
    assert.equal(rotateIfOversized(file, cap), false)
    assert.equal(text(file)[0], "next run")
    assert.ok(statSync(`${file}.1`).size <= cap + 512)
    assert.ok(!existsSync(`${file}.2`))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
