import test from "node:test"
import assert from "node:assert/strict"
import { desktopChannel } from "../src/desktop_channel.ts"
import { nativeDraft } from "../src/native_draft.ts"
import { localTransport, nativeLive } from "../src/native_live.ts"
import { createServer } from "node:http"
import { once } from "node:events"
import { LiveConversationController } from "../live_controller.ts"

test("overlapping location reloads fence new work and abort a pending Live bind", async () => {
  let resolve, entered
  const pending = new Promise(r=>{resolve=r})
  const started = new Promise(r=>{entered=r})
  const channel = desktopChannel("https://fixture.invalid",{},undefined,async (...args)=>{
    entered(args[2])
    return pending
  })
  const call = () => channel.handle([Buffer.from(JSON.stringify({op:"live",session:"s",directory:"d"}))])
  try {
    const bind = call()
    const signal = await started
    const [first,last] = await Promise.all([channel.suspend(),channel.suspend()])
    assert.equal(signal.aborted,true)
    first()
    assert.equal((await call()).status,503)
    last()
    resolve(undefined)
    assert.equal((await bind).status,409)
    assert.equal((await call()).status,403)
  } finally { await channel.close() }
})

test("failed reload waits for both workers and retries only the failed cleanup", async () => {
  const exit = Promise.withResolvers()
  let attempts = 0, released = 0
  const channel = desktopChannel("https://fixture.invalid", {
    connect: () => ({run:"1",turn:"1",async cancel() {
      if (++attempts === 1) throw Error("worker still closing")
    }}),
  }, {async revoke() { released++; await exit.promise }})
  const call = op => channel.handle([Buffer.from(JSON.stringify({op}))])
  assert.equal((await call("start")).status,200)
  assert.equal((await call("claim")).status,200)
  const failures = Promise.all([channel.suspend(),channel.suspend()].map(p =>
    assert.rejects(p,/worker still closing/)))
  await new Promise(resolve=>setImmediate(resolve))
  const during = (await call("capabilities")).status
  exit.resolve()
  await failures
  assert.equal(during,503)
  assert.equal((await call("start")).status,503)
  const resume = await channel.suspend()
  assert.equal(attempts,2)
  assert.equal(released,1)
  resume()
  assert.equal((await call("capabilities")).status,200)
  await channel.close()
})

test("disposing a capture grant does not poison a later Desktop reload", async () => {
  const origin = "https://fixture.invalid"
  let closes = 0
  const drafts = nativeDraft(origin,()=>({async cancel(){ closes++ }}))
  const channel = desktopChannel(origin,drafts)
  assert.equal((await channel.handle([Buffer.from('{"op":"start"}')])).status,200)
  await drafts.dispose()
  const resume = await channel.suspend()
  resume()
  assert.equal(closes,1)
  await channel.close()
})

test("cold provider after reload retries only catalog discovery", async () => {
  const model = {providerID:"local",id:"one"}
  let reads = 0
  const bind = nativeLive(async (route,_signal,body)=>{
    assert.equal(body,undefined)
    if (route.startsWith("/api/provider/local")) {
      if (++reads === 1) return new Response(null,{status:404})
      return Response.json({data:{id:"local",settings:{baseURL:"http://localhost:8080"}}})
    }
    if (route.startsWith("/api/model?")) {
      assert.equal(reads,2,"wait for the provider before reading a rebuilt catalog")
      return Response.json({data:[model]})
    }
    if (route === "/api/session/active") return Response.json({data:{}})
    assert.equal(route,"/api/session/ses_reload")
    return Response.json({data:{id:"ses_reload",location:{directory:"demo"},model}})
  })
  assert.ok(await bind("ses_reload","demo",new AbortController().signal,model))
  assert.equal(reads,2)
})

