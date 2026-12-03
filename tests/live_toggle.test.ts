import { test } from "node:test"
import assert from "node:assert/strict"
import { liveToggleAction } from "../src/live_toggle.ts"

test("an idle Off Live toggle starts", () => {
  assert.equal(liveToggleAction({preparing: false, busy: false, enabled: false}), "start")
})

test("a start which is still preparing is stopped instead of started twice", () => {
  assert.equal(liveToggleAction({preparing: true, busy: false, enabled: false}), "stop")
  assert.equal(liveToggleAction({preparing: true, busy: true, enabled: true}), "stop")
})

test("busy listening, transcribing, thinking and speaking phases stop", () => {
  for (const enabled of [false, true]) {
    assert.equal(liveToggleAction({preparing: false, busy: true, enabled}), "stop")
  }
})

test("an On state with no busy run still stops so the UI can return to Off", () => {
  assert.equal(liveToggleAction({preparing: false, busy: false, enabled: true}), "stop")
})
