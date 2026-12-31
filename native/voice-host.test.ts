import { expect } from "bun:test"
import { Effect } from "effect"
import { HttpServer } from "effect/http"
import { it } from "../../core/test/lib/effect"
import { ServerProcess } from "../src/process"
import type { Host } from "../src/voice-host"
import { readFileSync, mkdirSync, writeFileSync, copyFileSync, cpSync, existsSync } from "node:fs"
import { join } from "node:path"
import { mkdtempSync, readdirSync, rmSync } from "node:fs"
import { createHash } from "node:crypto"
import { pathToFileURL } from "node:url"
import { execFile, execFileSync } from "node:child_process"

it.live("paired native listener serves the compiled Voice release and limits worker scope", () =>
  Effect.gen(function* () {
    const dir = process.env.VOICE_TEST_RELEASE
    const adapter = process.env.VOICE_TEST_ADAPTER
    for (const key of ["TUI_VOICE_PYTHON", "VOICE_TEST_HELPER", "TUI_VOICE_SERVICE", "TUI_VOICE_VOICE_DIR"])
      if (!process.env[key]) throw Error(`Missing ${key}`)
    if (!dir || !adapter) throw Error("Missing guarded Voice test inputs")
    const { nativeVoiceFactory, localTransport } = yield* Effect.promise(() => import(pathToFileURL(adapter).href))
    const { nativeLive } = yield* Effect.promise(() => import(new URL("native_live.ts",pathToFileURL(adapter)).href))
    let busyRejected = false
    const receipt = JSON.parse(readFileSync(join(dir, "release.json"), "utf8"))
    const desktop = process.env.VOICE_TEST_DESKTOP
    if (Boolean(desktop)) throw Error("Desktop launch disabled: no guaranteed minimized first frame")
    const home = process.env.OPENCODE_TEST_HOME
    const audioFixture = process.env.VOICE_TEST_DESKTOP_AUDIO
    const speaker = process.env.VOICE_TEST_SPEAKER === "1"
    const clone = process.env.VOICE_TEST_CLONE === "1"
    const cloneVoices: string[] = []
    const cloneCaptureOps: string[] = []
    const slowPreview = process.env.VOICE_TEST_SLOW_PREVIEW === "1"
    if (slowPreview && !clone) throw Error("Slow preview requires clone fixture")
    let previewReturned = 0
    let previewReleased = 0
    if (!home || home !== process.env.USERPROFILE) throw Error("Missing isolated home")
    const library = join(home, "synthetic-library")
    process.env.TUI_VOICE_CLONE_DIR = library
    if (clone) {
      if (!speaker) throw Error("Clone requires speaker fixture")
      mkdirSync(library)
      writeFileSync(join(library,"sample.wav"), "synthetic reference placeholder")
      writeFileSync(join(library,"clones.json"), JSON.stringify({
        "demo-123abc": {name:"Studio demo",file:"sample.wav",base:"heart"}
      }))
    }
    const barge = process.env.VOICE_TEST_PROVIDER_TRACE === "barge"
    const ownership = process.env.VOICE_TEST_PROVIDER_TRACE === "ownership"
    const stream = ownership || barge || process.env.VOICE_TEST_PROVIDER_TRACE === "stream"
    const privacy = stream || process.env.VOICE_TEST_PROVIDER_TRACE === "1"
    const transcripts:string[] = []
    const traces: {path:string, method:string, mime:string, body:string}[] = []
    const replies = privacy || process.env.VOICE_TEST_REPLIES === "1"
    const entryProbe = process.env.VOICE_TEST_ENTRY === "1"
    const draftSessions: string[] = []
    const liveEntry = process.env.VOICE_TEST_LIVE_ENTRY
    const silentFirst = process.env.VOICE_TEST_SILENT_FIRST === "1"
    let silentCount = 0
    if (silentFirst && !liveEntry && !entryProbe) throw Error("Silent document requires entry fixture")
    const providerModels: string[] = []
    if (entryProbe && (!desktop || !audioFixture || replies || process.env.VOICE_TEST_LIVE === "1"))
      throw Error("Entry probe requires isolated synthetic dictation")
    const routing = process.env.VOICE_TEST_ROUTING === "1"
    const routeTrace: string[] = []
    let routeDriverFailed = false
    const live = process.env.VOICE_TEST_LIVE === "1"
    const chords = process.env.VOICE_TEST_CHORDS === "1"
    if (process.env.VOICE_TEST_LONG_HISTORY === "1" && !chords) throw Error("Long history requires keyboard fixture")
    const denyMic = process.env.VOICE_TEST_DENY_MIC === "1"
    const earlyKeys = process.env.VOICE_TEST_EARLY_KEYS === "1"
    if (earlyKeys && !denyMic) throw Error("Early keys require permission retry fixture")
    if (denyMic && !chords) throw Error("Permission retry requires keyboard fixture")
    const permissionTrace: string[] = []
    let deniedCapture = false
    let keysDelivered = false
    if (chords && (!live || !desktop || !audioFixture || !replies || !process.env.VOICE_TEST_CAPTURE ||
        process.env.VOICE_TEST_COMMAND !== "1" || liveEntry || entryProbe || process.env.VOICE_TEST_MULTI === "1"))
      throw Error("Invalid keyboard fixture")
    const multi = live && process.env.VOICE_TEST_MULTI === "1"
    if (liveEntry && (!["home","new"].includes(liveEntry) || !desktop || !audioFixture || !live ||
        !replies || multi || process.env.VOICE_TEST_COMMAND !== "1"))
      throw Error("Live entry requires isolated single-turn command capture and replies")
    const navigation = process.env.VOICE_TEST_LIVE_NAV === "1"
    if (navigation && (!multi || !replies || !desktop || !audioFixture || routing ||
        process.env.VOICE_TEST_COMMAND !== "1" || process.env.VOICE_TEST_FRAME_FAILURE === "1"))
      throw Error("Live navigation requires isolated multi-turn command capture")
    const cadence = process.env.VOICE_TEST_CADENCE === "1"
    if (cadence && (!desktop || !replies || !multi || !audioFixture ||
        !process.env.VOICE_TEST_CAPTURE || process.env.VOICE_TEST_COMMAND !== "1" ||
        process.env.VOICE_TEST_MOTION !== "animate"))
      throw Error("Cadence requires Desktop, capture driver, replies and command-started animated multi-turn synthetic capture")
    let timing: Record<string,number> | undefined
    const loss = process.env.VOICE_TEST_TAB_LOSS
    if (loss && (!navigation || !["close","replace"].includes(loss))) throw Error("Tab loss requires Live navigation")
    let cancelledAt = 0, startedAway = 0, stoppedAt = 0, lateFrames = 0
    let responses = 0
    const trace = (mark:string) => {
      if (mark === "away-play") startedAway = Date.now()
      if (mark === "stopped") stoppedAt = Date.now()
      routeTrace.push(mark)
      console.log("Voice Desktop navigation",mark,Date.now()-launchTime)
    }
    let interruptAt = 0
    const failFrame = multi && process.env.VOICE_TEST_FRAME_FAILURE === "1"
    const explicitEnd = multi && process.env.VOICE_TEST_EXPLICIT_END === "1"
    const recoveryKeys = process.env.VOICE_TEST_RECOVERY_KEYS === "1"
    if (recoveryKeys && (!failFrame || !desktop || !audioFixture || !replies ||
        !process.env.VOICE_TEST_CAPTURE || !process.env.VOICE_TEST_MOTION || process.env.VOICE_TEST_COMMAND !== "1"))
      throw Error("Keyboard recovery requires isolated Desktop frame failure and motion captures")
    if (explicitEnd && (failFrame || !live || process.env.VOICE_TEST_COMMAND !== "1"))
      throw Error("Explicit End requires a separate Live command run")
    let faultSent = false
    let pinned = ""
    let pinDirectory = home
    let stops = 0
    let liveClosed = false
    let interrupted = false
    let playing = false
    const twin = process.env.VOICE_TEST_TWIN === "1"
    const transfer = process.env.VOICE_TEST_TRANSFER === "1"
    const shared = process.env.VOICE_TEST_SHARED === "1"
    if (shared && (!transfer || !process.env.VOICE_TEST_CAPTURE)) throw Error("Shared requires transfer and window driver")
    let windows = ""
    if (transfer && !twin) throw Error("Transfer requires twin profiles")
    const lifecycle: string[] = []
    const preview = "The quick brown fox jumps over the lazy dog. This is a sample of your local reading voice."
    if (twin && (!replies || !process.env.VOICE_TEST_DESKTOP_AUDIO)) throw Error("Twin requires replies and synthetic capture")
    const captureStarts: number[] = []
    const claims: number[] = []
    let channel!: NonNullable<Host["desktop"]>
    const answer = "This new reply belongs to the selected chat. Reading continues after a short pause."
    const [lead,tail] = answer.split(/(?<=\.) /)
    const background = "This other reply must stay silent."
    const spoken: string[] = []
    const model = replies ? { providerID: "voicefixture", id: "chat" } : undefined
    const prompts: number[] = []
    let clips = 0
    const settings = process.env.VOICE_TEST_PENDING === "settings"
    const controls = settings && process.env.VOICE_TEST_CONTROLS === "1"
    const delayed = settings || process.env.VOICE_TEST_PENDING === "1"
    let launchTime = 0
    let held = false
    let desktopCalls = 0
    let frames = 0
    let recognized = false
    let config
    if (desktop) {
      if (!home || home !== process.env.USERPROFILE) throw Error("Missing isolated Desktop home")
      const pkg = join(home, "voice-package")
      mkdirSync(join(pkg, "gui", "icons"), { recursive: true })
      for (const name of ["init.js", "release.js", "composer-controls.js", "voice-io.js", "plugin.toml", "icons/mic.svg",
        "icons/mic-off.svg", "icons/square-pen.svg", "icons/volume.svg", "icons/volume-off.svg",
        "icons/volume-2.svg", "icons/volume-x.svg", "icons/voice-wave.svg"]) {
        const file = join(dir, "gui", name)
        expect(createHash("sha256").update(readFileSync(file)).digest("hex")).toBe(receipt.desktop[name])
        copyFileSync(file, join(pkg, "gui", name))
      }
      writeFileSync(join(pkg, "package.json"), JSON.stringify({
        name: "tui-voice", version: "0.1.0", exports: { "./gui-experimental": "./gui/plugin.toml" },
      }))
      if (chords) {
        const path = join(pkg,"gui","init.js")
        let source = readFileSync(path,"utf8")
        if (earlyKeys) source = source.replace("function currentCapture() {",`
          const delayedKeys = new Set()
          let waitingForAudio = false
          function delayAudio(id) {
            if (!["dictate","live"].includes(id) || delayedKeys.has(id)) return
            delayedKeys.add(id)
            waitingForAudio = true
            task.delay(0.7,()=>{ waitingForAudio=false; request({op:"capabilities",fixtureKey:"ready-"+id}) })
          }
          function currentCapture() {
            if (waitingForAudio) return`)
        if (denyMic) source = source.replace("entry.phase = data.phase",`entry.phase = data.phase
          if (["error","live-stopped","recording","live"].includes(entry.phase))
            request({op:"capabilities",fixturePhase:entry.phase+":"+!!entry.showRecovery})`)
        for (const [id,fn] of Object.entries({dictate:"toggle",live:"toggleLive",sound:"sound",settings:"settings"})) {
          const hook = `run: ${fn} }`
          expect(source.split(hook)).toHaveLength(2)
          source = source.replace(hook,`run(){ request({op:"capabilities",fixtureKey:"${id}"}); ${earlyKeys?`delayAudio("${id}");`:""} ${fn}() } }`)
        }
        writeFileSync(path,source)
      }
      if (silentFirst) {
        const path = join(pkg,"gui","init.js")
        const source = readFileSync(path,"utf8")
        const hook = "html: release.html, width, height"
        expect(source.split(hook)).toHaveLength(2)
        writeFileSync(path,source.replace("async function open(k, entry, width, height) {",`
          const injected = new Set()
          function startupHtml(k) {
            if (injected.has(k)) {
              request({op:"capabilities",fixtureStartup:"replacement"})
              return release.html
            }
            injected.add(k)
            request({op:"capabilities",fixtureSilent:true})
            return "<!doctype html><title>Silent startup</title>"
          }
          async function open(k, entry, width, height) {`).replace(hook,"html: startupHtml(k), width, height")
          .replace("if (!current() || !left) return finish()",`if(left%10===0) request({op:"capabilities",fixtureStartup:[left,unanswered,restarted,currentCapture()?.phase,currentCapture()?.canLive].join(":")})
            if (!current() || !left) return finish()`))
      }
      if (navigation) {
        const path = join(pkg,"gui","init.js")
        const source = readFileSync(path,"utf8")
        const hook = 'const completed = await Audio.PlayBytesAsync(clip, "audio/wav")'
        expect(source.split(hook)).toHaveLength(2)
        writeFileSync(path,source.replace(hook,`const elsewhere = Sessions.Routed()?.id !== liveOwner()?.sessionId
          const playback = Audio.PlayBytesAsync(clip, "audio/wav")
          await request({op:"capabilities",fixtureMark:elsewhere ? "away-play" : "home-play"})
          if (!elsewhere) {
            const tabs = ctx.services.Tabs
            const other = tabs.List().find(t => t.sessionId && t.sessionId !== liveOwner()?.sessionId)
            if (other) tabs.Focus(other.id)
            task.delay(0.45, () => {
              if (other && Sessions.Routed()?.id === other.sessionId && Composer.Text() === "Other draft stays here.")
                request({op:"capabilities",fixtureMark:"away"})
            })
          }
          if (elsewhere && ${!!loss}) {
            const tabs = ctx.services.Tabs
            const original = liveOwner()
            const sid = original.sessionId
            const id = original.tabId
            task.delay(0.35, () => {
              if (player !== job || !job.playing || !retained(original)) return
              tabs.Close(id)
              const inspect = () => {
                if (tabs.List().some(t => t.sessionId === sid)) return
                request({op:"capabilities",fixtureMark:"absent"})
                if (${loss === "replace"}) {
                  tabs.Open({sessionId:sid,focus:false})
                  task.delay(0.4, () => {
                    if (tabs.List().some(t => t.sessionId === sid && !t.active))
                      request({op:"capabilities",fixtureMark:"reopened"})
                  })
                }
              }
              task.delay(0.25,inspect)
            })
          }
          const completed = await playback
          if (elsewhere && !completed) await request({op:"capabilities",fixtureMark:"stopped"})
          if (elsewhere && completed) await request({op:"capabilities",fixtureMark:"finished"})`))
      }
      if (routing) {
        if (!replies || live || twin || audioFixture) throw Error("Routing requires two chats and no capture")
        const path = join(pkg,"gui","init.js")
        const source = readFileSync(path,"utf8")
        const hook = "const { Audio, Timeline } = ctx.services"
        expect(source.split(hook)).toHaveLength(2)
        writeFileSync(path,source.replace(hook,`const { Timeline } = ctx.services
          const Audio = { async PlayBytesAsync(clip) {
            if (clip.length > 44) await request({op:"capabilities",fixtureMark:"clip"})
            return true
          }, Stop(){}, Pause(){}, Resume(){} }`))
      }
      if (audioFixture) {
        const sample = execFileSync(process.env.TUI_VOICE_PYTHON!, ["-B", process.env.VOICE_TEST_HELPER!,
          "say", "--browser-audio", "--text", "The quick brown fox jumps over the lazy dog."],
          { windowsHide: true, encoding: "utf8", timeout: 60000 })
        const wav = Buffer.concat(sample.trim().split("\n").map(line => JSON.parse(line))
          .filter(event => event.event === "audio").map(event => Buffer.from(event.wav, "base64")))
        expect(wav.readUInt32LE(24)).toBe(24000)
        const offset = wav.indexOf("data", 12) + 8
        const pcm = wav.subarray(offset, offset + wav.readUInt32LE(offset - 4))
        const file = join(pkg, "gui/release.js")
        const payload = JSON.parse(readFileSync(file, "utf8").replace(/^module.exports = /, ""))
        // Exercise both accessibility branches in the disposable package only.
        const motion = process.env.VOICE_TEST_MOTION
        if (motion) {
          expect(["animate", "reduce"]).toContain(motion)
          for (const key of ["html","mini"]) {
            expect(payload[key]).toContain("@media (prefers-reduced-motion: reduce)")
            payload[key] = payload[key].replace("@media (prefers-reduced-motion: reduce)",
              motion === "animate" ? "@media not all" : "@media all")
          }
        }
        const script = payload.html.match(/<script type="module">([\s\S]*?)<\/script>/)[1]
        const fixture = `const multiTurn = ${multi}; const verifyCue = ${live && process.env.VOICE_TEST_COMMAND === "1" && process.env.VOICE_TEST_CUE === "1"};\n` + readFileSync(audioFixture, "utf8").replace(/\r\n/g, "\n")
          .replace("getUserMedia: async () => {",denyMic ? `getUserMedia: async () => {
            const attempt = window.fixtureAttempt = (window.fixtureAttempt || 0)+1
            if (attempt===1 || attempt===3) throw new DOMException("Synthetic denial","NotAllowedError")
          ` : "getUserMedia: async () => {")
          .replace("VOICE_SYNTHETIC_PCM", pcm.toString("base64"))
        console.log("Voice Desktop fixture bytes",pcm.length,script.length)
        const instrumented = script + "\n" + (live && process.env.VOICE_TEST_COMMAND === "1" ?
          fixture.replace('control("Dictate")?.click()', 'undefined') :
          live ? fixture.replace('control("Dictate")?.click()', 'control("Start Live")?.click()') :
          controls || transfer || entryProbe ? fixture.replace('control("Dictate")?.click()', "undefined") : fixture)
        if (cadence) {
          const path = join(pkg,"gui","init.js")
          const source = readFileSync(path,"utf8")
          const hook = "async function message(k, entry, data) {"
          expect(source.split(hook)).toHaveLength(2)
          writeFileSync(path,source.replace(hook,`${hook}
            if (trusted(entry) && data?.op === "fixtureCadence")
              return request({op:"capabilities",fixtureCadence:data.sample}).catch(() => {})`))
        }
        const bridgeGuard = 'if(typeof window.opencode?.postMessage!=="function")'
        if (silentFirst) expect(instrumented.split(bridgeGuard)).toHaveLength(2)
        const measured = silentFirst ? instrumented.replace(bridgeGuard,
          'if(left>116 || typeof window.opencode?.postMessage!=="function")') :
          cadence ? instrumented + "\n" +
          readFileSync(join(audioFixture,"..","desktop_cadence.js"),"utf8").replace(/\r\n/g,"\n") : instrumented
        const digest = createHash("sha256").update(measured).digest("base64")
        payload.html = payload.html.replace(script, () => measured).replace(/'sha256-[^']+'/, `'sha256-${digest}'`)
        writeFileSync(file, "module.exports = " + JSON.stringify(payload))
      }
    }
    if (desktop || privacy) {
      const provider = replies ? Bun.serve({
        hostname: "127.0.0.1", port: 0,
        async fetch(req) {
          const body = await req.text()
          if (privacy) traces.push({path:req.url.slice(new URL(req.url).origin.length),method:req.method,
            mime:req.headers.get("content-type") || "",body})
          if (new URL(req.url).pathname !== "/v1/chat/completions") return new Response(null, { status: 404 })
          if (liveEntry) providerModels.push(JSON.parse(body).model)
          if ((live || ownership) && !busyRejected) {
            const probe = nativeLive((path:string, signal:AbortSignal) =>
              fetch(new URL(path,base), {signal, headers:{authorization:`Basic ${btoa("opencode:fixture")}`}}))
            try { await probe(pinned,pinDirectory,new AbortController().signal,liveEntry ? {...model,variant:"default"} : model) }
            catch (error) {
              busyRejected = error instanceof Error && error.message === "Chat not confirmed idle"
              if (liveEntry && error instanceof Error) console.log("Voice Desktop Live entry busy",error.message)
            }
          }
          const text = body.includes("background-fixture") ? background : answer
          const chunk = (delta: object, finish_reason: string | null = null) => "data: " + JSON.stringify({
            id: "chatcmpl-fixture", object: "chat.completion.chunk", created: Math.floor(Date.now()/1000),
            model: "chat", choices: [{ index: 0, delta, finish_reason }],
          }) + "\n\n"
          if (navigation && ++responses === 2) {
            return new Response(new ReadableStream({
              async start(controller) {
                const encoder = new TextEncoder()
                trace("lead")
                controller.enqueue(encoder.encode(chunk({role:"assistant",content:lead+" Reading"})))
                await Bun.sleep(6800)
                if (loss) {
                  const until = Date.now()+3000
                  while (!routeTrace.includes(loss === "replace" ? "reopened" : "absent") && Date.now()<until)
                    await Bun.sleep(50)
                }
                trace("tail")
                controller.enqueue(encoder.encode(chunk({content:tail.slice(7)})+chunk({}, "stop")+"data: [DONE]\n\n"))
                controller.close()
              },
            }),{headers:{"content-type":"text/event-stream"}})
          }
          return new Response(chunk({role:"assistant", content:text}) + chunk({}, "stop") + "data: [DONE]\n\n",
            { headers: { "content-type": "text/event-stream" } })
        },
      }) : undefined
      if (provider) yield* Effect.addFinalizer(() => Effect.promise(() => provider.stop(true)))
      config = { project: false, claude: false, content: JSON.stringify({ plugins: desktop ? [pathToFileURL(join(home!, "voice-package")).href] : [],
        ...(ownership ? {permissions:[{action:"shell",resource:"*",effect:"ask"}]} : {}),
        ...(provider ? { providers: { voicefixture: { package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: `${provider.url.origin}/v1`, apiKey: "fixture" }, models: { chat: {}, alternate: {} } } },
          policies: [{ action:"provider.use", resource:"*", effect:"deny" },
            { action:"provider.use", resource:"voicefixture", effect:"allow" }] } : {}) }) }
    }
    const assets = new Map()
    const playback = readFileSync(join(dir, "playback.wasm"))
    expect(createHash("sha256").update(playback).digest("hex")).toBe(receipt.sha256["playback.wasm"])
    for (const [file, sha256] of Object.entries(receipt.sha256)) {
      if (!file.startsWith("web/") || file.includes("..") || file.includes("\\")) continue
      assets.set(file.slice(4), { bytes: readFileSync(join(dir, file)), sha256 })
    }
    let bind!: (origin: string) => void
    const server = yield* ServerProcess.start<never, never>(
      { hostname: "127.0.0.1", port: 0, password: "fixture", database: { path: ":memory:" },
        models: { fetch: false }, app: { version: desktop || privacy ? "2.6.3" : "test-version" }, config },
      undefined, undefined, undefined,
      (denied) => {
        let host: Host | undefined
        bind = (origin) => { host = nativeVoiceFactory(origin, assets, {
          helper: process.env.VOICE_TEST_HELPER,
          playback,
          python: process.env.TUI_VOICE_PYTHON,
          bridge: join(dir, process.platform === "win32" ? "tui-voice-bridge.exe" : "tui-voice-bridge"),
        }, live || stream ? async (path: string, signal: AbortSignal, body?: {text:string;delivery:string;resume:boolean;id:string}, method?: "DELETE") => {
          const response = await localTransport(base,`Basic ${btoa("opencode:fixture")}`)(path,signal,body,method)
          console.log("Voice native preflight",path.split("?")[0].replace(pinned,"chat"),response.status)
          if (body) {
            if (stream) {
              expect(path).toBe(`/api/session/${pinned}/prompt`)
              expect(body.delivery).toBe("steer")
              expect(body.resume).toBe(true)
              expect(body.id).toMatch(/^msg_/)
              transcripts.push(body.text)
            }
            prompts.push(response.status)
            recognized = path === `/api/session/${pinned}/prompt` && body.delivery === "steer" &&
              body.resume === true && body.id.startsWith("msg_") &&
              body.text.toLowerCase().match(/[a-z]+/g)?.join(" ") === "the quick brown fox jumps over the lazy dog"
          }
          return response
        } : undefined)(denied); channel = host!.desktop! }
        return {
          desktop: async body => {
            let operation = ""
            async function* observe() {
              const blocks = []
              for await (const block of body) { blocks.push(block); yield block }
              const input = JSON.parse(Buffer.concat(blocks).toString())
              operation = input.op
              if (clone && ["start","live","frame","finish","cancel"].includes(operation))
                cloneCaptureOps.push(operation)
              if (denyMic && input.fixturePhase) {
                permissionTrace.push(input.fixturePhase)
                console.log("Voice Desktop keyboard phase",input.fixturePhase,Date.now()-launchTime)
              }
              if (chords && input.fixtureKey) {
                routeTrace.push(input.fixtureKey)
                console.log("Voice Desktop keyboard",input.fixtureKey,Date.now()-launchTime)
              }
              if (silentFirst && input.fixtureSilent) console.log("Voice Desktop entry silent",++silentCount)
              if (silentFirst && input.fixtureStartup) console.log("Voice Desktop entry silent",input.fixtureStartup,Date.now()-launchTime)
              if (liveEntry && input.fixtureMark) {
                console.log("Voice Desktop Live entry",input.fixtureMark)
                routeTrace.push(input.fixtureMark)
                if (input.fixtureSession) draftSessions.push(input.fixtureSession)
              }
              if (liveEntry && operation === "live") {
                pinned = input.session
                pinDirectory = input.directory
                console.log("Voice Desktop Live entry pin",JSON.stringify(input.model))
              }
              if (entryProbe && operation !== "frame") {
                if (input.fixtureMark) routeTrace.push(input.fixtureMark)
                if (typeof input.fixtureSession === "string" && /^ses[a-zA-Z0-9_-]+$/.test(input.fixtureSession))
                  draftSessions.push(input.fixtureSession)
                if (["start","finish","live","cancel"].includes(operation)) lifecycle.push(operation)
                console.log("Voice Desktop entry",input.fixtureMark || operation,Date.now()-launchTime)
              }
              if (navigation && operation === "capabilities" && typeof input.fixtureMark === "string") trace(input.fixtureMark)
              if (cadence && operation === "capabilities" && input.fixtureCadence && !timing)
                timing = input.fixtureCadence
              if (routing && operation === "capabilities" && typeof input.fixtureMark === "string")
                routeTrace.push(input.fixtureMark)
              if (clone && input.op === "speak") {
                cloneVoices.push(input.voice)
                console.log("Voice Desktop clone requested", Date.now()-launchTime)
              }
              if (input.op === "speak") spoken.push(input.text)
            }
            const response = await host!.desktop!(replies || clone || entryProbe ? observe() : body)
            if (clone && ["start","finish","cancel"].includes(operation))
              console.log("Voice Desktop clone capture",operation,response.status,Date.now()-launchTime)
            if (clone && operation === "speak") {
              // Exercise a response later than the old 34 s fixture shutdown.
              if (slowPreview) await new Promise(resolve => setTimeout(resolve, Math.max(0, launchTime+36000-Date.now())))
              previewReturned = Date.now()-launchTime
              console.log("Voice Desktop clone response", response.status, previewReturned)
            }
            if (clone && operation === "release" && response.ok) {
              previewReleased = Date.now()-launchTime
              console.log("Voice Desktop clone released",previewReleased)
            }
            if ((loss || liveEntry || chords) && response.ok) {
              if (denyMic && (operation === "live" || operation === "start")) {
                cancelledAt = 0
                deniedCapture = !lifecycle.includes(operation)
              }
              if (chords && operation === "finish") lifecycle.push(operation)
              if (operation === "cancel") cancelledAt = Date.now()
              if (operation === "frame" && (cancelledAt || deniedCapture)) lateFrames++
              if (["live","start","claim","release","cancel"].includes(operation)) lifecycle.push(operation)
            }
            if (failFrame && !faultSent && operation === "frame" && response.ok &&
                interrupted && clips === 2 && Date.now()-launchTime >= 26500) {
              faultSent = true
              console.log("Voice Desktop Live simulated frame failure 503",Date.now()-launchTime)
              return Response.json({ok:false},{status:503})
            }
            if (live && operation === "frame" && ++frames % 10 === 0)
              console.log("Voice Desktop Live frames",frames,Date.now()-launchTime)
            if (clone && operation === "clones") {
              const metadata = await response.clone().text()
              expect(metadata).not.toContain("sample.wav")
              console.log("Voice Desktop clone metadata",response.status,metadata.includes("Studio demo"))
            }
            if (live && operation === "frame" && response.ok &&
                (await response.clone().json() as {interrupt?:boolean}).interrupt) {
              stops++
              if (playing) {
                if (!interrupted) interruptAt = Date.now()
                interrupted = true
              }
            }
            if (live && (!response.ok || (operation !== "frame" && operation !== "renew"))) {
              console.log("Voice Desktop Live",operation,response.status,Date.now()-launchTime)
              if (operation === "cancel" && response.ok) liveClosed = interrupted && !playing
              if (operation === "release") playing = false
            }
            if (twin && operation !== "frame") {
              console.log("Twin", operation, response.status, Date.now() - launchTime)
              if (transfer && response.ok && operation !== "renew") lifecycle.push(operation)
              if (operation === "start") captureStarts.push(response.status)
              if (operation === "claim") claims.push(response.status)
            }
            if (speaker || replies) {
              const events = response.ok ? await response.clone().json() as { wav?: string }[] : []
              if (Array.isArray(events) && events[0]?.wav) {
                clips++
                if (live) playing = true
                if (desktop && replies && home) writeFileSync(join(home, "rune", "speech-ready"), "ready")
                console.log("Voice Desktop WAV", clips, events.length, Date.now() - launchTime)
              } else if (!response.ok) console.log("Voice Desktop speech status", response.status, operation, Date.now()-launchTime)
            }
            if (desktop && audioFixture && response.ok) {
              desktopCalls++
              const data = await response.clone().json() as { text?: string }
              if (data.text?.toLowerCase().match(/[a-z]+/g)?.join(" ") ===
                  "the quick brown fox jumps over the lazy dog") {
                recognized = true
                if (delayed && !held) {
                  const elapsed = Date.now() - launchTime
                  held = elapsed < (settings ? 28000 : 16000)
                  await new Promise(resolve => setTimeout(resolve, Math.max(0, (settings ? 33000 : 21000) - elapsed)))
                  console.log("Voice Desktop delayed result ms", elapsed, Date.now() - launchTime)
                }
              }
            }
            return response
          },
          paired: (request) => host?.paired(request),
          handle: async (request) => host?.handle(request),
          dispose: async () => host?.dispose(),
        }
      },
    )
    const base = new URL(HttpServer.formatAddress(server.address))
    // Synthetic external authority; the isolated test listener is HTTP loopback only.
    bind(`https://${base.host}`)
    const request = (path: string, init: RequestInit = {}) =>
      Effect.promise(() => fetch(new URL(path, base), { ...init, redirect: "manual" }))
    const pair = yield* request("/api/pair", {
      method: "POST", headers: { authorization: `Basic ${btoa("opencode:fixture")}` },
    })
    expect(pair.status).toBe(200)
    if (stream) yield* Effect.promise(async () => {
      if (!home || home !== process.env.USERPROFILE) throw Error("Expected isolated test home")
      const scratch = mkdtempSync(join(home,"stream-audio-"))
      const saved = ["TEMP","TMP","TMPDIR"].map(k=>[k,process.env[k]] as const)
      try {
        for (const [k] of saved) process.env[k]=scratch
        const {speechTemp}=await import(new URL("speech_temp.ts",pathToFileURL(adapter)).href)
        const synth = (...args:string[]) => {
          const source=speechTemp(process.env.TUI_VOICE_PYTHON!)
          try {
            return execFileSync(process.env.TUI_VOICE_PYTHON!,["-B",
              join(process.env.VOICE_TEST_HELPER!,"..","browser_audio_smoke.py"),"--stream-source",...args],
              {cwd:scratch,windowsHide:true,timeout:60000,env:source.env})
          } finally { source.close() }
        }
        const pcm=synth(), second=barge?synth("--second-utterance"):undefined
        let inject=false, cursor=0, cut=0, injectedAt=0
        console.log("Voice Desktop stream source remaining",readdirSync(scratch).length)
        expect(pcm.length).toBeGreaterThan(32000)
        const authorization = `Basic ${btoa("opencode:fixture")}`
        const lifetime=new AbortController()
        const began = Date.now()
        const elapsed = () => Date.now() - began
        const signal = AbortSignal.any([lifetime.signal,AbortSignal.timeout(90000)])
        signal.addEventListener("abort", () => {
          if (!lifetime.signal.aborted) console.log("Voice Desktop stream deadline ms",elapsed())
        },{once:true})
        const post = async (path:string,input:object) => {
          const closing=["cancel","release"].includes((input as any).op)
          const res = await fetch(new URL(path,base),{method:"POST",signal:closing?AbortSignal.timeout(5000):signal,
            headers:{authorization,"content-type":"application/json"},body:JSON.stringify(input)})
          if (!res.ok) throw Error(`Stream ${(input as any).op} status ${res.status}`)
          return res.json()
        }
        const call = (input:object) => post("/api/voice-desktop",input)
        pinned = (await post("/api/session",{title:"Stream fixture",model,location:{directory:home}})).data.id
        const transport = localTransport(base,authorization)
        const providerPath = "/api/provider/voicefixture?" + new URLSearchParams({"location[directory]":home})
        for (let i=0;;i++) {
          const res = await transport(providerPath,signal)
          await res.body?.cancel()
          if (res.ok) break
          if (res.status!==404 || i>=20) throw Error("Stream provider unavailable")
          await Bun.sleep(150)
        }
        const path = `/api/session/${pinned}`
        const history = async (id:string) => {
          const res = await transport(`/api/session/${id}/message?order=desc&limit=32`,AbortSignal.timeout(5000))
          expect(res.status).toBe(200)
          return (await res.json()).data
        }
        let other = ""
        if (ownership) {
          other = (await post("/api/session",{title:"Untouched",model,location:{directory:home}})).data.id
          pinDirectory = home
          expect(other).not.toBe(pinned)
          const draft = await call({op:"start"})
          for (let i=0;i*3200<pcm.length;i++) {
            const packet = Buffer.alloc(3227)
            packet[0]=1
            packet.writeBigUInt64BE(BigInt(draft.run),1)
            packet.writeBigUInt64BE(BigInt(draft.turn),9)
            packet.writeBigUInt64BE(BigInt(i),17)
            packet.writeUInt16BE(3200,25)
            pcm.copy(packet,27,i*3200,(i+1)*3200)
            await call({op:"frame",key:draft.key,packet:packet.toString("base64")})
          }
          const manual = await call({op:"finish",key:draft.key})
          expect(manual.text.toLowerCase().match(/[a-z]+/g)?.join(" ")).toBe("the quick brown fox jumps over the lazy dog")
          expect(await history(pinned)).toEqual([])
          expect(traces).toHaveLength(0)
          console.log("Voice Desktop B3 manual nine-word draft, zero history and provider calls")
        }
        const capture = await call({op:"live",session:pinned,directory:home,model})
        console.log("Voice Desktop stream admitted ms",elapsed())
        if (ownership) {
          expect(capture.turn).toBe("1")
          await call({op:"mute",key:capture.key})
          await call({op:"muted-ping",key:capture.key})
          const summary = await call({op:"summary",key:capture.key,text:"Still here.",final:true})
          expect(summary.text).toBe("Still here.")
          const resumed = await call({op:"unmute",key:capture.key})
          expect(resumed.run).toBe(capture.run)
          expect(resumed.turn).toBe("2")
          capture.turn = resumed.turn
          console.log("Voice Desktop muted capture, retained summary, resumed same run on turn 2")
        }
        let done=false, count=0
        const start=Date.now()
        const pump = async () => {
          while (!done) {
            const packet=Buffer.alloc(3227)
            packet[0]=1
            packet.writeBigUInt64BE(BigInt(capture.run),1)
            packet.writeBigUInt64BE(BigInt(capture.turn),9)
            packet.writeBigUInt64BE(BigInt(count),17)
            packet.writeUInt16BE(3200,25)
            if (count*3200<pcm.length) pcm.copy(packet,27,count*3200,(count+1)*3200)
            const sending=inject && second && cursor<second.length
            if (sending && second) {
              if (!cursor) injectedAt=Date.now()
              second.copy(packet,27,cursor,cursor+3200)
              cursor+=3200
            }
            const response=await call({op:"frame",key:capture.key,packet:packet.toString("base64")})
            if (sending && response.interrupt && !cut) cut=Date.now()
            count++
            await Bun.sleep(100)
          }
        }
        const consume = async (turn:number) => {
          let rows
          do {
            await Bun.sleep(150)
            rows=(await (await transport(`/api/session/${pinned}/message?order=desc&limit=8`,signal)).json()).data
          } while (rows[0]?.type!=="idle" || rows.length<3*turn)
          expect(rows[0].outcome).toBe("succeeded")
          expect(rows.map((r:any)=>r.type)).toEqual(Array(turn).fill(["idle","assistant","user"]).flat())
          if (turn===2) expect(rows[2].id).not.toBe(rows[5].id)
          const text=rows[1].content.find((p:any)=>p.type==="text").text
          expect(text).toBe(answer)
          const summary=await call({op:"summary",key:capture.key,text,final:true})
          expect(summary.text).toBe(answer)
          const {key}=await call({op:"claim",message:rows[1].id})
          console.log("Voice Desktop stream claimed",turn,"ms",elapsed(),"frames",count)
          let renewalError:unknown
          const timer=setInterval(()=>void call({op:"renew",key}).catch(e=>{renewalError=e}),2000)
          try {
            const events=await call({op:"speak",key,voice:"heart",text:summary.text})
            console.log("Voice Desktop stream synthesized",turn,"ms",elapsed(),"frames",count)
            const wav=Buffer.concat(events.map((e:any)=>Buffer.from(e.wav,"base64")))
            expect(wav.toString("ascii",0,4)).toBe("RIFF")
            expect(wav.readUInt32LE(4)+8).toBe(wav.length)
            expect(wav.readUInt32LE(24)).toBe(24000)
            const offset=wav.indexOf("data",12)+8
            expect(offset).toBeGreaterThan(12)
            const bytes=wav.readUInt32LE(offset-4)
            expect(offset+bytes).toBe(wav.length)
            expect(bytes).toBeGreaterThan(4800)
            const before=count
            let peak=0
            let consumed=0
            for(let pos=offset;pos<wav.length;pos+=4800) {
              if (turn===1 && barge && consumed>=24000) inject=true
              if (turn===1 && cut) break
              for(let j=pos;j<Math.min(pos+4800,wav.length);j+=2) peak=Math.max(peak,Math.abs(wav.readInt16LE(j)))
              await Bun.sleep(Math.min(4800,wav.length-pos)/48)
              consumed+=Math.min(4800,wav.length-pos)
            }
            if (turn===1 && barge) {
              expect(cut).toBeGreaterThanOrEqual(injectedAt)
              expect(consumed).toBeLessThan(bytes)
              console.log("Voice Desktop stream interruption ms",cut-injectedAt,"discarded bytes",bytes-consumed)
            } else expect(consumed).toBe(bytes)
            expect(peak).toBeGreaterThan(100)
            expect(count-before).toBeGreaterThan(1)
            if (renewalError) throw renewalError
            console.log("Voice Desktop stream timed sink",consumed,"bytes peak",peak,"concurrent frames",count-before)
          } finally { clearInterval(timer); await call({op:"release",key}) }
        }
        const turns=barge?2:1
        const feeding=pump(), playback=consume(1).then(async()=>{ if (barge) await consume(2) })
        try { await Promise.race([feeding,playback]) }
        finally {
          done=true
          lifetime.abort()
          await Promise.allSettled([feeding,playback])
          await call({op:"cancel",key:capture.key})
        }
        if (!barge) expect(recognized).toBe(true)
        expect(transcripts.map(t=>t.toLowerCase().match(/[a-z]+/g)?.join(" "))).toEqual(
          ["the quick brown fox jumps over the lazy dog","please tell me about the weather tomorrow"].slice(0,turns))
        expect(traces).toHaveLength(turns)
        traces.forEach(({body},i)=>expect(JSON.parse(body).messages.at(-1)).toEqual({role:"user",content:transcripts[i]}))
        expect(clips).toBe(turns)
        if (ownership) {
          const deadline = AbortSignal.timeout(30000)
          const api = (route:string,body?:object,method=body?"POST":"GET") =>
            fetch(new URL(route,base),{method,signal:deadline,headers:{authorization,
              "x-opencode-directory":encodeURIComponent(home),"content-type":"application/json"},
              body:body && JSON.stringify(body)})
          const desktopPost = (input:object) => api("/api/voice-desktop",input)
          const original = await history(pinned)
          const typed = "Typed ownership fixture"
          const accepted = await api(path+"/prompt",{text:typed,delivery:"queue",resume:true})
          expect(accepted.status).toBe(200)
          const typedID = (await accepted.json()).data.id
          let rows
          do {
            deadline.throwIfAborted()
            await Bun.sleep(80)
            rows = await history(pinned)
          } while (rows.length<6 || rows[0].type!=="idle")
          expect(rows[0].outcome).toBe("succeeded")
          expect(rows.filter((r:any)=>r.type==="user").map((r:any)=>r.id)).toEqual([typedID,original[2].id])
          expect(traces).toHaveLength(2)
          expect(JSON.parse(traces[1].body).messages.filter((m:any)=>m.role==="user").map((m:any)=>m.content))
            .toEqual([transcripts[0],typed])
          expect(await history(other)).toEqual([])
          expect(busyRejected).toBe(true)
          console.log("Voice Desktop B3 Live then typed once each, two user IDs, one history, other chat empty")
          // Reopen through a fresh read-only client after viewing another
          // chat. Do not reuse the Live adapter's cached session or history.
          const reopen = async (route:string) => {
            const response = await fetch(new URL(route,base),{
              headers:{authorization}, signal:deadline, redirect:"error", keepalive:false,
            })
            expect(response.status).toBe(200)
            return (await response.json()).data
          }
          const listed = await reopen("/api/session?archived=false")
          for (const id of [other,pinned]) {
            expect(listed.filter((item:any)=>item.id===id)).toHaveLength(1)
            const session = await reopen(`/api/session/${id}`)
            expect(session.id).toBe(id)
            expect(session.location.directory).toBe(home)
            const loaded = await reopen(`/api/session/${id}/message?order=desc&limit=32`)
            expect(loaded).toEqual(id===other?[]:rows)
          }
          expect(traces).toHaveLength(2)
          console.log("Voice Desktop history reopened: two sessions, empty then exact six records, no new prompt")
          const lost = (await (await api("/api/session",{title:"Lost acknowledgement",model,location:{directory:home}})).json()).data.id
          let attempts = 0
          const uncertain = await nativeLive(async (route:string,s:AbortSignal,body?:object) => {
            if (!body) return transport(route,s)
            attempts++
            const receipt = await transport(route,s,{...body,resume:false})
            expect(receipt.ok).toBe(true)
            await receipt.body?.cancel()
            throw Error("Simulated lost acknowledgement")
          })(lost,home,deadline,model)
          const id = uncertain.newInboxID()
          let failure
          try { await uncertain.prompt("Uncertain delivery fixture",{id}) }
          catch (error:any) { failure=error.code }
          expect(failure).toBe("admission-uncertain")
          expect(attempts).toBe(1)
          const inbox = (await (await api(`/api/session/${lost}/inbox`)).json()).data
          expect(inbox.map((item:any)=>item.id)).toEqual([id])
          expect((await api(`/api/session/${lost}`,undefined,"DELETE")).status).toBe(204)
          console.log("Voice Desktop B3 busy refused, lost acknowledgement one parked ID and no retry")
          const agents = (await (await api("/api/agent")).json()).data
          expect(agents.some((a:any)=>a.id==="build" && a.permissions.some((p:any)=>
            p.action==="shell" && p.resource==="*" && p.effect==="ask"))).toBe(true)
          const permission = (await (await api(path+"/permission",{action:"shell",resources:["pwd"]})).json()).data
          expect(permission.effect).toBe("ask")
          const pending = async () => (await (await api("/api/permission/request")).json()).data.map((p:any)=>p.id)
          expect(await pending()).toEqual([permission.id])
          const liveRequest = {op:"live",session:pinned,directory:home,model}
          const active = await desktopPost(liveRequest)
          expect(active.status).toBe(200)
          const key = (await active.json()).key
          expect((await desktopPost({op:"cancel",key})).status).toBe(200)
          expect((await desktopPost({op:"cancel",key})).status).toBe(403)
          expect(await pending()).toEqual([permission.id])
          expect((await api(path,undefined,"DELETE")).status).toBe(204)
          while ((await pending()).length) await Bun.sleep(50)
          const remaining = (await reopen("/api/session?archived=false")).map((s:any)=>s.id)
          expect(remaining).not.toContain(pinned)
          expect(remaining).toContain(other)
          expect((await desktopPost(liveRequest)).status).toBe(409)
          expect(await history(other)).toEqual([])
          expect(traces).toHaveLength(2)
          console.log("Voice Desktop B3 native ask retained through Live and End, no approval; deleted session 409, no retarget")
        }
        for(let i=0;i<40 && readdirSync(scratch).length;i++) await Bun.sleep(50)
        const phonemizer = join(scratch,"tui-voice-phonemizer")
        if (existsSync(phonemizer)) {
          const owners = readdirSync(phonemizer,{withFileTypes:true})
          const folders = owners.filter(o=>o.isDirectory() && !o.isSymbolicLink()).slice(0,16)
          console.log("Voice Desktop stream residue owners",owners.length,"entry counts",
            folders.map(o=>readdirSync(join(phonemizer,o.name)).length).join(","))
        }
        expect(readdirSync(scratch)).toEqual([])
        console.log("Voice Desktop stream frames",count,"elapsed ms",Date.now()-start,"transcripts",transcripts.length,"replies",clips,"private files 0")
      } finally {
        for(const [k,v] of saved) { if(v===undefined) delete process.env[k]; else process.env[k]=v }
        rmSync(scratch,{recursive:true,force:true})
      }
    })
    if (privacy && !stream) yield* Effect.promise(async () => {
      if (!home || home !== process.env.USERPROFILE) throw Error("Expected isolated test home")
      const scratch = mkdtempSync(join(home,"provider-audio-"))
      try {
      const output = execFileSync(process.env.TUI_VOICE_PYTHON!,["-B",
        join(process.env.VOICE_TEST_HELPER!,"..","browser_audio_smoke.py"),"--bridge","--provider-transcript","--live-events"],
        {cwd:scratch,windowsHide:true,timeout:90000,encoding:"utf8",env:{...process.env,
          TEMP:scratch,TMP:scratch,TMPDIR:scratch,HF_HUB_OFFLINE:"1",TRANSFORMERS_OFFLINE:"1"}})
      const {transcript:phrase,pcmBytes,events:capture} = JSON.parse(output.trim().split(/\r?\n/).at(-1)!)
      expect(pcmBytes).toBeGreaterThan(64000)
      expect(phrase.toLowerCase().match(/[a-z]+/g)?.join(" ")).toBe("the quick brown fox jumps over the lazy dog")
      expect(readdirSync(scratch)).toEqual([])
      const authorization = `Basic ${btoa("opencode:fixture")}`
      const signal = AbortSignal.timeout(30000)
      const created = await fetch(new URL("/api/session",base),{method:"POST",signal,
        headers:{authorization,"content-type":"application/json"},
        body:JSON.stringify({title:"Provider fixture",model,location:{directory:home}})})
      expect(created.ok).toBe(true)
      const sid = (await created.json()).data.id
      const transport = localTransport(base,authorization)
      // Wait for cold location publication before binding, never retry a prompt.
      const providerPath = "/api/provider/voicefixture?" + new URLSearchParams({"location[directory]":home})
      let ready = await transport(providerPath,signal)
      for (let i=0; ready.status===404 && i<20; i++) {
        await ready.body?.cancel()
        await Bun.sleep(150)
        ready = await transport(providerPath,signal)
      }
      expect(ready.status).toBe(200)
      await ready.body?.cancel()
      const sent:string[] = []
      const binding = await nativeLive(async (path:string,s:AbortSignal,body?:{id:string},method?:"DELETE") => {
        if (body) sent.push(body.id)
        const response = await transport(path,s,body,method)
        console.log("Voice Desktop provider route",path.split("?")[0]?.replace(sid,"chat"),response.status)
        return response
      })(sid,home,signal,model)
      const events:string[] = []
      const { LiveConversationController } = await import(new URL("../live_controller.ts",pathToFileURL(adapter)).href)
      const { browserConversation } = await import(new URL("browser_conversation.ts",pathToFileURL(adapter)).href)
      const controller = new LiveConversationController(binding)
      const delivered = controller.inboxDelivered.bind(controller)
      const ended = controller.executionEnded.bind(controller)
      controller.inboxDelivered = (e:{inboxID:string}) => { events.push(e.inboxID); return delivered(e) }
      controller.executionEnded = (e:{outcome:string}) => { events.push(e.outcome); return ended(e) }
      binding.attach(controller)
      const conversation = browserConversation({mode:"live",controller})
      const receive = conversation.begin()
      try {
      for (const event of capture) receive(event)
      while (events.length < 2) { signal.throwIfAborted(); await Bun.sleep(75) }
      } finally { conversation.detach(); await controller.stop() }
      expect(sent).toHaveLength(1)
      expect(sent[0]).toMatch(/^msg_/)
      expect(events).toEqual([sent[0],"succeeded"])
      console.log("Voice Desktop provider Live speech_start -> speech_end(silence) -> turn; controller completed")
      expect(traces).toHaveLength(1)
      for (const {path,method,mime,body} of traces) {
        const payload = JSON.parse(body)
        console.log("Voice Desktop provider trace",method,path,payload.model,Object.keys(payload).join(","),payload.messages.map((m:{role:string})=>m.role).join(","))
        expect([method,path,payload.model]).toEqual(["POST","/v1/chat/completions","chat"])
        expect(mime.split(";")[0]).toBe("application/json")
        expect(/data:audio|input_audio|UklGR|[A-Za-z0-9+/]{512}/i.test(body)).toBe(false)
        expect(Object.keys(payload).sort()).toEqual(["max_completion_tokens","messages","model","stream","stream_options","tools"])
        expect(typeof payload.messages[0]?.content).toBe("string")
        expect(payload.messages).toEqual([{role:"system",content:payload.messages[0].content},{role:"user",content:phrase}])
        console.log("Voice Desktop provider exact text only",body.length,createHash("sha256").update(body).digest("hex"))
      }
      expect(readdirSync(scratch)).toEqual([])
      console.log("Voice Desktop provider bridge PCM bytes",pcmBytes,"exact recognized text; private files remaining 0")
      } finally { rmSync(scratch,{recursive:true,force:true}) }
    })
    if (desktop && home) {
      const inventory = yield* request(`/api/plugin?directory=${encodeURIComponent(home)}`, {
        headers: { authorization: `Basic ${btoa("opencode:fixture")}` },
      })
      expect(inventory.status).toBe(200)
      const list = yield* Effect.promise(() => inventory.text())
      expect(list.includes("tui-voice")).toBe(true)
      const created = yield* request("/api/session", {
        method: "POST", headers: { authorization: `Basic ${btoa("opencode:fixture")}`, "content-type": "application/json" },
        body: JSON.stringify({ title: "Voice fixture", model, location: { directory: home } }),
      })
      expect(created.status).toBe(200)
      const chat = (yield* Effect.promise(() => created.json())) as { data: { id: string } }
      pinned = chat.data.id
      expect(chat.data.id.startsWith("ses")).toBe(true)
      const otherResponse = yield* request("/api/session", {
        method: "POST", headers: { authorization: `Basic ${btoa("opencode:fixture")}`, "content-type": "application/json" },
        body: JSON.stringify({ title: "Other chat", model, location: { directory: home } }),
      })
      expect(otherResponse.status).toBe(200)
      const other = (yield* Effect.promise(() => otherResponse.json())) as { data: { id: string } }
      expect(other.data.id).not.toBe(chat.data.id)
      const driver = join(home, "voice-package", "driver")
      mkdirSync(driver)
      const focusFixture = process.env.VOICE_TEST_FLOAT === "1"
      writeFileSync(join(driver, "plugin.toml"), 'id = "voice-driver"\nname = "Voice driver"\nversion = "0.1.0"\ncontract = "1.21"\n' +
        (focusFixture ? 'capabilities = ["windows"]\n' : ''))
      writeFileSync(join(driver, "init.js"), `
        module.exports = require("@opencode/plugin").defineWindow(ctx => {
          const sessionId = ${JSON.stringify(chat.data.id)}
          const otherId = ${JSON.stringify(other.data.id)}
          const id = "tui-voice:tui-voice.panel"
          const { Tabs, Sessions, Composer } = ctx.services
          if (${!!liveEntry}) {
            const draft = ${liveEntry === "new"} ? "Keep my draft." : ""
            const run = k => ctx.services.Commands.Run("tui-voice."+k)
            const mark = name => ctx.services.Server.RequestAsync("POST","/api/voice-desktop",
              {op:"capabilities",fixtureMark:[name,!!Sessions.Routed(),Composer.Text()===draft,
                Composer.Model()?.providerId,Composer.Model()?.modelId].join(":"),fixtureSession:Sessions.Routed()?.id},
              {server:"local",timeout:3})
            if (draft) task.delay(2,()=>Tabs.Open({}))
            task.delay(4,()=>{ Composer.SetModel("voicefixture","chat"); if(draft) Composer.SetText(draft) })
            task.delay(5,()=>mark("selected"))
            task.delay(5.5,()=>run("sound"))
            task.delay(6,()=>{ mark("before"); run("live") })
            // The single-turn audio fixture ends Live after interrupting playback.
            task.delay(14,()=>mark("during"))
            task.delay(38,()=>mark("after"))
            return
          }
          if (${entryProbe}) {
            const commands = ctx.services.Commands
            const mark = fixtureMark => ctx.services.Server.RequestAsync("POST","/api/voice-desktop",
              {op:"capabilities",fixtureMark,fixtureSession:fixtureMark.startsWith("draft:") ? Sessions.Routed()?.id : undefined},{server:"local",timeout:3})
            const state = name => mark([name,!!Sessions.Routed(),Composer.Active(),Composer.Delivery(),
              Composer.Text()==="New draft.",Tabs.List().some(t=>t.active && !t.sessionId)].join(":"))
            task.delay(3, async () => {
              await mark(["dictate","live","sound","settings"].map(k=>commands.Keybind("tui-voice."+k)).join("|"))
              state("home")
            })
            task.delay(4, () => commands.Run("tui-voice.dictate"))
            const check = prefix => mark("draft:"+!!Sessions.Routed()+":"+(Composer.Text().toLowerCase().trim().replace(/[.]$/,"")===prefix+"the quick brown fox jumps over the lazy dog"))
            task.delay(17, () => check(""))
            task.delay(18, () => Tabs.Open({}))
            task.delay(19, () => Composer.SetText("New draft."))
            task.delay(20, () => { state("new"); commands.Run("tui-voice.dictate") })
            task.delay(33, () => check("new draft. "))
            return
          }
          if (${focusFixture}) {
            const ui = require("@opencode/ui")
            const windows = ctx.services.Windows
            ctx.AddWindow({id:"focus-probe", title:"Synthetic focus target", width:380, height:180,
              render:()=>ui.text("Synthetic focus target")})
            ctx.FocusChanged.Connect(value => console.log("Voice fixture focus",value))
            task.delay(14,()=>windows.Open("focus-probe"))
            task.delay(14.4,()=>windows.Focus("focus-probe"))
            task.delay(24,()=>windows.Close("focus-probe"))
          }
          if (${shared}) {
            const epoch = ctx.services.Store.Memory("firstWindow", 0)
            const second = !!epoch.Get()
            if (!second) epoch.Set(Date.now())
            const at = (seconds, fn) => task.delay(Math.max(0,seconds-(Date.now()-epoch.Get())/1000),fn)
            const run = name => ctx.services.Commands.Run("tui-voice." + name)
            at(second ? 13 : 2, () => Tabs.Open({sessionId}))
            at(second ? 13.5 : 4, () => {
              if (Sessions.Routed()?.id === sessionId) Composer.SetText("Typed first.")
            })
            if (second) {
              at(18, () => { run("dictate"); run("preview") })
              at(22, () => { run("dictate"); run("preview") })
            } else {
              at(8, () => run("sound"))
              at(17, () => run("dictate"))
            }
            return
          }
          task.delay(1, () => Tabs.Open({sessionId: otherId}))
          task.delay(2, () => { if (Sessions.Routed()?.id === otherId) Composer.SetText("Other draft stays here.") })
          task.delay(3, () => Tabs.Open({sessionId}))
          task.delay(4, () => {
            if (Sessions.Routed()?.id === sessionId) Composer.SetText("Typed first.")
          })
          if (${chords}) {
            task.delay(5,()=>Composer.Focus())
            const check = name => ctx.services.Server.RequestAsync("POST","/api/voice-desktop",
              {op:"capabilities",fixtureKey:[name,Sessions.Routed()?.id===sessionId,
                Composer.Text().trim().toLowerCase().replace(/[.]$/,"")===(name==="denied-V"?"typed first":"typed first. the quick brown fox jumps over the lazy dog"),
                !!Composer.Delivery()].join(":")},{server:"local",timeout:3})
            task.delay(${denyMic ? 19 : 16},()=>check("dictated"))
            if (${denyMic}) {
              task.delay(12,()=>check("denied-V"))
              task.delay(22,()=>check("denied-L"))
            }
            task.delay(38,()=>check("ended"))
            task.delay(43,()=>check("settings"))
            task.delay(45,()=>check("restored"))
            return
          }
          if (${replies}) {
            if (${transfer}) {
              const survivor = false
              const run = name => ctx.services.Commands.Run("tui-voice." + name)
              if (survivor) {
                task.delay(17, () => { run("dictate"); run("preview") })
                task.delay(21, () => { run("sound"); run("dictate"); run("preview") })
              } else {
                task.delay(8, () => run("sound"))
                task.delay(16, () => run("dictate"))
              }
              return
            }
            task.delay(8, () => ctx.services.Commands.Run("tui-voice.sound"))
            if (${live && process.env.VOICE_TEST_COMMAND === "1"}) {
              if (${process.env.VOICE_TEST_TOOLBAR === "1"}) {
                task.delay(7, () => ctx.services.Commands.Run("tui-voice.toolbar-live"))
                task.delay(11.2, () => ctx.services.Commands.Run("tui-voice.toolbar-mic"))
                task.delay(12.9, () => ctx.services.Commands.Run("tui-voice.toolbar-mic"))
              }
              task.delay(10, () => ctx.services.Commands.Run("tui-voice.live"))
              if (${navigation}) {
                const mark = fixtureMark => ctx.services.Server.RequestAsync("POST","/api/voice-desktop",
                  {op:"capabilities",fixtureMark},{server:"local",timeout:3})
                // Switch from the playback hook, never before the first clip starts.
                if (${!!loss}) task.delay(36, () => {
                  const present = Tabs.List().some(t => t.sessionId === sessionId)
                  if (present === ${loss === "replace"} && Sessions.Routed()?.id === otherId && Composer.Text() === "Other draft stays here.") mark("survivor")
                })
                task.delay(38, () => Tabs.Open({sessionId}))
                task.delay(39, () => { if (Sessions.Routed()?.id === sessionId && Composer.Text() === "Typed first.") mark("back") })
                if (!${!!loss}) task.delay(40, () => ctx.services.Commands.Run("tui-voice.live"))
              } else
              if (${explicitEnd}) task.delay(28, () => ctx.services.Commands.Run("tui-voice.live"))
              else if (!${failFrame}) task.delay(29, () => ctx.services.Commands.Run("tui-voice.settings"))
            }
            if (${multi && !failFrame && !explicitEnd && !navigation}) task.delay(28, () => Composer.SetModel("voicefixture","alternate"))
            if (${live}) return
            if (${twin}) {
              task.delay(16, () => ctx.services.Commands.Run("tui-voice.dictate"))
              return
            }
            task.delay(35, () => Tabs.Open({sessionId: otherId}))
            task.delay(39, () => Tabs.Open({sessionId}))
            if (${routing}) {
              const mark = (fixtureMark) => ctx.services.Server.RequestAsync("POST","/api/voice-desktop",
                {op:"capabilities",fixtureMark},{server:"local",timeout:3})
              task.delay(11, () => { if (Sessions.Routed()?.id === sessionId) mark("selected") })
              task.delay(37, () => { if (Sessions.Routed()?.id === otherId) mark("other") })
              task.delay(42, () => { if (Sessions.Routed()?.id === sessionId) mark("returned") })
            }
            return
          }
          if (${speaker}) {
            task.delay(11, () => ctx.services.Commands.Run("tui-voice.settings"))
            return
          }
          if (${delayed}) {
            task.delay(${settings ? 27 : 15}, () => { if (Sessions.Routed().id === sessionId) Composer.SetText("Edited while waiting.") })
            if (${settings}) {
              task.delay(12, () => ctx.services.Layout.OpenPanel(id, {sessionId}))
              if (${controls}) {
                task.delay(28, () => ctx.services.Commands.Run("tui-voice.settings"))
              } else task.delay(28, () => ctx.services.Layout.OpenSettings())
            } else {
              task.delay(16, () => Tabs.Open({sessionId: otherId}))
              task.delay(25, () => ctx.services.Layout.ClosePanel(id, {sessionId}))
            }
          } else {
            task.delay(22, () => ctx.services.Layout.ClosePanel(id, {sessionId}))
            task.delay(23, () => Tabs.Open({sessionId: otherId}))
          }
          if (!${settings}) task.delay(27, () => Tabs.Open({sessionId}))
          if (!${delayed}) task.delay(28, () => ctx.services.Layout.OpenPanel(id, {sessionId}))
        })`)
      const profile = join(home, "rune")
      if (transfer && !shared) {
        const copy = join(home, "survivor-package")
        cpSync(join(home,"voice-package"), copy, {recursive:true})
        const file = join(copy,"driver","init.js")
        writeFileSync(file,readFileSync(file,"utf8").replace("const survivor = false","const survivor = true"))
      }
      mkdirSync(profile)
      const trace = join(profile, "boot.json")
      let motionVerified = false
      const launch = (restart: boolean, second = false) => new Promise<string>(resolve => {
        const root = second ? join(home, "rune-second") : profile
        if (second) mkdirSync(root)
        launchTime = Date.now()
        const child = execFile(desktop, ["--server", base.origin, "--directory", home,
          ...(process.env.VOICE_TEST_THEME === "light" ? ["--theme","light"] : []),
          "--plugin-dir", join(home, transfer && second ? "survivor-package" : "voice-package"),
          "--launch-trace", join(root,"boot.json"), "--launch-trace-quit", shared ? "37000" : transfer && second ? "35000" : twin ? "18500" : restart ? (clone ? "26000" : "19000") : clone ? "54000" : failFrame || explicitEnd ? "40000" : live && multi ? "54000" : settings || replies ? "47000" : "34000"], {
          cwd: home, windowsHide: true, timeout: 65000,
          env: { ...process.env, RUNE_DIRS_ROOT: root, OPENCODE_SERVER_PASSWORD: "fixture",
            OPENCODE_BROWSER_PROFILE: join(root, "browser"), OPENCODE_DISABLE_AUTOUPDATE: "1" },
        }, (error, stdout, stderr) => {
          if (error) console.log("Voice Desktop exit",error.code,error.signal,error.killed)
          if (focusFixture) console.log("Voice window driver events",stdout.split(/\r?\n/).filter(s=>s.includes("Voice fixture focus")).slice(-8))
          console.log("Desktop diagnostics", stderr.split(/\r?\n/).filter(s => /tui-voice|sidecar.gui|voice-driver|Voice fixture focus/i.test(s))
            .map(s => s.slice(0, 170)).slice(-6))
          if (routing) routeDriverFailed = /plugin voice-driver:.*Error/.test(stderr)
          if (transfer) lifecycle.push(second || shared ? "survivor-exit" : "owner-exit")
          resolve(error ? "failed" : "ok")
        })
        if (child.pid && process.env.VOICE_TEST_CAPTURE)
          execFile("powershell.exe", ["-NoProfile", "-File", process.env.VOICE_TEST_CAPTURE,
            String(child.pid), root], { windowsHide: true, timeout: 51000,
              env: { ...process.env, VOICE_TEST_RESTART: restart ? "1" : "0" } },
          (error, stdout, stderr) => {
            if (chords && !error) keysDelivered = [...stdout.matchAll(/Voice window key (\d+)/g)]
              .map(m=>m[1]).join(",")===(denyMic?"77,86,86,76,76,83,27":"77,86,76,83,27")
            if (!error && shared) windows = stdout
            if (!error && stdout.includes("Orb channel delta") && stdout.includes("Captured orb-narrow") &&
                (!failFrame || stdout.includes("Captured live-dismissed")) &&
                (!recoveryKeys || ["focused","dismissed","typed","restored"].every(state =>
                  stdout.includes(`Captured live-${state}-keys`))) &&
                (!explicitEnd || stdout.includes("Captured live-ended-explicit")) &&
                (!focusFixture || (stdout.includes("Captured compact-live") && stdout.includes("Captured orb-return"))))
              motionVerified = true
            console.log("Voice capture", error?.code, stderr.slice(0, 240), stdout.slice(-1600))
          })
      })
      const result = yield* Effect.promise(async () => {
        const running = launch(false)
        const companion = twin && !shared ? launch(false, true) : undefined
        if (replies && !live) {
          await new Promise(resolve => setTimeout(resolve, 12000))
          for (const [id, text] of [[other.data.id, "background-fixture"], [chat.data.id, "selected-fixture"]]) {
            const response = await fetch(new URL(`/api/session/${id}/prompt`, base), {
              method: "POST", headers: { authorization: `Basic ${btoa("opencode:fixture")}`, "content-type": "application/json" },
              body: JSON.stringify({text}),
            })
            prompts.push(response.status)
            await response.text()
          }
        }
        if (shared) {
          const result = await running
          console.log("Shared lifecycle", lifecycle.join(" "), "capture", captureStarts.join(), "claims", claims.join())
          expect(windows).toContain("One PID: two windows then survivor only")
          expect(captureStarts).toEqual([200,409,200])
          expect(claims).toEqual([200,409,200])
          expect(lifecycle.slice(0,5).sort()).toEqual(["cancel","claim","release","speak","start"])
          expect(lifecycle.slice(5).sort()).toEqual(["claim","finish","release","speak","start","survivor-exit"])
          return result
        }
        if (companion) {
          const results = await Promise.all([running, companion])
          console.log("Twin exits", results, "starts", captureStarts, "speech requests", spoken.length)
          expect(results).toEqual(["ok","ok"])
          expect(readFileSync(join(home,"rune-second","boot.json"),"utf8")).toContain("content.live")
          expect(captureStarts.slice(0,2)).toEqual([200,409])
          expect(captureStarts[2]).toBe(200)
          if (transfer) {
            console.log("Transfer", lifecycle.join(" "), "claims", claims)
            expect(captureStarts).toEqual([200,409,200])
            expect(claims).toEqual([200,409,200])
            const cut = lifecycle.indexOf("owner-exit")
            expect(lifecycle.slice(0,cut).sort()).toEqual(["cancel","claim","release","speak","start"])
            expect(lifecycle.slice(cut+1).sort()).toEqual(["claim","finish","release","speak","start","survivor-exit"])
          } else expect(claims.sort()).toEqual([200,409])
          const probe = (op: string, key?: string) => channel((async function* () {
            yield Buffer.from(JSON.stringify({op,key}))
          })())
          for (const [open, close] of [["start","cancel"],["claim","release"]]) {
            const response = await probe(open)
            console.log("Twin after exit", open, response.status)
            expect(response.status).toBe(200)
            const {key} = await response.json() as {key:string}
            expect((await probe(close,key)).status).toBe(200)
          }
        }
        return running
      })
      expect(result).toBe("ok")
      if (process.env.VOICE_TEST_MOTION) expect(motionVerified).toBe(true)
      const marks = readFileSync(trace, "utf8")
      console.log("Desktop marks", marks.match(/server\.answered|content\.live|plugins\.started|window\.shown|storage\.flushed/g))
      expect(marks.includes("server.answered")).toBe(true)
      expect(marks.includes("content.live")).toBe(true)
      if (chords) {
        console.log("Voice Desktop keyboard delivered",keysDelivered,lifecycle.join(","),"late",lateFrames)
        expect(keysDelivered).toBe(true)
        if (denyMic) expect(permissionTrace).toEqual(["error:true","recording:false","live-stopped:true","live:false"])
        expect(routeTrace).toEqual(["sound",...(denyMic?["dictate",...(earlyKeys?["ready-dictate"]:[]),"denied-V:true:true:true"]:[]),"dictate","dictated:true:true:true",
          ...(denyMic?["live",...(earlyKeys?["ready-live"]:[]),"denied-L:true:true:true"]:[]),"live","ended:true:true:true",
          "settings","settings:true:true:false","restored:true:true:true"])
        expect(lifecycle).toEqual([...(denyMic?["start","cancel"]:[]),"start","finish",...(denyMic?["live","cancel"]:[]),"live","claim","release","cancel"])
        expect(lateFrames).toBe(0)
      }
      if (silentFirst) expect(silentCount).toBe(entryProbe ? 2 : 1)
      if (entryProbe) expect(routeTrace).toEqual(["Ctrl+Alt+V|Ctrl+Alt+L|Ctrl+Alt+M|Ctrl+Alt+S",
        "home:false:true:send:false:true","draft:true:true","new:false:true:send:true:true","draft:true:true"])
      if (speaker) {
        expect(clips).toBe(1)
        if (clone) {
          expect(previewReturned).toBeGreaterThan(slowPreview ? 34000 : 0)
          expect(previewReleased).toBeGreaterThan(previewReturned)
        }
        expect(yield* Effect.promise(() => launch(true))).toBe("ok")
        expect(clips).toBe(1)
        if (clone) {
          expect(cloneVoices).toEqual(["clone:demo-123abc"])
          if (!audioFixture) {
            expect(cloneCaptureOps).toEqual([])
            console.log("Voice Desktop clone capture operations",cloneCaptureOps.length)
          }
          expect(existsSync(join(library,"sample.wav"))).toBe(false)
          expect(JSON.parse(readFileSync(join(library,"clones.json"),"utf8"))).toEqual({})
          console.log("Voice Desktop synthetic clone preview and removal verified")
        }
      }
      if (entryProbe) {
        expect(lifecycle).toEqual(["start","finish","start","finish"])
        expect(draftSessions).toHaveLength(2)
        expect(new Set([chat.data.id,other.data.id,...draftSessions]).size).toBe(4)
      }
      if (liveEntry) {
        console.log("Voice Desktop Live entry results",JSON.stringify({lifecycle,providerModels,lateFrames}))
        expect(routeTrace).toEqual(["selected:false:true:voicefixture:chat","before:false:true:voicefixture:chat","during:true:true:voicefixture:chat","after:true:true:voicefixture:chat"])
        expect(draftSessions).toEqual([pinned,pinned])
        expect([chat.data.id,other.data.id]).not.toContain(pinned)
        // A freshly created session may also ask the provider for a title.
        // The prompt count and exact user/assistant history are checked below.
        expect(providerModels.length).toBeGreaterThan(0)
        expect(new Set(providerModels)).toEqual(new Set(["chat"]))
        expect(lifecycle.sort()).toEqual(["cancel","claim","live","release"])
        expect(lateFrames).toBe(0)
      }
      for (const session of new Set([chat.data.id, other.data.id,...draftSessions])) {
        for (const endpoint of ["message", "inbox"]) {
          const response = yield* request(`/api/session/${session}/${endpoint}`, {
            headers: { authorization: `Basic ${btoa("opencode:fixture")}` },
          })
          expect(response.status).toBe(200)
          const records = (yield* Effect.promise(() => response.json())) as { data: unknown[] }
          if (replies && endpoint === "message" && (!live || session === pinned)) {
            // Native v2 includes the successful execution boundary in history.
            if (multi) console.log("Voice history",records.data.map((item:any)=>item.type).join(","))
            expect(records.data).toHaveLength(multi ? 6 : 3)
            if (multi) expect(records.data.map((item:any)=>item.type)).toEqual(["idle","assistant","user","idle","assistant","user"])
            expect(records.data).toContainEqual(expect.objectContaining({type:"idle", outcome:"succeeded"}))
            expect(records.data).toContainEqual(expect.objectContaining({type:"user"}))
            expect(records.data).toContainEqual(expect.objectContaining({ type: "assistant",
              time: expect.objectContaining({completed: expect.any(Number)}),
              content: expect.arrayContaining([expect.objectContaining({type:"text", text: session === chat.data.id || liveEntry ? answer : background})]) }))
          } else expect(records.data.length).toBe(0)
        }
      }
      if (replies) {
        if (live) {
          console.log("Voice Desktop Live result", prompts.length,stops,interrupted,liveClosed)
          console.log("Voice busy chat rejected during native execution",busyRejected)
          expect(busyRejected).toBe(true)
          expect(liveClosed && interrupted).toBe(true)
          if (cadence) {
            console.log("Voice Desktop Live cadence", JSON.stringify({interruptAt,timing}))
            if (!timing) throw Error("No speaking-to-listening canvas transition")
            expect(timing.first).toBeLessThan(timing.speech)
            expect(timing.speech).toBeLessThan(interruptAt)
            expect(timing.resumed-interruptAt).toBeGreaterThanOrEqual(0)
            expect(timing.resumed-interruptAt).toBeLessThan(500)
            expect(timing.speakingFrames).toBeGreaterThan(1)
            expect(timing.frames).toBeGreaterThan(30)
            expect(timing.median).toBeGreaterThan(0)
            expect(timing.p95).toBeLessThan(100)
          }
          if (failFrame) expect(faultSent).toBe(true)
        }
        expect(prompts).toEqual(live && !multi ? [200] : [200, 200])
        if (navigation) {
          expect(responses).toBe(2)
          if (loss) {
            console.log("Voice Desktop navigation loss",loss,routeTrace.join(","),lifecycle.join(","),cancelledAt-startedAway,stoppedAt-startedAway,lateFrames)
            expect(routeTrace.slice(0,4)).toEqual(["home-play","away","lead","away-play"])
            expect(routeTrace.slice(4,6).sort()).toEqual(["absent","stopped"])
            expect(routeTrace.slice(6)).toEqual([...(loss === "replace" ? ["reopened"] : []),"tail","survivor","back"])
            expect(lifecycle.sort()).toEqual(["cancel","claim","claim","live","release","release"])
            expect(lateFrames).toBe(0)
            for (const end of [cancelledAt,stoppedAt]) {
              expect(end-startedAway).toBeGreaterThan(300)
              expect(end-startedAway).toBeLessThan(2000)
            }
          } else expect(routeTrace).toEqual(["home-play","away","lead","away-play","finished","tail","away-play","finished","back"])
        }
        expect(spoken).toEqual(loss ? [answer,lead] : navigation ? [answer,lead,tail] : multi ? [answer,answer] : transfer ? [answer,preview] : [answer])
        expect(clips).toBe(loss ? 2 : navigation ? 3 : transfer || multi ? 2 : 1)
        console.log("Voice Desktop selected speech count", clips, "both inboxes empty")
        if (process.env.VOICE_TEST_LONG_HISTORY === "1") yield* Effect.promise(async () => {
          // Hold the reader, not the server: all records and cursors come from v2.
          const transport = localTransport(base,`Basic ${btoa("opencode:fixture")}`)
          const signal = AbortSignal.timeout(30000)
          const created = await fetch(new URL("/api/session",base),{method:"POST",signal,
            headers:{authorization:`Basic ${btoa("opencode:fixture")}`,"content-type":"application/json"},
            body:JSON.stringify({title:"History fixture",model,location:{directory:home}})})
          expect(created.ok).toBe(true)
          const sid = (await created.json()).data.id
          const path = `/api/session/${sid}`
          let ready = false
          const pages:number[] = []
          const events:string[] = []
          const wait = async () => { signal.throwIfAborted(); await Bun.sleep(75) }
          const bind = nativeLive(async (url:string,s:AbortSignal,body?:object,method?:"DELETE") => {
            if (!url.startsWith(path+"/message?")) return transport(url,s,body,method)
            while (!ready) await wait()
            const result = await transport(url,s)
            pages.push((await result.clone().json()).data.length)
            return result
          })
          const binding = await bind(sid,home,signal,model)
          binding.attach({inboxDelivered:({inboxID}:{inboxID:string})=>events.push(inboxID),
            executionEnded:({outcome}:{outcome:string})=>events.push(outcome)})
          const id = binding.newInboxID()
          await binding.prompt("First history fixture",{id})
          let count = 0
          for (let turn=0;turn<16;turn++) {
            if (turn) expect((await transport(path+"/prompt",signal,
              {text:`History fixture ${turn}`,delivery:"queue",resume:true})).ok).toBe(true)
            for (;;) {
              await wait()
              const rows = (await (await transport(path+"/message?order=desc&limit=64",signal)).json()).data
              if (rows.length<=count || rows[0]?.type!=="idle") continue
              expect(rows[0].outcome).toBe("succeeded")
              count = rows.length
              break
            }
            if (count>32) break
          }
          expect(count).toBeGreaterThan(32)
          ready = true
          while (!events.length) await wait()
          console.log("Voice Desktop Live long history",count,pages.join(","),events[0]===id,events[1])
          expect(pages).toEqual([32,count-32])
          expect(events).toEqual([id,"succeeded"])
        })
        if (routing) {
          console.log("Voice routing events",JSON.stringify(routeTrace))
          expect(routeDriverFailed).toBe(false)
          expect(routeTrace).toEqual(["selected","clip","other","returned"])
          yield* Effect.promise(async () => {
            const transport = localTransport(base,`Basic ${btoa("opencode:fixture")}`)
            const life = new AbortController()
            const path = `/api/session/${pinned}`
            // Park synthetic prompts deterministically instead of racing the runner.
            // The adapter still sends steer; only this fixture suppresses wake-up.
            const bind = nativeLive((url:string, signal:AbortSignal, body?:object, method?:"DELETE") =>
              transport(url,signal,body ? {...body,resume:false} : undefined,method))
            const binding = await bind(pinned,home,life.signal,model)
            const unrelated = await transport(path+"/prompt",life.signal,
              {text:"unrelated fixture",delivery:"queue",resume:false})
            expect(unrelated.ok).toBe(true)
            const foreign = (await unrelated.json()).data.id
            const id = binding.newInboxID()
            await binding.prompt("pending voice fixture",{id})
            const ids = async () => {
              const result = await transport(path+"/inbox",AbortSignal.timeout(3000))
              return (await result.json()).data.map((item:{id:string})=>item.id).sort()
            }
            expect(await ids()).toEqual([foreign,id].sort())
            life.abort()
            expect(await binding.cancelPending(foreign)).toBe("unknown")
            expect(await binding.cancelPending(id)).toBe("cancelled")
            expect(await ids()).toEqual([foreign])
            console.log("Voice withdrawal: two pending, only acknowledged voice ID removed")
          })
        }
      } else console.log("Voice Desktop: empty histories and inboxes",2+draftSessions.length)
      if (audioFixture) {
        console.log("Voice Desktop requests", desktopCalls, "nine words", recognized)
        expect(recognized).toBe(true)
        if (delayed) expect(held).toBe(true)
      }
    }
    const { code } = (yield* Effect.promise(() => pair.json())) as { code: string }
    const result = yield* request(`/auth/connect/${code}`, {
      headers: { accept: "application/json", "sec-fetch-site": "same-origin" },
    })
    const value = result.headers.get("set-cookie")
    expect(Boolean(value?.includes("Path=/api/voice/") && value.includes("HttpOnly"))).toBe(true)
    const headers = { cookie: value!.split(";")[0]! }
    const wasm = [...assets.keys()].find((name) => name.endsWith(".wasm"))
    expect((yield* request(`/api/voice/${wasm}`)).status).toBe(403)
    const response = yield* request(`/api/voice/${wasm}`, { headers })
    expect(response.headers.get("content-type")).toBe("application/wasm")
    const data = yield* Effect.promise(() => response.arrayBuffer())
    expect(createHash("sha256").update(new Uint8Array(data)).digest("hex")).toBe(assets.get(wasm).sha256)
    const worker = yield* request("/api/voice/voice-worker.js", { headers })
    expect(worker.headers.get("service-worker-allowed")).toBe("/api/voice/")
    for (const [name, type] of [
      ["install/voice.webmanifest", "application/manifest+json"],
      ["install/apple.png", "image/png"],
      ["install/small.png", "image/png"],
      ["install/large.png", "image/png"],
      ["install/mask.png", "image/png"],
    ] as const) {
      const file = yield* request(`/api/voice/${name}`, { headers })
      expect(file.status).toBe(200)
      expect(file.headers.get("content-type")).toBe(type)
      const bytes = yield* Effect.promise(() => file.arrayBuffer())
      expect(createHash("sha256").update(new Uint8Array(bytes)).digest("hex")).toBe(assets.get(name).sha256)
    }
    const index = yield* request("/api/voice/", { headers })
    expect(yield* Effect.promise(() => index.text())).toContain('name="voice-channel" content="native-v1"')
    expect(index.headers.get("cache-control")).toContain("no-store")
    expect((yield* request("/api/voice/release.json", { headers })).status).toBe(404)
    expect((yield* request("/api/info", { headers })).status).toBe(401)
    const meta = { origin: `https://${base.host}`, "sec-fetch-site": "same-origin",
      "content-type": "application/octet-stream", "x-voice-run": crypto.randomUUID() }
    const post = (path: string, body = Buffer.alloc(0)) =>
      request("/api/voice/" + path, { method: "POST", headers: { ...headers, ...meta }, body })
    expect((yield* request("/api/voice/preview/heart", { method: "POST", headers: meta })).status).toBe(403)
    const { bindPreview } = yield* Effect.promise(() =>
      import(pathToFileURL(join(dir, "web/install/playback.mjs")).href))
    const phases: string[] = []
    let wav: Buffer = Buffer.alloc(0)
    let starts = 0
    // Simulate only the physical audio sink. Feed its actual input into dictation.
    const device = Object.assign(new EventTarget(), {
      document: new EventTarget(),
      fetch: (url: URL, init: RequestInit) =>
        fetch(new URL(url.pathname, base), { ...init, headers: { ...headers, ...meta } }),
      AudioContext: class extends EventTarget {
        state = "running"
        async resume() {}
        async close() {}
        async decodeAudioData(bytes: ArrayBuffer) { wav = Buffer.from(bytes); return {} }
        createBufferSource() {
          return {
            onended: () => {},
            start() { starts++; queueMicrotask(() => this.onended()) },
            connect() {}, disconnect() {}, stop() {},
          }
        }
      },
    })
    const listen = bindPreview(new URL("/api/voice/", meta.origin), (phase: string) => phases.push(phase), device)
    yield* Effect.promise(() => listen("heart"))
    expect(phases).toEqual(["preview", "idle"])
    expect(starts).toBe(1)
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF")
    expect(wav.readUInt32LE(24)).toBe(24000)
    const dataOffset = wav.indexOf("data", 12) + 8
    expect(dataOffset).toBeGreaterThan(8)
    const pcm = Buffer.alloc(Math.floor(wav.readUInt32LE(dataOffset - 4) / 3) * 2)
    for (let i = 0; i < pcm.length / 2; i++)
      pcm.writeInt16LE(wav.readInt16LE(dataOffset + Math.floor(i * 1.5) * 2), i * 2)
    const start = yield* post("channel/start")
    expect(start.status).toBe(200)
    const identity = (yield* Effect.promise(() => start.json())) as { run: string; turn: string }
    for (let i = 0; i < pcm.length; i += 3200) {
      const samples = pcm.subarray(i, i + 3200)
      const packet = Buffer.alloc(27 + samples.length)
      packet[0] = 1
      packet.writeBigUInt64BE(BigInt(identity.run), 1)
      packet.writeBigUInt64BE(BigInt(identity.turn), 9)
      packet.writeBigUInt64BE(BigInt(i / 3200), 17)
      packet.writeUInt16BE(samples.length, 25)
      samples.copy(packet, 27)
      expect((yield* post("channel/frame", packet)).status).toBe(200)
    }
    const finish = yield* post("channel/finish")
    expect(finish.status).toBe(200)
    const draft = (yield* Effect.promise(() => finish.json())) as { text: string }
    expect(draft.text.toLowerCase().match(/[a-z]+/g)?.join(" ") ===
      "the quick brown fox jumps over the lazy dog").toBe(true)
    expect((yield* request("/api/voice-desktop", { method: "POST", headers, body: "{}" })).status).toBe(403)
    const panel = yield* Effect.promise(() => new Promise<string>(resolve => {
      execFile(process.env.VOICE_TEST_NODE!, [
        process.env.VOICE_TEST_PANEL!, dir, "--native", base.origin,
      ], { windowsHide: true, timeout: 120000, encoding: "utf8" },
      (error, stdout, stderr) => resolve(error ? stderr.slice(-250) : stdout))
    }))
    expect(panel).toContain("Synthetic nine-word draft appended in packaged panel")
  }),
  240_000,
)