test("loopback Live preserves directory encoding and withdraws only the accepted turn after End", {timeout:6000}, async t => {
  const directory = "demo & fixtures/+ #é"
  const model = {providerID:"local",id:"one"}
  const sessionID = "ses_fixture"
  const attachments = [{name:"pending.png",mime:"image/png",data:"synthetic-only"}]
  const path = `/api/session/${sessionID}`
  const requests = [], queue = [{type:"user",sessionID,id:"msg_other"}]
  const server = createServer(async (req,res)=>{
    const url = new URL(req.url,"http://127.0.0.1")
    let raw = ""
    for await (const block of req) raw+=block
    const body = raw && JSON.parse(raw)
    requests.push({url,method:req.method,auth:req.headers.authorization,body})
    const reply = data=>res.end(JSON.stringify({data}))
    if(url.pathname===path) return reply({id:sessionID,location:{directory},model,attachments})
    if(url.pathname==="/api/session/active") return reply({})
    if(url.pathname==="/api/provider/local") return reply({id:"local",settings:{baseURL:"http://localhost:8080"}})
    if(url.pathname==="/api/model") return reply([model])
    if(url.pathname===path+"/prompt" && req.method==="POST") {
      queue.push({id:body.id,sessionID,type:"user"})
      return reply({id:body.id,sessionID})
    }
    if(url.pathname===path+"/inbox") return reply(queue)
    if(req.method==="DELETE" && url.pathname===path+"/inbox/"+queue[1]?.id) {
      queue.pop()
      return res.writeHead(204).end()
    }
    res.writeHead(404).end()
  })
  server.listen(0,"127.0.0.1")
  t.after(()=>{server.close();server.closeAllConnections()})
  await once(server,"listening")
  const origin = new URL(`http://127.0.0.1:${server.address().port}`)
  const run = new AbortController()
  const live = await nativeLive(localTransport(origin,"Bearer synthetic"))(sessionID,directory,run.signal,{...model,attachments})
  const id = live.newInboxID()
  await live.prompt("synthetic turn",{id})
  run.abort()
  assert.equal(await live.cancelPending(id),"cancelled")
  assert.deepEqual(queue.map(item=>item.id),["msg_other"])
  assert.ok(requests.every(r=>r.auth==="Bearer synthetic"))
  for(const route of ["/api/provider/local","/api/model"]) {
    const request = requests.find(r=>r.url.pathname===route)
    assert.equal(request.url.searchParams.get("location[directory]"),directory)
  }
  const writes = requests.filter(r=>r.method!=="GET")
  assert.deepEqual(writes.map(r=>[r.method,r.url.pathname]),[
    ["POST",path+"/prompt"],["DELETE",path+"/inbox/"+id],
  ])
  // The native composer alone owns files. No stored or pending attachment
  // may hitch a ride on Live's independent, text-only request.
  assert.deepEqual(writes[0].body,{id,delivery:"steer",text:"synthetic turn",resume:true})
  assert.equal(requests.at(-1).url.pathname,path+"/message/"+id)
})

for (const scenario of ["split","repeat","budget"]) test(scenario==="budget" ? "native history refuses a 33rd page without acknowledging delivery" :
  scenario==="repeat" ? "repeated cursor cannot confirm Live delivery" :
  "long native history matches the nearest idle boundary across pages", {timeout:4000}, async () => {
  const session = {id:"ses_long",location:{directory:"here"},model:{providerID:"local",id:"one"}}
  const pages = [], delivered = []
  const done = Promise.withResolvers()
  let id
  const bind = nativeLive(async (path,signal,body) => {
    if (body) {
      id = body.id
      return Response.json({data:{id,sessionID:session.id}})
    }
    if (path.includes("/message?")) {
      pages.push(path)
      if (pages.length>32) throw Error("Unexpected history request")
      if (scenario==="budget") return Response.json({
        data:[{type:"idle",outcome:"succeeded"}],
        cursor:{next:`page-${pages.length}`},
      })
      if (pages.length === 1 || scenario==="repeat") return Response.json({
        data:[{type:"idle",outcome:"failed"},{type:"user",id:"msg_newer"},
          {type:"idle",outcome:"succeeded"},...Array(29).fill({type:"assistant"})],
        cursor:{next:"a+/=&b"},
      })
      return Response.json({data:[{type:"assistant"},{type:"user",id},{type:"idle",outcome:"interrupted"}]})
    }
    return Response.json({data:path.endsWith("/active") ? {} : path.includes("/provider/") ?
      {id:"local",settings:{baseURL:"http://localhost:8080"}} :
      path.startsWith("/api/model?") ? [session.model] : session})
  })
  const live = await bind(session.id,"here",new AbortController().signal,session.model)
  live.attach({inboxDelivered:event=>delivered.push(event.inboxID),executionEnded:done.resolve})
  await live.prompt("one turn")
  assert.equal((await done.promise).outcome,scenario==="split" ? "succeeded" : "failed")
  assert.deepEqual(delivered,scenario==="split" ? [id] : [])
  if (scenario==="budget") {
    assert.equal(pages.length,32)
    assert.match(pages.at(-1),/cursor=page-31$/)
    return
  }
  assert.equal(pages.length,2)
  assert.equal(pages[0],"/api/session/ses_long/message?order=desc&limit=32")
  assert.equal(pages[1],"/api/session/ses_long/message?limit=32&cursor=a%2B%2F%3D%26b")
})

