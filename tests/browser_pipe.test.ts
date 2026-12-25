import { test } from "node:test"
import assert from "node:assert/strict"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { randomUUID } from "node:crypto"
import { openBrowserPipe } from "../src/browser_pipe.ts"

const absent = join(tmpdir(), `absent-voice-${randomUUID()}`)
const config = { bridge: absent, python: absent, helper: absent, run: 1n, turn: 1n }

test("reject nonlocal launch hints and invalid stream identifiers before opening pipes", () => {
  for (const override of [{ helper: "voice_helper.py" }, { python: "python" },
    { bridge: "bridge" }, { run: -1n }, { turn: 1n << 64n }]) {
    assert.throws(() => openBrowserPipe({ ...config, ...override }, "draft",
      () => assert.fail(), () => assert.fail()), /Invalid local/)
  }
})

test("missing executables close both pipe handles and report one failure", { timeout: 5000 }, async () => {
  const failure = Promise.withResolvers<void>()
  let count = 0
  const pipe = openBrowserPipe(config, "live", () => assert.fail("unexpected event"), () => {
    count++
    failure.resolve()
  })
  await failure.promise
  await pipe.cancel()
  await assert.rejects(pipe.write(new Uint8Array(32)), /closed/)
  await assert.rejects(pipe.finish(), /closed/)
  assert.equal(count, 1)
})