it.live("Voice enrollment runs only after successful native JSON pairing", () =>
  Effect.gen(function* () {
    let enrolled = 0
    const server = yield* ServerProcess.start<never, never>(
      { hostname: "127.0.0.1", port: 0, password: "fixture", database: { path: ":memory:" },
        models: { fetch: false }, app: { version: "test-version" } },
      undefined,
      undefined,
      undefined,
      (denied) => ({
        paired() {
          enrolled++
          return "fixture=paired; Path=/api/voice/; HttpOnly; Secure; SameSite=Strict"
        },
        async handle(request) {
          if ((await denied()) !== undefined || request.headers.cookie !== "fixture=paired")
            return new Response(null, { status: 403 })
          return new Response(new Uint8Array([0, 97, 115, 109]), {
            headers: { "content-type": "application/wasm" },
          })
        },
        async dispose() {},
      }),
    )
    const request = (path: string, init: RequestInit = {}) =>
      Effect.promise(() => fetch(new URL(path, HttpServer.formatAddress(server.address)), {
        ...init, redirect: "manual",
      }))
    expect((yield* request("/api/voice/")).status).toBe(403)
    const pair = yield* request("/api/pair", {
      method: "POST", headers: { authorization: `Basic ${btoa("opencode:fixture")}` },
    })
    expect(pair.status).toBe(200)
    const { code } = (yield* Effect.promise(() => pair.json())) as { code: string }
    const path = `/auth/connect/${code}`
    expect((yield* request(path, { headers: { accept: "text/html" } })).status).toBe(302)
    expect(enrolled).toBe(0)
    const json = { headers: { accept: "application/json" } }
    const result = yield* request(path, json)
    expect(result.status).toBe(200)
    expect(result.headers.get("set-cookie")).toContain("fixture=paired;")
    expect((yield* request(path, json)).status).toBe(401)
    expect(enrolled).toBe(1)
    const options = { headers: { cookie: "fixture=paired" } }
    const asset = yield* request("/api/voice/", options)
    expect(asset.headers.get("content-type")).toBe("application/wasm")
    expect(Array.from(new Uint8Array(yield* Effect.promise(() => asset.arrayBuffer())))).toEqual([0, 97, 115, 109])
    expect((yield* request("/api/info", options)).status).toBe(401)
  }),
)