for (const scenario of ["waiting","delivered","unreadable","foreign","stale","uncertain","controller","late-ack","late-mismatch"]) {
  test(`End reconciles only the exact acknowledged Live ID: ${scenario}`, {timeout:5000}, async () => {
    const delayed = scenario.startsWith("late-")
    const release = Promise.withResolvers()
    const session = {id:"ses_one",location:{directory:"here"},model:{providerID:"local",id:"one"}}
    const deletes = [], sends = []
    const other = {type:"user",sessionID:session.id,id:"msg_unrelated"}
    let queue = [other]
    const bind = nativeLive(async (path,signal,body,method) => {
      signal.throwIfAborted()
      if (method === "DELETE") {
        deletes.push(path)
        queue = [other]
        return new Response(null,{status:204})
      }
      if (body) {
        sends.push(body.id)
        queue.push({...other,id:body.id,sessionID:scenario === "foreign" ? "ses_two" : session.id})
        if (delayed) {
          await release.promise
          signal.throwIfAborted()
        }
        return Response.json({data:{id:["uncertain","late-mismatch"].includes(scenario) ? other.id : body.id,sessionID:session.id}})
      }
      if (path.endsWith("/inbox")) return Response.json({data:scenario === "unreadable" ? null : queue})
      if (path.includes("/message/")) return scenario === "delivered" ?
        Response.json({data:{type:"user",id:sends[0]}}) :
        new Response(null,{status:scenario === "stale" ? 503 : 404})
      const data = path.endsWith("/active") ? {} : path.includes("/provider/") ?
        {id:"local",settings:{baseURL:"http://localhost:8080"}} :
        path.startsWith("/api/model?") ? [session.model] : session
      return Response.json({data})
    })
    const run = new AbortController()
    const live = await bind(session.id,"here",run.signal,session.model)
    if (scenario === "controller" || delayed) {
      const controller = new LiveConversationController(live)
      live.attach(controller)
      controller.capture({event:"speech_start",turn_id:1})
      controller.capture({event:"speech_end",turn_id:1})
      controller.capture({event:"turn",turn_id:1,text:"one spoken turn"})
      await new Promise(resolve => setImmediate(resolve))
      assert.equal(sends.length,1)
      run.abort()
      const stopping = controller.stop()
      if (delayed) {
        await new Promise(resolve=>setImmediate(resolve))
        assert.deepEqual(deletes,[])
        release.resolve()
      }
      await stopping
      assert.equal(sends.length,1)
      if (scenario==="late-mismatch") {
        assert.deepEqual(deletes,[])
        assert.equal(queue.length,2)
        return
      }
      assert.deepEqual(deletes,[`/api/session/ses_one/inbox/${sends[0]}`])
      assert.deepEqual(queue,[other])
      return
    }
    const id = live.newInboxID()
    const send = live.prompt("one spoken turn",{id})
    if (scenario === "uncertain") await assert.rejects(send)
    else await send
    run.abort()
    assert.equal(await live.cancelPending(other.id),"unknown")
    const expected = {waiting:"cancelled",delivered:"gone"}[scenario] ?? "unknown"
    assert.equal(await live.cancelPending(id),expected)
    assert.equal(await live.cancelPending(id),"unknown")
    assert.deepEqual(sends,[id])
    assert.deepEqual(deletes,["waiting","delivered","stale"].includes(scenario) ?
      [`/api/session/ses_one/inbox/${id}`] : [])
    assert.equal(queue[0],other)
  })
}

