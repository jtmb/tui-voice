import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
// The window half loads this file as CommonJS even though the package is ESM.
const file = new URL("../gui/composer-controls.js", import.meta.url)
const loaded = { exports: {} }
new Function("module", "exports", readFileSync(file, "utf8"))(loaded, loaded.exports)
const { composerControls, microphoneClock } = loaded.exports

test("microphone time excludes opening and muted intervals and starts fresh per call",()=>{
  let now=0
  const clock=microphoneClock(()=>now)
  now=30000
  assert.equal(clock.text(),"0:00")
  clock.running(true)
  now+=61900
  clock.running(true)
  assert.equal(clock.text(),"1:01")
  clock.running(false)
  now+=600000
  assert.equal(clock.text(),"1:01")
  clock.running(true)
  now+=100
  assert.equal(clock.text(),"1:02")
  assert.equal(microphoneClock(()=>now).text(),"0:00")
})

test("draft changes the available action, never submits it", () => {
  for (const text of ["typed", "dictated", "你好"]) {
    assert.deepEqual(composerControls(text, false, false), {mic:"dictate", right:"native"})
    assert.deepEqual(composerControls(text, false, true), {mic:"finish", right:"native"})
    assert.deepEqual(composerControls(text, true, false), {mic:"mute", right:"native"})
  }
  assert.equal(composerControls("", false, false).right, "live")
  assert.equal(composerControls("  ", false, false).right, "live")
  assert.equal(composerControls("", false, true).right, "native")
  assert.equal(composerControls("", false, false, true).right, "native")
  assert.deepEqual(composerControls("", true, false, true), {mic:"mute", right:"native"})
  assert.deepEqual(composerControls("", true, false), {mic:"mute", right:"end-live"})
})
