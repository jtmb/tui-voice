// Contract 1.22 stand-in. Never load into the installed Desktop profile.
const assert = require("node:assert/strict")
const { createServer } = require("node:http")
const { join } = require("node:path")
const { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs")
const { tmpdir } = require("node:os")
const { createHash } = require("node:crypto")
const { createHost, createSignal } = require("../test/psychoscript-host.cjs")

// Assemble a source-only release fixture so `npm run check` exercises the
// packaged GUI and document without building or installing a real release.
function fixtureRelease() {
  const project = join(__dirname, "..")
  const root = mkdtempSync(join(tmpdir(), "voice-panel-"))
  const gui = join(root, "gui")
  mkdirSync(join(gui, "icons"), { recursive: true })
  for (const name of ["init.js", "plugin.toml", "composer-controls.js", "voice-io.js"]) {
    copyFileSync(join(project, "gui", name), join(gui, name))
  }
  for (const name of readdirSync(join(project, "gui", "icons"))) {
    copyFileSync(join(project, "gui", "icons", name), join(gui, "icons", name))
  }
  const moduleUrl = source => "data:text/javascript;base64," + Buffer.from(source).toString("base64")
  const media = readFileSync(join(project, "rust/web/install/media.mjs"), "utf8")
    .replace('new URL("./input.js", import.meta.url)',
      JSON.stringify(moduleUrl(readFileSync(join(project, "rust/web/install/input.js"), "utf8"))))
  const capture = readFileSync(join(project, "rust/web/install/capture.mjs"), "utf8")
    .replace('"./media.mjs"', JSON.stringify(moduleUrl(media)))
  const draft = readFileSync(join(project, "rust/web/install/draft.mjs"), "utf8")
    .replace('"./capture.mjs"', JSON.stringify(moduleUrl(capture)))
  const channel = readFileSync(join(project, "gui/document.mjs"), "utf8")
  const wasm = Buffer.from("synthetic wasm")
  const script = [
    `import {connectPanel} from "${moduleUrl(channel)}";`,
    `import {bindDraft} from "${moduleUrl(draft)}";`,
    `const bytes=Uint8Array.from(atob("${wasm.toString("base64")}"),c=>c.charCodeAt(0));`,
    "window.opencode.postMessage({v:1,op:'phase',phase,issue});",
  ].join("\n")
  const html = `<!doctype html><html lang="en"><body><script type="module">${script}</script></body></html>`
  const catalog = JSON.parse(readFileSync(join(project, "stack/voice-catalog.json"), "utf8"))
  const payload = {
    html,
    mini: "synthetic",
    voices: catalog.map(({ id, name, lang }) => ({ value: id, label: name, lang })),
  }
  writeFileSync(join(gui, "release.js"), "module.exports = " + JSON.stringify(payload))
  const desktop = {}
  const collect = (dir, prefix = "") => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? prefix + "/" + entry.name : entry.name
      if (entry.isDirectory()) collect(join(dir, entry.name), rel)
      else desktop[rel] = createHash("sha256").update(readFileSync(join(dir, entry.name))).digest("hex")
    }
  }
  collect(gui)
  writeFileSync(join(root, "release.json"), JSON.stringify({
    desktop,
    sha256: { "web/synthetic.wasm": createHash("sha256").update(wasm).digest("hex") },
  }))
  return root
}