test("native steering rejects busy, unreadable, retargeted and cancelled turns before dispatch", async () => {
  const session = {id:"ses_one", location:{directory:"here"}, model:{providerID:"local", id:"one"}}
  let active = {ses_one:{type:"running"}}, dispatches = 0
  const bind = nativeLive(async (path, signal, body) => {
    if (body) { dispatches++; throw Error("unexpected send") }
    const data = path.endsWith("/active") ? active : path.includes("/provider/") ?
      {id:"local",settings:{baseURL:"http://localhost:8080"}} :
      path.startsWith("/api/model?") ? [session.model] : session
    return Response.json({data})
  })
  const run = new AbortController()
  const start = () => bind("ses_one","here",run.signal,{...session.model})
  await assert.rejects(start(), /idle/)
  active = null
  await assert.rejects(start(), /idle/)
  active = {}
  assert.equal(await bind("ses_one","here",run.signal,{providerID:"local",id:"other"}),undefined)
  await assert.rejects(bind("ses_other","here",run.signal), /destination/)
  const live = await start()
  session.model.id = "other"
  await assert.rejects(live.prompt("model changed"), /model/)
  session.model.id = "one"
  active = {ses_one:{type:"running"}}
  await assert.rejects(live.prompt("now busy"), /not confirmed idle/)
  active = {}
  run.abort()
  await assert.rejects(live.prompt("late words"))
  assert.equal(dispatches,0)
})

test("Live mute releases the worker, retains reply ownership and resumes with fresh monotonic turns",async t=>{
  const origin="https://fixture.invalid", runs=[], sent=[]
  let closed=0
  const drafts=nativeDraft(origin,(run,turn,emit)=>{
    runs.push({run,turn,emit})
    return {async cancel(){closed++},async write(){},async finish(){}}
  })
  const channel=desktopChannel(origin,drafts,undefined,()=>({
    async prompt(text){sent.push(text)},async speak(){},stopSpeech(){},
  }))
  t.after(async()=>{await channel.close();await drafts.dispose()})
  const call=(op,key)=>channel.handle([Buffer.from(JSON.stringify({op,key,session:"one",directory:"here",text:"Reply.",final:true}))])
  const {key,run}=await (await call("live")).json()
  assert.equal((await call("mute","wrong")).status,403)
  runs[0].emit({event:"speech_start",turn_id:1})
  runs[0].emit({event:"partial",turn_id:1,text:"unfinished words"})
  assert.equal((await call("mute",key)).status,200)
  assert.equal(closed,1)
  assert.equal((await call("frame",key)).status,409)
  assert.equal((await call("muted-ping",key)).status,200)
  assert.equal((await call("summary",key)).status,200)
  assert.equal((await call("start")).status,409)
  assert.deepEqual(await (await call("unmute",key)).json(),{run,turn:"2"})
  assert.equal(runs[1].turn,2n)
  runs[0].emit({event:"turn",turn_id:1,text:"old words"})
  runs[1].emit({event:"turn",turn_id:1,text:"new spoken request"})
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(sent,["new spoken request"])
  runs[1].emit({event:"speech_start",turn_id:2})
  runs[1].emit({event:"partial",turn_id:2,text:"last fragment"})
  assert.deepEqual(await (await call("cancel",key)).json(),{unsent:"unfinished words last fragment"})
  assert.equal((await call("cancel",key)).status,403)
  assert.deepEqual(sent,["new spoken request"])
  assert.equal(closed,2)
  assert.equal((await call("unmute",key)).status,403)
})

