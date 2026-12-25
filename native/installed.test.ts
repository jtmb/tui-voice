import { expect } from "bun:test"
import { Effect } from "effect"
import { HttpServer } from "effect/http"
import { it } from "../../core/test/lib/effect"
import { ServerProcess } from "../src/process"
import { pathToFileURL } from "node:url"
import { join } from "node:path"
import { mkdirSync, writeFileSync, rmSync, readFileSync } from "node:fs"
import { execFile } from "node:child_process"

it.live("installed Voice starts from the native listener without an injected factory", () =>
  Effect.gen(function* () {
    const authorization = `Basic ${btoa("opencode:fixture")}`
    const directory = process.env.OPENCODE_TEST_HOME!
    expect(Boolean(directory && directory === (process.env.USERPROFILE ?? process.env.HOME))).toBe(true)
    const model = {providerID:"voicefixture",id:"chat"}
    const config = {project:false,claude:false,content:JSON.stringify({
      plugins:[pathToFileURL(process.env.TUI_VOICE_RELEASE!).href],
      policies:[{action:"provider.use",resource:"*",effect:"deny"},
        {action:"provider.use",resource:"voicefixture",effect:"allow"}],
      providers:{voicefixture:{package:"@opencode/ai/providers/openai-compatible",
        settings:{baseURL:"http://127.0.0.1:49491/v1",apiKey:"fixture"},models:{chat:{},alternate:{}}}},
    })}
    let starts = 0, stops = 0
    const bindServer = (port:number) => ServerProcess.start<never, never>(
      { hostname:"127.0.0.1", port, password:"fixture", database:{path:":memory:"},
        models:{fetch:false}, app:{version:"2.6.3"}, config },
      { onListen: address => Effect.sync(() => {
        // Assign a synthetic external origin to the ephemeral test port.
        process.env.TUI_VOICE_ORIGIN = "https://" + new URL(HttpServer.formatAddress(address)).host
        starts++
        return Effect.sync(() => { stops++ })
      }) },
    )
    if (process.env.VOICE_TEST_LIFECYCLE === "1") {
      const send = async (base:URL, body:object) => {
        const res = await fetch(new URL("/api/voice-desktop",base),{
          method:"POST",headers:{authorization,"content-type":"application/json",connection:"close"},
          signal:AbortSignal.timeout(5000),body:JSON.stringify(body),
        })
        return {status:res.status,text:await res.text()}
      }
      const claim = {op:"claim",message:"msg_lifecycle"}
      const first = yield* Effect.scoped(Effect.gen(function* () {
        const bound = yield* bindServer(0)
        const url = new URL(HttpServer.formatAddress(bound.address))
        const reader = yield* Effect.promise(()=>send(url,claim))
        expect(reader.status).toBe(200)
        const key = JSON.parse(reader.text).key
        expect(key).toBeTruthy()
        const collision = yield* Effect.flip(Effect.scoped(bindServer(Number(url.port))))
        // Like ServerProcess.addressInUse, inspect the system error, not its display text.
        expect((collision as {cause?:{code?:string}}).cause?.code).toBe("EADDRINUSE")
        expect(starts).toBe(1)
        expect((yield* Effect.promise(()=>send(url,{op:"renew",key}))).status).toBe(200)
        return {url,key}
      }))
      expect(stops).toBe(1)
      yield* Effect.scoped(Effect.gen(function* () {
        const rebound = yield* bindServer(Number(first.url.port))
        expect(new URL(HttpServer.formatAddress(rebound.address)).origin).toBe(first.url.origin)
        expect((yield* Effect.promise(()=>send(first.url,{op:"renew",key:first.key}))).status).toBe(403)
        const fresh = yield* Effect.promise(()=>send(first.url,claim))
        expect(fresh.status).toBe(200)
        const key = JSON.parse(fresh.text).key
        expect(key).toBeTruthy()
        expect(key).not.toBe(first.key)
        expect((yield* Effect.promise(()=>send(first.url,{op:"release",key}))).status).toBe(200)
      }))
      expect(starts).toBe(2)
      expect(stops).toBe(2)
      console.log("Voice Desktop lifecycle: EADDRINUSE, incumbent renew 200, same-port restart, stale key 403, new claim/release 200, two shutdown callbacks")
    }
    const server = yield* bindServer(0)
    const base = new URL(HttpServer.formatAddress(server.address))
    const request = (path:string, init:RequestInit = {}) =>
      Effect.promise(() => fetch(new URL(path,base), {...init, redirect:"manual"}))
    const desktop = {method:"POST", body:JSON.stringify({op:"capabilities"})}
    expect((yield* request("/api/voice-desktop",desktop)).status).toBe(403)
    const caps = yield* request("/api/voice-desktop",{...desktop, headers:{authorization}})
    expect(caps.status).toBe(200)
    expect(yield* Effect.promise(() => caps.json())).toEqual({live:true})
    expect((yield* request("/api/voice/")).status).toBe(403)
    const pair = yield* request("/api/pair",{method:"POST",headers:{authorization}})
    expect(pair.status).toBe(200)
    const {code} = (yield* Effect.promise(() => pair.json())) as {code:string}
    const redeemed = yield* request(`/auth/connect/${code}`,{headers:{accept:"application/json","sec-fetch-site":"same-origin"}})
    expect(redeemed.status).toBe(200)
    const {token} = (yield* Effect.promise(() => redeemed.json())) as {token:string}
    expect(token).toBeTruthy()
    const paired = {authorization:`Basic ${btoa("opencode:"+token)}`}
    expect((yield* request("/api/info",{headers:paired})).status).toBe(200)
    expect((yield* request("/api/voice-desktop",{...desktop,headers:paired})).status).toBe(403)
    const cookie = redeemed.headers.get("set-cookie")!.split(";")[0]!
    const app = yield* request("/api/voice/",{headers:{cookie}})
    expect(app.status).toBe(200)
    expect(yield* Effect.promise(() => app.text())).toContain('name="voice-channel" content="native-v1"')
    expect((yield* request("/api/info",{headers:{cookie}})).status).toBe(401)
    expect((yield* request("/api/info",{headers:{authorization}})).status).toBe(200)
    const inventory = yield* request(`/api/plugin?directory=${encodeURIComponent(directory)}`,{headers:{authorization}})
    expect(inventory.status).toBe(200)
    const inventoryText = yield* Effect.promise(() => inventory.text())
    expect(inventoryText).toContain("tui-voice")
    const post = (path:string, body:object) => request(path,{method:"POST",
      headers:{authorization,"content-type":"application/json"},body:JSON.stringify(body)})
    if (process.env.VOICE_TEST_HTTP_PLAYBACK === "1") {
      const endpoint = "/api/voice-desktop"
      const claim = {op:"claim",message:"msg_http_playback"}
      const denied = (body:object, headers:Record<string,string>) =>
        request(endpoint,{method:"POST",headers:{"content-type":"application/json",...headers},body:JSON.stringify(body)})
      for (const headers of [{},{cookie},{authorization,origin:base.origin},
        {authorization,"sec-fetch-site":"same-origin"}] as Record<string,string>[])
        expect((yield* denied(claim,headers)).status).toBe(403)
      const reader = yield* post(endpoint,claim)
      expect(reader.status).toBe(200)
      const {key:readerKey} = (yield* Effect.promise(() => reader.json())) as {key:string}
      expect(readerKey).toBeTruthy()
      const phrase = "The quick brown fox jumps over the lazy dog. "
      const chunk = {op:"chunk",key:readerKey,text:(phrase+"x".repeat(120)).slice(0,120)}
      const speak = {op:"speak",key:readerKey,text:phrase,voice:"heart"}
      for (const body of [chunk,speak]) {
        expect((yield* denied(body,{})).status).toBe(403)
        expect((yield* denied(body,{cookie})).status).toBe(403)
        expect((yield* post(endpoint,{...body,key:"wrong"})).status).toBe(403)
      }
      const selected = yield* post(endpoint,chunk)
      expect(selected.status).toBe(200)
      const {length} = (yield* Effect.promise(() => selected.json())) as {length:number}
      expect(length).toBe(phrase.length)
      const result = yield* Effect.promise(async () => {
        // Mirror Desktop's reader heartbeat during cold synthesis.
        const renewals:Promise<number>[] = []
        const timer = setInterval(() => {
          renewals.push(fetch(new URL(endpoint,base),{
            method:"POST",headers:{authorization,"content-type":"application/json"},
            body:JSON.stringify({op:"renew",key:readerKey}),signal:AbortSignal.timeout(4000),
          }).then(async r=>{await r.text();return r.status}).catch(()=>0))
        },1000)
        try {
          return await fetch(new URL(endpoint,base),{
            method:"POST",headers:{authorization,"content-type":"application/json"},
            body:JSON.stringify({...speak,text:chunk.text.slice(0,length)}),signal:AbortSignal.timeout(90000),
          })
        } finally {
          clearInterval(timer)
          for (const status of await Promise.all(renewals)) expect(status).toBe(200)
          console.log("Voice Desktop reader renewals during synthesis",renewals.length)
        }
      })
      expect(result.status).toBe(200)
      expect(result.headers.get("cache-control")).toContain("no-store")
      const blocks = (yield* Effect.promise(() => result.json())) as {offset:number;last:boolean;wav:string}[]
      let size = 0
      const clip = Buffer.concat(blocks.map((block,i) => {
        expect(block.offset).toBe(size)
        expect(block.last).toBe(i===blocks.length-1)
        const bytes = Buffer.from(block.wav,"base64")
        size += bytes.length
        return bytes
      }))
      expect(clip.toString("ascii",0,4)).toBe("RIFF")
      expect(clip.readUInt32LE(4)+8).toBe(size)
      expect(clip.readUInt32LE(24)).toBe(24000)
      const data = clip.indexOf("data",36)
      expect(data).toBeGreaterThanOrEqual(36)
      expect(clip.readUInt32LE(data+4)+data+8).toBe(size)
      expect(clip.subarray(data+8).some(byte=>byte!==0)).toBe(true)
      expect((yield* post(endpoint,{op:"release",key:readerKey})).status).toBe(200)
      for (const body of [chunk,speak]) expect((yield* post(endpoint,body)).status).toBe(403)
      expect((yield* post(endpoint,claim)).status).toBe(409)
      console.log("Voice Desktop HTTP playback: missing auth, cookie, browser headers, wrong/released keys 403; duplicate 409; PCM bytes",size-data-8)
    }
    const created = yield* post("/api/session",{model,location:{directory}})
    expect(created.status).toBe(200)
    const chat = (yield* Effect.promise(() => created.json())) as {data:{id:string}}
    const start = {op:"live",session:chat.data.id,directory,model}
    const providerPath = "/api/provider/voicefixture?" + new URLSearchParams({"location[directory]":directory})
    let provider = yield* request(providerPath,{headers:{authorization}})
    // A cold location publishes the configured provider asynchronously.
    // Wait for catalog readiness only; never replay a Live operation.
    for (let i=0; provider.status === 404 && i<20; i++) {
      yield* Effect.sleep("250 millis")
      provider = yield* request(providerPath,{headers:{authorization}})
    }
    console.log("Voice Desktop installed provider",provider.status)
    expect(provider.status).toBe(200)
    const catalog = yield* request("/api/model?" + new URLSearchParams({"location[directory]":directory}),{headers:{authorization}})
    expect(catalog.status).toBe(200)
    const models = (yield* Effect.promise(() => catalog.json())) as {data:{id:string;providerID:string;enabled?:boolean}[]}
    console.log("Voice Desktop installed catalog",models.data.length,models.data.filter(m => m.providerID === model.providerID).map(m => m.id))
    expect(models.data.some(m => m.providerID === model.providerID && m.id === model.id && m.enabled !== false)).toBe(true)
    expect((yield* post("/api/voice-desktop",{...start,model:{...model,id:"other"}})).status).toBe(403)
    const live = yield* post("/api/voice-desktop",start)
    expect(live.status).toBe(200)
    const {key} = (yield* Effect.promise(() => live.json())) as {key:string}
    if (process.env.VOICE_TEST_LOCATION_RELOAD === "1") {
      const workers = () => Effect.promise(() => new Promise<number[]>((resolve,reject) =>
        execFile(process.env.VOICE_TEST_OBSERVER!,["-B","-c",`
import json,psutil,sys
owned=[]
for p in psutil.Process(int(sys.argv[1])).children():
    try:
        args=p.cmdline()
        if p.name().lower() in ('tui-voice-bridge.exe','tui-voice-bridge') or '--browser-pcm' in args:
            owned.append(p.pid)
    except psutil.NoSuchProcess: pass
print(json.dumps(owned))
`,String(process.pid)],{windowsHide:true,timeout:5000},(err,out) =>
          err ? reject(err) : resolve(JSON.parse(out)))))
      const before = yield* workers()
      expect(before.length).toBe(2)
      const endpoint = "/api/voice-desktop"
      const claimed = yield* post(endpoint,{op:"claim"})
      expect(claimed.status).toBe(200)
      const reader = (yield* Effect.promise(()=>claimed.json()) as Effect.Effect<{key:string}>).key
      expect(reader).toBeTruthy()
      const reloaded = yield* request("/api/location/reload",{method:"POST",headers:{authorization}})
      expect(reloaded.status).toBe(204)
      expect(yield* workers()).toEqual([])
      for (const pid of before) expect(()=>process.kill(pid,0)).toThrow()
      expect((yield* post(endpoint,{op:"cancel",key})).status).toBe(403)
      expect((yield* post(endpoint,{op:"renew",key:reader})).status).toBe(403)
      const fresh = yield* post(endpoint,start)
      expect(fresh.status).toBe(200)
      const next = (yield* Effect.promise(()=>fresh.json()) as Effect.Effect<{key:string}>).key
      expect(next).not.toBe(key)
      expect((yield* workers()).length).toBe(2)
      expect((yield* post(endpoint,{op:"cancel",key:next})).status).toBe(200)
      expect(yield* workers()).toEqual([])
      console.log("Voice Desktop location reload 204; bridge/helper 2 -> 0; stale capture and reader 403; fresh Live 200; workers 2 -> 0")
    } else {
      expect((yield* post("/api/voice-desktop",{op:"cancel",key})).status).toBe(200)
    }
    console.log("Voice Desktop installed loopback: plugin found, model mismatch 403, Live 200, cancel 200")
    console.log("Voice Desktop installed registration: Live available, paired app 200, unpaired 403, unrelated API 401")
    if (process.env.VOICE_TEST_PACKAGE !== "1") return
    const headers = {cookie, origin:`https://${base.host}`, "sec-fetch-site":"same-origin",
      "content-type":"application/octet-stream","x-voice-run":crypto.randomUUID()}
    const audio = (path:string, body = Buffer.alloc(0)) =>
      request("/api/voice/" + path,{method:"POST",headers,body})
    const preview = yield* audio("preview/heart")
    expect(preview.status).toBe(200)
    const events = (yield* Effect.promise(() => preview.json())) as {wav:string}[]
    const wav = Buffer.concat(events.map(event => Buffer.from(event.wav,"base64")))
    expect(wav.toString("ascii",0,4)).toBe("RIFF")
    expect(wav.readUInt32LE(24)).toBe(24000)
    const offset = wav.indexOf("data",12)+8
    expect(offset).toBeGreaterThan(8)
    const pcm = Buffer.alloc(Math.floor(wav.readUInt32LE(offset-4)/3)*2)
    for (let i=0;i<pcm.length/2;i++)
      pcm.writeInt16LE(wav.readInt16LE(offset+Math.floor(i*1.5)*2),i*2)
    const opened = yield* audio("channel/start")
    expect(opened.status).toBe(200)
    const identity = (yield* Effect.promise(() => opened.json())) as {run:string;turn:string}
    for (let i=0;i<pcm.length;i+=3200) {
      const samples = pcm.subarray(i,i+3200)
      const packet = Buffer.alloc(27+samples.length)
      packet[0]=1
      packet.writeBigUInt64BE(BigInt(identity.run),1)
      packet.writeBigUInt64BE(BigInt(identity.turn),9)
      packet.writeBigUInt64BE(BigInt(i/3200),17)
      packet.writeUInt16BE(samples.length,25)
      samples.copy(packet,27)
      expect((yield* audio("channel/frame",packet)).status).toBe(200)
    }
    const finish = yield* audio("channel/finish")
    expect(finish.status).toBe(200)
    const draft = (yield* Effect.promise(() => finish.json())) as {text:string}
    expect(draft.text.toLowerCase().match(/[a-z]+/g)?.join(" ")).toBe("the quick brown fox jumps over the lazy dog")
    console.log("Voice Desktop distribution: paired Kokoro to Rust to Whisper, nine words")
    const pkg = process.env.TUI_VOICE_RELEASE!
    const driver = join(pkg,"driver")
    const profile = join(directory,"packaged-profile")
    mkdirSync(profile)
    mkdirSync(driver)
    yield* Effect.addFinalizer(() => Effect.sync(() => rmSync(driver,{recursive:true,force:true})))
    writeFileSync(join(driver,"plugin.toml"),'id = "voice-driver"\nname = "Voice driver"\nversion = "0.1.0"\ncontract = "1.21"\n')
    writeFileSync(join(driver,"init.js"),`
      module.exports = require("@opencode/plugin").defineWindow(ctx => {
        const sessionId = ${JSON.stringify(chat.data.id)}
        task.delay(2, () => ctx.services.Tabs.Open({sessionId}))
        task.delay(5, () => ctx.services.Layout.OpenPanel("tui-voice:tui-voice.panel",{sessionId}))
      })`)
    yield* Effect.promise(() => new Promise<void>((resolve,reject) => {
      let captured = false
      if (process.env.VOICE_TEST_DESKTOP) throw Error("Desktop launch disabled: no guaranteed minimized first frame")
      const child = execFile(process.env.VOICE_TEST_DESKTOP!,["--server",base.origin,"--directory",directory,
        "--plugin-dir",pkg,"--launch-trace",join(profile,"boot.json"),"--launch-trace-quit","21000"],
        {cwd:directory,windowsHide:true,timeout:40000,env:{...process.env,RUNE_DIRS_ROOT:profile,
          OPENCODE_SERVER_PASSWORD:"fixture", OPENCODE_BROWSER_PROFILE:join(profile,"browser"),
          OPENCODE_DISABLE_AUTOUPDATE:"1"}},err => err ? reject(err) : captured ? resolve() : reject(Error("No installed panel capture")))
      execFile("powershell.exe",["-NoProfile","-File",process.env.VOICE_TEST_CAPTURE!,String(child.pid),profile],
        {windowsHide:true,timeout:20000},err => {
          if (err) { child.kill(); reject(err) }
          else captured = true
        })
    }))
    expect(readFileSync(join(profile,"boot.json"),"utf8")).toContain("content.live")
    console.log("Voice Desktop distribution: isolated Desktop launched and exited")
  }), 180000)
