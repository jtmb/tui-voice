import {test} from "node:test"
import assert from "node:assert/strict"
import {
  LIVE_CLOUD_WARNING,
  liveCloudWarning,
  liveDestinationDetail,
  liveDestinationLabel,
} from "../src/live_destination.ts"

const cloud = {cloud: true, baseURL: "https://api.example.com/v1", providerID: "deepseek", modelID: "deepseek-flash"}
const local = {cloud: false, baseURL: "http://127.0.0.1:8080/v1", providerID: "local", modelID: "chat"}

test("a cloud destination warns that turns and replies leave while audio stays local", () => {
  const warning = liveCloudWarning(cloud)
  assert.ok(warning)
  assert.match(warning, /deepseek\/deepseek-flash/)
  assert.match(warning, /remotely/)
  assert.match(warning, /finalized speech turns and replies are sent/i)
  assert.match(warning, /audio/i)
  assert.match(warning, /stay on this machine/i)
  assert.match(warning, /Whisper/)
  assert.match(warning, /Kokoro/)
  assert.match(LIVE_CLOUD_WARNING, /finalized speech turns and replies are sent/i)
})

test("a loopback or not-yet-checked destination shows no cloud warning", () => {
  assert.equal(liveCloudWarning(local), null)
  assert.equal(liveCloudWarning(null), null)
})

test("the Live settings row names a cloud model and still says audio is local", () => {
  assert.equal(liveDestinationLabel(cloud), "Cloud · deepseek/deepseek-flash")
  assert.equal(liveDestinationLabel({cloud: true}), "Cloud")
  assert.equal(liveDestinationLabel(local), "This machine")
  assert.equal(liveDestinationLabel(null), "Not checked")

  const cloudDetail = liveDestinationDetail(cloud)
  assert.match(cloudDetail, /deepseek\/deepseek-flash is remote/)
  assert.match(cloudDetail, /leave this machine/)
  assert.match(cloudDetail, /audio and speech processing stay local/i)

  const localDetail = liveDestinationDetail(local)
  assert.match(localDetail, /Local endpoint/)
  assert.match(localDetail, /stay on this machine/)
  assert.doesNotMatch(localDetail, /remote|Cloud/)
  assert.match(liveDestinationDetail(null), /Start Live once/)
})