for (const result of ["cancelled","unknown","gone","uncertain","rejected","muted"]) {
  test(`Desktop End reconciles the earlier turn before held speech: ${result}`,async t=>{
    let emit
    const origin="https://fixture.invalid"
    const drafts=nativeDraft(origin,(_run,_turn,receive)=>{
      emit=receive
      return {async cancel(){},async write(){},async finish(){}}
    })
    const admission=Promise.withResolvers()
    const channel=desktopChannel(origin,drafts,undefined,()=>({
      newInboxID:()=>"msg_own",prompt:()=>admission.promise,stopSpeech(){},
      async cancelPending(){return result==="uncertain"?"unknown":result==="muted"?"cancelled":result},
    }))
    t.after(async()=>{await channel.close();await drafts.dispose()})
    const call=(op,key)=>channel.handle([Buffer.from(JSON.stringify({op,key,session:"one",directory:"here"}))])
    const {key}=await (await call("live")).json()
    function say(turn_id,text) {
      for(const event of ["speech_start","speech_end","turn"])emit({event,turn_id,text})
    }
    say(1,"first phrase")
    await new Promise(resolve=>setImmediate(resolve))
    const late=["uncertain","rejected"].includes(result)
    if(!late) admission.resolve({id:"msg_own"})
    await new Promise(resolve=>setImmediate(resolve))
    say(2,"second phrase")
    if(result==="muted") assert.equal((await call("mute",key)).status,200)
    const stopping=call("cancel",key)
    await new Promise(resolve=>setImmediate(resolve))
    if(late) admission.reject(Object.assign(Error("private detail"),{code:result==="uncertain"?"admission-uncertain":"refused"}))
    const response=await (await stopping).json()
    assert.deepEqual(response,{
      unsent:["cancelled","rejected","muted"].includes(result)?"first phrase second phrase":"second phrase",
      ...(["unknown","uncertain"].includes(result)?{checkChat:true,
        reason:"Live could not confirm that its waiting message was cancelled. It may still run; check the chat."}:{}),
    })
  })
}

test("only the muted owner can extend its 15-second deadline",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]})
  let closes=0
  const channel=desktopChannel("https://fixture.invalid",{connect:()=>({
    run:"1",turn:"1",async pause(){},keepPaused(){},async cancel(){closes++},
  })},undefined,()=>({}))
  t.after(()=>channel.close())
  const call=(op,key)=>channel.handle([Buffer.from(JSON.stringify({op,key,session:"one",directory:"here"}))])
  const {key}=await (await call("live")).json()
  assert.equal((await call("mute",key)).status,200)
  t.mock.timers.tick(14000)
  assert.equal((await call("muted-ping",key)).status,200)
  t.mock.timers.tick(14999)
  assert.equal((await call("muted-ping","foreign")).status,403)
  assert.equal(closes,0)
  t.mock.timers.tick(1)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(closes,1)
  assert.equal((await call("unmute",key)).status,403)
})

