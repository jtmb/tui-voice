// Prove the Desktop recording path with real speech and no microphone.
//
//   node tools/helper_capture_smoke.mjs
//
// Real: the server channel, the helper process, its recorder (ffmpeg), its stop
// channel and the local speech engine. Stand-in: only the input device. The
// recorder reads a sentence spoken by the local voice instead of a microphone.
// The last part speaks to a chat that is working, through the same Live code as
// the plugin; there the chat itself is a stand-in with the stock server's API.
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"
import { desktopChannel } from "../src/desktop_channel.ts"
import { openHelperPipe } from "../src/helper_pipe.ts"
import { nativeDraft } from "../src/native_draft.ts"
import { nativeLiveContext } from "../src/native_live_ctx.ts"

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const probe = process.platform === "win32" ? ["python", "py"] : ["python3", "python"]
const python = probe.map(exe => spawnSync(exe, ["-B", join(root, "voice_config.py"), "--python"],
  { encoding: "utf8", windowsHide: true, timeout: 15_000 })).find(r => r.status === 0 && r.stdout.trim())?.stdout.trim()
if (!python) throw Error("The local speech stack is not installed.")

const scratch = mkdtempSync(join(tmpdir(), "voice-capture-smoke-"))
const wav = join(scratch, "speech.wav"), helper = join(scratch, "helper.py")
const literal = value => JSON.stringify(value)
writeFileSync(helper, `import sys
sys.path.insert(0, ${literal(root)})
import audio_backend, voice_helper
audio_backend.capture_args = lambda device, streaming=False: ["-re", "-i", ${literal(wav)}, "-af", "apad"]
voice_helper.choose_mic = lambda requested=None: ("stand-in device", None)
voice_helper.main()
`)
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const turns = []
let shown = []
let drafts, channel
try {
  const made = spawnSync(python, ["-B", "-c", `import base64, sys
sys.path.insert(0, ${literal(root)})
import voice_helper
voice = voice_helper.cold_voice().speak("Please open the project and run the tests, then tell me which of them failed and why.")
open(${literal(wav)}, "wb").write(base64.b64decode(voice["wav"]))
`], { encoding: "utf8", windowsHide: true, timeout: 120_000 })
  assert.equal(made.status, 0, made.stderr)
  drafts = nativeDraft("https://voice.invalid", (_run, _turn, emit, fail, mode, source) => {
    assert.equal(source, "helper")
    return openHelperPipe({ python, helper }, mode, emit, fail)
  })
  let working
  channel = desktopChannel("https://voice.invalid", drafts, undefined, async (...chat) => working ? working(...chat) : ({
    async prompt(text) { turns.push(text) }, async speak() {}, stopSpeech() {},
  }))
  const call = async body => {
    const answer = await channel.handle([Buffer.from(JSON.stringify(body))])
    const text = await answer.text()
    return { status: answer.status, ...(text ? JSON.parse(text) : {}) }
  }
  async function listen(key, until) {
    let peak = 0, seen = 0
    shown = []
    const begin = Date.now()
    while (Date.now() - begin < 60_000) {
      const state = await call({ op: "listen", key, seen })
      assert.equal(state.status, 200)
      assert.ok(!state.ended, "recording ended early: " + state.issue)
      peak = Math.max(peak, state.level ?? 0)
      // What the window would show at this moment, before anything is final.
      if (state.words !== undefined) { seen = state.seen; if (state.words && !state.sending) shown.push(state.words) }
      if (await until(state)) return peak
      await wait(200)
    }
    assert.fail("no answer in 60 seconds")
  }

  let started = Date.now()
  const draft = await call({ op: "start", capture: "helper" })
  assert.equal(draft.status, 200)
  let heard = 0
  const peak = await listen(draft.key, state => {
    if (state.listening && !heard) heard = Date.now()
    return heard && Date.now() - heard > 6500
  })
  assert.ok(shown.length > 1, "no words while recording")
  console.log("dictation, while speaking: " + shown.join(" | "))
  const finished = await call({ op: "finish", key: draft.key })
  assert.equal(finished.status, 200)
  assert.match(finished.text, /open the project and run the tests/i)
  assert.ok(peak > .01, "the orb had no level")
  console.log(`dictation: recording after ${heard - started} ms, peak level ${peak.toFixed(3)}, words: ${finished.text}`)

  started = Date.now()
  const live = await call({ op: "live", capture: "helper", session: "ses_fixture", directory: root })
  assert.equal(live.status, 200)
  await listen(live.key, () => turns.length > 0)
  assert.match(turns.join(" "), /open the project and run the tests/i)
  assert.ok(shown.length > 1, "no words while speaking")
  console.log("live, while speaking: " + shown.join(" | "))
  console.log(`live: first turn after ${Date.now() - started} ms, words: ${turns.join(" ")}`)
  assert.equal((await call({ op: "mute", key: live.key })).status, 200)
  const hushed = await call({ op: "listen", key: live.key })
  assert.deepEqual([hushed.status, hushed.muted, hushed.words || ""], [200, true, ""])
  assert.equal((await call({ op: "unmute", key: live.key })).turn, "2")
  assert.equal((await call({ op: "cancel", key: live.key })).status, 200)
  console.log("live: mute, unmute and end released the recorder")

  // A chat whose agent is working: the spoken turn joins the running reply.
  const model = { providerID: "local", id: "chat" }, sent = [], events = []
  let wake, busy = true, seq = 0
  const event = (type, data = {}) => { events.push({ type, id: "ev-" + ++seq, data: { sessionID: "ses_working", ...data }, durable: { seq } }); wake?.() }
  working = nativeLiveContext({
    session: {
      async get() { return { id: "ses_working", location: { directory: root }, model,
        time: { created: 1, updated: 1, idle: 500, ...(busy ? { busy: 900 } : {}) } } },
      async prompt(input) { sent.push(input); return { id: input.id, sessionID: "ses_working" } },
    },
    provider: { async get() { return { data: { id: "local", settings: { baseURL: "http://localhost:8080" } } } } },
    model: { async list() { return { data: [{ providerID: "local", id: "chat", enabled: true, variants: [] }] } } },
    event: { async *subscribe({ signal }) {
      signal.addEventListener("abort", () => wake?.(), { once: true })
      while (!signal.aborted) {
        if (events.length) yield events.shift()
        else await new Promise(resolve => { wake = resolve })
      }
    } },
  })
  started = Date.now()
  const second = await call({ op: "live", capture: "helper", session: "ses_working", directory: root, model })
  assert.equal(second.status, 200, second.reason)
  await listen(second.key, () => sent.length > 0)
  assert.match(sent[0].text, /open the project and run the tests/i)
  assert.deepEqual([sent[0].delivery, sent[0].resume, busy], ["steer", false, true])
  console.log(`working chat: words reached the running reply after ${Date.now() - started} ms: ${sent[0].text}`)
  busy = false
  event("session.execution.succeeded")
  await listen(second.key, () => sent.length > 1)
  assert.deepEqual(sent[1], { ...sent[0], resume: true })
  event("session.inbox.delivered", { inboxID: sent[0].id })
  await wait(700)
  assert.equal(sent.length, 2)
  assert.equal((await call({ op: "cancel", key: second.key })).status, 200)
  console.log("working chat: the unread turn was woken once, with the same message")
} finally {
  await channel?.close()
  await drafts?.dispose()
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
}