// Load the actual packaged audio and capture modules, not source imports.
// No OS audio device or real server is involved.
async function feedback(html) {
  const {connectPanel} = await import(html.match(/import \{connectPanel\} from "(data:[^"]+)"/)[1])
  const {bindDraft} = await import(html.match(/import \{bindDraft\} from "(data:[^"]+)"/)[1])
  const host = new EventTarget()
  const events = []
  let track
  const newTrack = () => Object.assign(new EventTarget(), {
    readyState:"live", enabled:true,
    stop(){ this.readyState="ended"; events.push("stopped") },
  })
  let audible = false, capturing = false
  const overlap = []
  const param = {setValueAtTime(){},linearRampToValueAtTime(){},
    exponentialRampToValueAtTime(hz){events.push(hz)}}
  host.AudioContext = class extends EventTarget {
    currentTime=0
    state="running"
    audioWorklet={async addModule(){}}
    async resume(){}
    async close(){}
    createMediaStreamSource(){return {connect(){events.push("connected")}}}
    createOscillator(){return {frequency:param,connect(){},start(){},stop(){queueMicrotask(this.onended)}}}
    createGain(){return {gain:param,connect(){
      if (capturing && track.readyState==="live") overlap.push("tone during capture")
      audible=true
    },disconnect(){audible=false}}}
  }
  host.AudioWorkletNode=class {port={close(){}}; disconnect(){}}
  host.document=Object.assign(new EventTarget(),{visibilityState:"visible",
    documentElement:{dataset:{},style:{removeProperty(){}}}})
  host.navigator={mediaDevices:{async getUserMedia(){
    if (audible) overlap.push("capture during tone")
    capturing=true
    events.push("mic")
    track=newTrack()
    return {getTracks:()=>[track],getAudioTracks:()=>[track]}
  }}}
  const send=detail=>host.dispatchEvent(new CustomEvent("opencode:message",{detail:{v:1,...detail}}))
  host.opencode={postMessage({id,op,muted}){
    if (op==="phase") return events.push(muted?"muted":"unmuted")
    events.push(op)
    send({id,ok:true,run:"1",turn:op==="unmute"?"2":"1"})
  }}
  const issues=[]
  host.voiceDraftAction=bindDraft({draftState(phase,text,issue){
    events.push(phase)
    if(issue) issues.push({phase,text,issue})
  }},connectPanel(host),host)
  for (const control of ["live","mute","unmute","end-live","end-live"]) {
    send({control,sounds:true})
    await new Promise(resolve=>setImmediate(resolve))
    if (control==="mute" || control==="unmute") assert.equal(track.readyState,control==="unmute"?"live":"ended")
  }
  assert.deepEqual(overlap,[])
  assert.deepEqual(events,["idle",660,"opening","live","mic","connected","live",
    "stopped","mute","muted","unmute","mic","connected","unmuted","cancel","stopped","idle",440])
  console.log("Packaged feedback, simulated devices: no overlap;",events.join(" -> "))
  assert.match(html,/postMessage\(\{v:1,op:'phase',phase,issue\}\)/)
  host.navigator.mediaDevices.getUserMedia=async()=>{
    throw Object.assign(Error("synthetic private device details"),{name:"NotAllowedError"})
  }
  events.length=0
  await host.voiceDraftAction("live")
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(issues,[{phase:"live-stopped",text:"",issue:"permission"}])
  assert.deepEqual(events,["opening","live","live-stopped","cancel"])
  console.log("Packaged permission denial: stopped, one cancel, no device details or replay")
}