test("Live requires a host pin, never promotes drafts, and detaches on End", async () => {
  const origin = "https://fixture.invalid"
  const sends = [], modes = []
  let emit
  const drafts = nativeDraft(origin, (_, __, receive, fail, mode) => {
    modes.push(mode)
    emit = receive
    return { async cancel() {}, async finish() {}, async write() {} }
  })
  const channel = desktopChannel(origin, drafts, undefined, (session, directory) =>
    session === "one" && directory === "here" ? {
      async prompt(text) { sends.push([session,text]) }, async speak() {}, stopSpeech() {},
    } : undefined)
  const call = data => channel.handle([Buffer.from(JSON.stringify(data))])
  const target = {session:"one", directory:"here"}
  assert.equal((await call({...target, op:"live", session:"other"})).status,403)
  const draft = await (await call({...target, op:"start", live:true})).json()
  const summary={op:"summary",text:"Ready. Still writing",final:false}
  assert.equal((await call({...summary,key:draft.key})).status,403)
  emit({event:"turn",turn_id:1,text:"never send this"})
  await call({op:"cancel",key:draft.key})
  const {key} = await (await call({...target, op:"live"})).json()
  assert.equal((await call({...summary,key:draft.key})).status,403)
  assert.deepEqual(await (await call({...summary,key})).json(),{text:"Ready."})
  assert.deepEqual(await (await call({...summary,key,final:true})).json(),{text:"Ready. Still writing."})
  assert.equal((await call({...summary,key,final:"false"})).status,400)
  assert.deepEqual(modes,["draft","live"])
  assert.equal((await call({op:"finish",key})).status,400)
  emit({event:"speech_start",turn_id:1})
  emit({event:"partial",turn_id:1,text:"preview"})
  assert.deepEqual(sends,[])
  emit({event:"speech_end",turn_id:1})
  emit({event:"turn",turn_id:1,text:"please read the document"})
  await new Promise(resolve => setImmediate(resolve))
  await call({op:"cancel",key})
  assert.equal((await call({...summary,key})).status,403)
  emit({event:"turn",turn_id:2,text:"late words"})
  assert.deepEqual(sends,[["one","please read the document"]])
  await channel.close()
  await drafts.dispose()
})

test("Desktop phrase requests are bounded and late speech loses its owner on shutdown", async () => {
  const calls = []
  const speech = {
    sample(voice, peer, verified, text) {
      calls.push({ voice, peer, verified, text })
      return Response.json([])
    },
    async revoke() { calls.push("revoked") },
  }
  const channel = desktopChannel("https://fixture.invalid", {}, speech)
  const call = data => channel.handle([Buffer.from(JSON.stringify(data))])
  const claim = { op: "claim", message: "turn1" }
  const { key } = await (await call(claim)).json()
  assert.ok(key)
  assert.equal((await call({ op: "claim" })).status, 409)
  for (const op of ["renew", "release", "speak"])
    assert.equal((await call({ op, key: "other", text: "test", voice: "heart" })).status, 403)
  assert.equal((await call({ op: "renew", key })).status, 200)
  const send = text => call({ op: "speak", key, voice: "velvet", text })
  for (const bad of ["", " ", null, "a\0b", "x".repeat(121)]) assert.equal((await send(bad)).status, 400)
  assert.equal(calls.length, 0)
  assert.equal((await send("New reply")).status, 200)
  assert.equal(calls[0].voice, "velvet")
  assert.equal(calls[0].text, "New reply")
  assert.equal(calls[0].verified(), calls[0].peer)
  await call({ op: "release", key })
  assert.equal((await call(claim)).status, 409)
  assert.equal((await call({ op: "claim", message: "turn2" })).status, 200)
  await channel.close()
  assert.equal(calls[0].verified(), undefined)
  assert.equal(calls[1], "revoked")
  assert.equal((await send("late")).status, 400)
})

test("Desktop drafts isolate concurrent windows and suppress cancelled results", async () => {
  const pending = Promise.withResolvers()
  let cancelled = 0
  const frames = []
  const channel = desktopChannel("https://fixture.invalid", {
    connect: () => ({
      run: "7", turn: "1", cancel: async () => { cancelled++ },
      finish: () => pending.promise, push: async packet => frames.push(packet),
    }),
  })
  const send = value => channel.handle([Buffer.from(JSON.stringify(value))])
  const { key } = await (await send({ op: "start" })).json()
  assert.equal((await send({ op: "start" })).status, 409)
  assert.equal((await send({ op: "cancel", key: "other" })).status, 403)
  assert.equal((await send({ op: "frame", key, packet: [0] })).status, 400)
  const frame = packet => send({ op: "frame", key, packet })
  for (const bad of ["!".repeat(40), Buffer.alloc(28).toString("base64"), Buffer.alloc(3228).toString("base64")])
    assert.equal((await frame(bad)).status, 400)
  const full = Buffer.alloc(3227, 255)
  assert.equal((await frame(full.toString("base64"))).status, 200)
  assert.deepEqual(frames, [full])
  const paired = nextPacket => send({op:"frame",key,packet:full.toString("base64"),nextPacket})
  assert.equal((await paired("bad")).status, 400)
  assert.equal(frames.length, 1)
  const tail = Buffer.alloc(29, 5)
  assert.equal((await paired(tail.toString("base64"))).status, 200)
  assert.deepEqual(frames, [full,full,tail])
  assert.equal((await channel.handle([Buffer.alloc(16384), Buffer.alloc(1)])).status, 413)
  const finish = send({ op: "finish", key })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await send({ op: "cancel", key })).status, 200)
  pending.resolve("late")
  const result = await finish
  assert.equal(result.status, 409)
  assert.deepEqual(await result.json(), {})
  assert.equal(cancelled, 1)
  assert.equal((await send({ op: "start" })).status, 200)
  await channel.close()
  assert.equal(cancelled, 2)
})

test("Desktop idle and unload operations validate input and never unload active speech", async () => {
  const calls = []
  const workers = {
    async setIdle(minutes) {
      calls.push(["set-idle", minutes])
      return { ok: true, minutes, idleSeconds: minutes * 60, saved: true, applied: { asr: "updated", tts: "not running" } }
    },
    async unload() {
      calls.push(["unload"])
      return { ok: true, unloaded: ["asr", "tts"] }
    },
  }
  const drafts = {
    connect: () => ({
      run: "1", turn: "1", async cancel() {}, async finish() { return "" }, async push() {},
    }),
  }
  const speech = { sample: () => Response.json([]), async revoke() {} }
  const channel = desktopChannel("https://fixture.invalid", drafts, speech, undefined, undefined, workers)
  const call = data => channel.handle([Buffer.from(JSON.stringify(data))])
  try {
    for (const minutes of [5, 10, 15, 30, 60, 0]) {
      const response = await call({ op: "set-idle", minutes })
      assert.equal(response.status, 200)
      assert.deepEqual(await response.json(), {
        ok: true, minutes, idleSeconds: minutes * 60, saved: true,
        applied: { asr: "updated", tts: "not running" },
      })
    }
    for (const bad of [1, 2, 20, 45, 90, -5, 5.5, "5", null, undefined, true]) {
      const response = await call({ op: "set-idle", minutes: bad })
      assert.equal(response.status, 400, `accepted ${String(bad)}`)
    }
    assert.deepEqual(calls.filter(entry => entry[0] === "set-idle").map(entry => entry[1]),
      [5, 10, 15, 30, 60, 0])

    let response = await call({ op: "unload" })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: true, unloaded: ["asr", "tts"] })
    assert.equal(calls.filter(entry => entry[0] === "unload").length, 1)

    const { key } = await (await call({ op: "start" })).json()
    assert.ok(key)
    response = await call({ op: "unload" })
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { ok: false, error: "busy" })
    assert.equal(calls.filter(entry => entry[0] === "unload").length, 1)
    assert.equal((await call({ op: "cancel", key })).status, 200)

    const reader = (await (await call({ op: "claim" })).json()).key
    assert.ok(reader)
    response = await call({ op: "unload" })
    assert.deepEqual(await response.json(), { ok: false, error: "busy" })
    assert.equal(calls.filter(entry => entry[0] === "unload").length, 1)
    assert.equal((await call({ op: "release", key: reader })).status, 200)

    response = await call({ op: "unload" })
    assert.deepEqual(await response.json(), { ok: true, unloaded: ["asr", "tts"] })
    assert.equal(calls.filter(entry => entry[0] === "unload").length, 2)

    const bare = desktopChannel("https://fixture.invalid", {})
    assert.equal((await bare.handle([Buffer.from('{"op":"set-idle","minutes":5}')])).status, 503)
    assert.equal((await bare.handle([Buffer.from('{"op":"unload"}')])).status, 503)
    await bare.close()
  } finally {
    await channel.close()
  }
})