async function main() {
  const fixture = process.argv[2] ? undefined : fixtureRelease()
  const dir = process.argv[2] || fixture
  try {
  const root = join(dir, "gui")
  const receipt = JSON.parse(readFileSync(join(dir, "release.json")))
  for (const [name, digest] of Object.entries(receipt.desktop))
    assert.equal(createHash("sha256").update(readFileSync(join(root, name))).digest("hex"), digest)
  const embeds = new Map()
  let serial = 0
  const opened = []
  const floats = []
  const focusRequests = []
  const Message = createSignal()
  const started = Promise.withResolvers()
  const calls = []
  const replies = []
  let url = "about:blank"
  let chat = { id: "fictional", serverId: "local", directory: "demo" }
  let draft = "Original"
  const RoutedChanged = createSignal()
  let composing = false
  let settings = false
  let edits = 0
  let finish = Promise.withResolvers()
  const Changed = createSignal()
  const turns = []
  const playback = []
  let playing = Promise.withResolvers()
  const lateFrame = Promise.withResolvers()
  const frameKeys = []
  let delayedSpeech
  const call = async body => {
    if (body.op === "clones") return { ok:true, json:{clones:[]} }
    if (body.op === "summary") {
      assert.equal(body.key,"live-key")
      return {ok:true,json:{text:body.final ? body.text : ""}}
    }
    if (body.op === "claim") return { ok: true, json: { key: "reader" } }
    if (["release","renew"].includes(body.op)) return { ok: true }
    if (body.op === "chunk") {
      assert.equal(body.key, "reader")
      assert.equal(body.text, "New reply")
      return { ok: true, json: { length: body.text.length } }
    }
    if (body.op === "speak") {
      assert.equal(body.key, "reader")
      assert.equal(body.text, "New reply")
      if (delayedSpeech) {
        readerRequests.push(body.key)
        return await delayedSpeech.promise
      }
      return { ok: true, json: [{ offset: 0, last: true, wav: "UklGRg==" }] }
    }
    calls.push(body.op)
    if (body.op === "frame") {
      frameKeys.push(body.key)
      return frameKeys.length === 1 ? {ok:true,json:{interrupt:true}} : await lateFrame.promise
    }
    if (body.op === "start") return await started.promise
    if (body.op === "live") return {ok:true,json:{key:"live-key",run:"4",turn:"1"}}
    if (body.op === "finish") return await finish.promise
    return { ok: true, json: {} }
  }
  const host = createHost({ root, library: "es2019", services: {
    Windows: { Focus: id => focusRequests.push(id), Open: id => floats.push(id), Close: id => assert.equal(floats.pop(), id) },
    Timeline: { Changed, Turns: () => turns },
    Audio: {
      PlayBytesAsync(bytes) { playback.push(Buffer.from(bytes).toString()); return playing.promise },
      Pause() { playback.push("paused") }, Resume() { playback.push("resumed") }, Stop() { playback.push("stop") },
    },
    Sessions: { Routed: () => chat, RoutedChanged },
    Composer: { Focus() {}, Active: () => true, Directory: () => "demo", Composing: () => composing,
      Model: () => ({providerId:"fixture",modelId:"demo"}),
      Delivery: () => settings ? null : "send",
      Text: () => draft, SetText: value => { edits++; draft = value } },
    Server: {
      IsLocal: () => true, IsLive: () => true, CanWrite: () => true,
      async RpcAsync(id, method, input, options) {
        assert.equal(id, "tui-voice.desktop")
        assert.equal(options.server, "local")
        if (method === "status") {
          assert.deepEqual(input, {})
          return { ok: true, status: 200,
            json: { output: JSON.stringify({ ready: true, desktopPort: 4321 }) } }
        }
        assert.equal(method, "request")
        assert.equal(input.token, "fixture-token")
        const result = await call(JSON.parse(input.body))
        const status = result && result.ok === false ? (result.status || 503) : 200
        return { ok: true, status: 200,
          json: { output: JSON.stringify({ status, body: result?.json ?? result ?? {} }) } }
      },
      async RequestAsync(method, path, body, options) {
        assert.equal(method, "POST")
        assert.equal(path, "/api/voice-desktop")
        assert.equal(options.server, "local")
        return call(body)
      },
    },
    Http: {
      async FetchAsync(request) {
        assert.equal(request.url, "http://127.0.0.1:4321/voice-token")
        assert.equal(request.method, "GET")
        return { ok: true, status: 200, json: { token: "fixture-token" } }
      },
    },
    Commands: { Keybind: () => "Ctrl+Alt+V" },
    Layout: { OpenPanel: id => opened.push(id), OpenSettings: id => opened.push(id) },
    Embeds: {
      Available: () => true, Changed: createSignal(), Message,
      async CreateAsync(options) {
        const id = String(++serial)
        embeds.set(id, options)
        return id
      },
      State: () => ({ status: "ready", url }),
      PostMessage(id, payload) { replies.push({ id, payload }); return true },
      Close: id => embeds.delete(id),
    },
  } })
  await host.startWindow()
  assert.equal(host.contributionsOf("AddPanel").length, 0)
  assert.deepEqual(host.contributionsOf("AddSlot").map(c => c.spec.at), ["window.overlay", "composer.toolbar"])
  for (const [command, key] of Object.entries({dictate:"v", live:"l", sound:"m", settings:"s"})) {
    assert.equal(host.find("AddCommand",command).spec.bind,`ctrl+alt+${key}`)
  }
  console.log("No footer or panel; window.overlay and the message box only; Ctrl+Alt+V/L/M/S registered")
  const overlay = host.find("AddSlot","live-orb")
  const page = host.find("AddSettingsPage", "voice")
  assert.doesNotMatch(JSON.stringify(overlay.spec.render()), /Live voice|data:image/)
  host.find("AddCommand", "settings").spec.run()
  assert.equal(opened.pop(), "voice")
  assert.doesNotMatch(JSON.stringify(host.render(page, {})), /Show dictation shortcut/)
  const liveCommand = host.find("AddCommand","live").spec
  assert.equal(liveCommand.bind,"ctrl+alt+l")
  assert.match(JSON.stringify(host.render(page, {})), /"id":"shortcut-live","title":"Live conversation"/)
  assert.match(JSON.stringify(host.render(page, {})), /"id":"shortcut-sound","title":"Read aloud"/)
  liveCommand.run()
  assert.deepEqual(opened, [])
  assert.deepEqual(replies, [])
  const sound = host.find("AddCommand", "sound").spec.run
  sound()
  turns.push({ messageId: "older", role: "assistant", completed: true, timestamp: 1, text: "History" })
  Changed.Fire()
  turns.push({ messageId: "test", role: "assistant", completed: false, text: "New reply" })
  Changed.Fire()
  assert.deepEqual(playback, [])
  turns[1].completed = true
  Changed.Fire()
  await new Promise(resolve => setImmediate(resolve))
  sound()
  sound()
  Changed.Fire()
  assert.deepEqual(playback, ["RIFF", "paused", "resumed"])
  console.log("No historical or partial playback; completed reply paused and resumed without replay")
  playing.resolve(true)
  await new Promise(resolve => setImmediate(resolve))
  sound()
  const render = async session => {
    chat = { ...chat, id: session }
    RoutedChanged.Fire(chat)
    await new Promise(resolve => setImmediate(resolve))
    assert.doesNotMatch(JSON.stringify(overlay.spec.render()), /Live voice|data:image/)
    assert.equal(embeds.size, 1)
    return [...embeds.keys()][0]
  }
  const second = await render("second")
  const first = await render("fictional")
  assert.equal(await render("fictional"), first)
  assert.notEqual(second, first)
  const start = { v: 1, id: 1, op: "start" }
  Message.Fire("unknown", start)
  url = "https://unrelated.invalid/"
  Message.Fire(first, start)
  url = "about:blank"
  Message.Fire(first, start)
  url = "about:srcdoc"
  assert.deepEqual(calls, [])
  Message.Fire(first, start)
  Message.Fire(first, start)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, ["start"])
  await render("second")
  started.resolve({ ok: true, json: { key: "fixture", run: "3", turn: "1" } })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, ["start", "cancel"])
  assert.deepEqual(replies, [])
  assert.equal(embeds.has(first), false)
  const reopened = await render("fictional")
  assert.notEqual(reopened, first)
  const tick = () => new Promise(resolve => setImmediate(resolve))
  for (const [index, route] of [
    { id: "second", serverId: "local" },
    { id: "fictional", serverId: "remote" },
    { id: "fictional", serverId: "local" },
  ].entries()) {
    chat = { id: "fictional", serverId: "local", directory: "demo" }
    finish = Promise.withResolvers()
    Message.Fire(reopened, { ...start, id: 2 * index + 1 })
    await tick()
    Message.Fire(reopened, { v: 1, op: "finish", id: 2 * index + 2 })
    await tick()
    assert.equal(calls.at(-1), "finish")
    draft = "Edited during capture."
    chat = { ...route, directory: "demo" }
    finish.resolve({ ok: true, json: { text: "New words." } })
    await tick()
    assert.equal(draft, index === 2 ? "Edited during capture. New words." : "Edited during capture.")
    if (index !== 2) {
      composing = true
      chat = { id: "fictional", serverId: "local", directory: "demo" }
      RoutedChanged.Fire(chat)
      await tick()
      assert.equal(draft, "Edited during capture.")
      draft = "Newer edits."
      composing = false
      RoutedChanged.Fire(chat)
      RoutedChanged.Fire(chat)
      await tick()
      assert.equal(draft, "Newer edits. New words.")
    }
  }
  console.log("Late chat and server switches rejected; latest native edits preserved")
  finish = Promise.withResolvers()
  Message.Fire(reopened, { ...start, id: 7 })
  await tick()
  Message.Fire(reopened, { v: 1, op: "finish", id: 8 })
  await tick()
  const before = edits
  settings = true
  finish.resolve({ ok: true, json: { text: "Held words." } })
  await tick()
  assert.equal(edits, before)
  draft = "Latest edit."
  settings = false
  await new Promise(resolve => setTimeout(resolve, 400))
  RoutedChanged.Fire(chat)
  await tick()
  assert.equal(draft, "Latest edit. Held words.")
  assert.equal(edits, before + 1)
  console.log("Settings suppressed no draft: zero blocked writes, one delivery after close")
  const focus = value => host.window.FocusChanged.Fire(value)
  const { boxButton, boxLabel, pressBox } = await import("../tests/message_box.mjs")
  Message.Fire(reopened, {v:1,op:"phase",phase:"idle"})
  const typed = draft
  draft = ""
  const toolbarLive = boxButton(host, "live").props.onPress
  draft = typed
  assert.equal(boxButton(host, "live"), undefined, "typed text hides the Live button")
  const toolbarMic = () => pressBox(host, "mic")
  const count = replies.length
  toolbarLive()
  assert.equal(replies.length,count,"stale waveform click ignored with draft")
  toolbarMic()
  assert.equal(replies.at(-1).payload.control,"start")
  Message.Fire(reopened, {v:1,op:"phase",phase:"recording"})
  assert.equal(boxLabel(host, "mic"), "Finish dictation")
  const finishAction = boxButton(host, "mic").props.onPress
  finishAction()
  assert.equal(replies.at(-1).payload.control,"finish")
  Message.Fire(reopened, {v:1,op:"phase",phase:"idle"})
  assert.equal(boxLabel(host, "mic"), "Start dictation")
  const afterFinish = replies.length
  finishAction()
  assert.equal(replies.length,afterFinish,"stale finish cannot restart recording")
  assert.equal(draft,"Latest edit. Held words.")
  focus(false)
  assert.equal(floats.length, 0)
  focus(true)
  Message.Fire(reopened, {v:1,id:9,op:"live"})
  await tick()
  Message.Fire(reopened, {v:1,op:"phase",phase:"live"})
  assert.match(JSON.stringify(overlay.spec.render()), /"w":79.2/)
  assert.equal(boxButton(host, "live"), undefined, "beside Send, no blue button even in a call")
  const kept = draft
  draft = ""
  assert.equal(boxLabel(host, "live"), "End Live")
  const endAction = boxButton(host, "live").props.onPress
  draft = kept
  const duringLive = replies.length
  toolbarLive()
  assert.equal(replies.length, duringLive, "stale start cannot end Live")
  assert.match(JSON.stringify(overlay.spec.render()), /Listening/)
  toolbarMic()
  assert.equal(replies.at(-1).payload.control,"mute")
  turns.push({role:"assistant", messageId:"working", completed:false})
  Changed.Fire()
  assert.match(JSON.stringify(overlay.spec.render()), /Thinking/)
  Message.Fire(reopened, {v:1,op:"phase",phase:"live",muted:true})
  assert.match(JSON.stringify(overlay.spec.render()), /Thinking · Mic muted/)
  turns.pop()
  Changed.Fire()
  assert.match(JSON.stringify(overlay.spec.render()), /Microphone muted/)
  Message.Fire(reopened, {v:1,op:"phase",phase:"live",muted:false})
  assert.match(JSON.stringify(overlay.spec.render()), /Listening/)
  focus(false)
  focus(false)
  assert.deepEqual(floats, ["voice-call"])
  await tick()
  assert.doesNotMatch(JSON.stringify(overlay.spec.render()), /Live voice/)
  assert.equal(embeds.size, 2)
  assert.ok(embeds.has(reopened))
  const visual = [...embeds.values()].find(e => e.title === "Live cloud")
  assert.equal(visual.width, 28)
  assert.doesNotMatch(visual.html, /connectPanel|voiceDraftAction|wasmBindings/)
  const floating = host.find("AddWindow","voice-call")
  const controls = JSON.stringify(floating.spec.render())
  assert.doesNotMatch(controls, /"bg":/)
  assert.match(controls, /"fill":"surface-1"/)
  assert.match(controls, /Mute microphone/)
  assert.match(controls, /Return to chat/)
  assert.match(controls, /"w":28/)
  function pressFloating(label) {
    const buttons = floating.spec.render().children.flatMap(group => group.children)
    const matches = buttons.filter(node => node.props.label === label)
    assert.equal(matches.length, 1, label)
    assert.equal(matches[0].props.help, label)
    matches[0].props.onPress()
  }
  for (const [label,control] of [["Mute microphone","mute"],["Unmute microphone","unmute"]]) {
    pressFloating(label)
    assert.equal(replies.at(-1).id,reopened)
    assert.equal(replies.at(-1).payload.control,control)
    Message.Fire(reopened,{v:1,op:"phase",phase:"live",muted:control==="mute"})
  }
  assert.equal(embeds.size,2)
  console.log("Floating microphone: both actions routed to the original document")
  const speaker = () => JSON.stringify(floating.spec.render())
  // A call starts with its voice on, whatever the saved read-aloud choice is.
  assert.match(speaker(), /"volume"/)
  pressFloating("Mute replies")
  assert.match(speaker(), /"volume-x"/)
  pressFloating("Enable replies")
  assert.match(speaker(), /"volume"/)
  playing = Promise.withResolvers()
  turns.push({messageId:"floating-reply",role:"assistant",completed:false,text:"New reply"})
  Changed.Fire()
  turns.at(-1).completed = true
  Changed.Fire()
  await tick()
  assert.match(speaker(), /"volume-2"/)
  const beforePause = playback.length
  pressFloating("Mute replies")
  assert.match(speaker(), /"volume-off"/)
  assert.match(speaker(), /"Resume reply"/)
  pressFloating("Resume reply")
  assert.deepEqual(playback.slice(beforePause),["paused","resumed"])
  assert.match(speaker(), /"volume-2"/)
  playing.resolve(true)
  await tick()
  assert.match(speaker(), /"volume"/)
  console.log("Floating speaker: muted, enabled, playing, paused, resumed and idle")
  const playReply = async messageId => {
    playing = Promise.withResolvers()
    turns.push({messageId,role:"assistant",completed:false,text:"New reply"})
    Changed.Fire()
    turns.at(-1).completed = true
    Changed.Fire()
    await tick()
    assert.equal(playback.at(-1),"RIFF")
  }
  const frame = id => Message.Fire(reopened,{v:1,id,op:"frame",packet:"A".repeat(64)})
  await playReply("background-speaking")
  const beforeInterrupt = playback.length
  frame(10)
  await tick()
  assert.deepEqual(frameKeys,["live-key"])
  assert.deepEqual(playback.slice(beforeInterrupt),["stop"])
  playing.resolve(false)
  await tick()
  assert.deepEqual(floats,["voice-call"])
  assert.equal(draft,"Latest edit. Held words.")
  console.log("Background speech stopped only local playback; call and draft retained")
  pressFloating("Return to chat")
  assert.deepEqual(focusRequests, ["@voice-parent"])
  assert.equal(replies.at(-1).id, reopened)
  assert.equal(replies.at(-1).payload.control, "return")
  assert.deepEqual(floats, ["voice-call"])
  focus(true)
  assert.equal(floats.length, 0)
  assert.equal(embeds.size, 1)
  assert.equal(draft, "Latest edit. Held words.")
  focus(false)
  frame(11)
  await tick()
  assert.deepEqual(frameKeys,["live-key","live-key"])
  Message.Fire(reopened, {v:1,id:12,op:"cancel"})
  await tick()
  // The call's speaker button left read-aloud off, so ordinary replies need it switched on.
  sound()
  await playReply("after-end")
  const afterEnd = playback.length
  lateFrame.resolve({ok:true,json:{interrupt:true}})
  await tick()
  assert.equal(playback.length,afterEnd,"late interruption must not stop the next reply")
  playing.resolve(true)
  await tick()
  console.log("Delayed interruption after End left subsequent reply untouched")
  assert.notEqual(boxLabel(host, "live"), "End Live")
  assert.equal(floats.length, 0)
  assert.equal(calls.filter(op => op === "live").length, 1)
  console.log("Live focus loss, repeated blur, return and End used one capture and preserved the draft")
  const { html } = embeds.get(reopened)
  await feedback(html)
  const bytes = Buffer.from(html.match(/atob\("([A-Za-z0-9+/=]+)"\)/)[1], "base64")
  const digest = createHash("sha256").update(bytes).digest("hex")
  assert.equal(digest, Object.entries(receipt.sha256).find(([name]) => name.endsWith(".wasm"))[1])
  delayedSpeech = Promise.withResolvers()
  const readerRequests = []
  turns.push({messageId:"old-route",role:"assistant",completed:false,text:"New reply"})
  Changed.Fire()
  turns.at(-1).completed = true
  Changed.Fire()
  await tick()
  assert.deepEqual(readerRequests,["reader"])
  const previous = playback.length
  chat = {...chat,id:"new-route"}
  RoutedChanged.Fire(chat)
  await tick()
  assert.equal(embeds.has(reopened),false)
  delayedSpeech.resolve({ok:true,json:[{offset:0,last:true,wav:"UklGRg=="}]})
  delayedSpeech = undefined
  await tick()
  assert.equal(playback.length,previous)
  await playReply("new-route-reply")
  assert.deepEqual(playback.slice(previous),["RIFF"])
  playing.resolve(true)
  await tick()
  console.log("Chat switch discarded delayed speech; only the new chat's fresh reply played")
  host.dispose()
  assert.equal(embeds.size, 0)
  console.log("No side panel, bottom slot or idle orb; chat isolation, origin checks, cancellation and disposal passed. WASM:", digest)
  if (!process.argv[3]) return
  const port = Number(process.argv[3])
  const server = createServer((req, res) => {
    if (req.headers.host !== `127.0.0.1:${port}` || req.method !== "GET")
      return res.writeHead(403).end()
    if (req.url === "/close") { res.end("Closing"); server.close(); return }
    if (req.url !== "/") return res.writeHead(404).end()
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" })
    res.end(html)
  })
  server.listen(port, "127.0.0.1")
  setTimeout(() => server.close(), 240000).unref()
  } finally {
    if (fixture) rmSync(fixture, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error.message.slice(0, 300)); process.exitCode = 1 })
