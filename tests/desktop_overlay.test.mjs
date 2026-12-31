import test from "node:test"
import assert from "node:assert/strict"
import {copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs"
import {playbackBoundary} from "../src/playback_boundary.ts"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {setImmediate as tick} from "node:timers/promises"
import hostKit from "../test/psychoscript-host.cjs"
import {speechText} from "../live_controller.ts"
import {desktopChannel} from "../src/desktop_channel.ts"
import {nativeDraft} from "../src/native_draft.ts"
import {boxButton, boxLabel, pressBox} from "./message_box.mjs"

// Tests keep their compact legacy voice handlers; this adapter exercises the
// Desktop 2.6 RPC call shape and unwraps the server envelope.
function rpcAdapter(server) {
  if (!server || typeof server.RpcAsync === "function" || typeof server.RequestAsync !== "function") return server
  const legacy = server.RequestAsync.bind(server)
  return {
    ...server,
    async RpcAsync(id, method, input, options) {
      assert.equal(id, "tui-voice.desktop")
      assert.equal(method, "request")
      assert.equal(options?.server, "local")
      const body = JSON.parse(input.body)
      let result
      try { result = await legacy("POST", "/api/voice-desktop", body, options) }
      catch (error) { return { ok: false, status: 0, json: { message: String(error?.message || error) } } }
      const status = result && result.ok === false ? (result.status || 503) : 200
      return { ok: true, status: 200, json: { output: JSON.stringify({ status, body: result?.json ?? result }) } }
    },
  }
}

async function desktop(t, services={}, post=()=>{}, voices=[]) {
  const root = mkdtempSync(join(tmpdir(),"voice-overlay-"))
  t.after(() => rmSync(root,{recursive:true,force:true}))
  for (const name of ["init.js","plugin.toml","composer-controls.js", "voice-io.js"]) {
    copyFileSync(new URL("../gui/"+name,import.meta.url),join(root,name))
  }
  writeFileSync(join(root,"release.js"),'module.exports='+JSON.stringify({html:"synthetic",voices}))
  const {createHost,createSignal} = hostKit
  const Message = createSignal(), RoutedChanged = createSignal()
  let current = "original", ready = true
  const defaults = {
    Sessions:{RoutedChanged,Routed:()=>({id:current,serverId:"local",directory:"demo"})},
    Composer:{Active:()=>true,Directory:()=>"demo",Model:()=>({providerId:"local",modelId:"fixture"})},
    Server:{IsLocal:()=>true,IsLive:()=>true,CanWrite:()=>true,
      async RequestAsync(_,path,body) {
        return {ok:true,json:body.op==="live"?{key:"fixture",run:"1",turn:"1"}:{clones:[],live:true}}
      }},
    Timeline:{Changed:createSignal(),Turns:()=>[]},
    Embeds:{Available:()=>true,Message,Changed:createSignal(),CreateAsync:async()=>current,
      State:()=>({status:"ready",url:ready?"about:srcdoc":"about:blank"}),PostMessage:post,Close(){}},
  }
  const merged = {...defaults, ...services}
  merged.Server = rpcAdapter({...defaults.Server, ...(services.Server || {})})
  const host = createHost({root,library:"es2019",services:merged})
  t.after(()=>host.dispose())
  await host.startWindow()
  await tick()
  return {host,Message,route(id){current=id; RoutedChanged.Fire()},trust(value){ready=value}}
}

test("two Desktop windows share one capture reservation even during bind and mute", {timeout:6000}, async t=>{
  const origin="https://fixture.invalid", binding=Promise.withResolvers(), entered=Promise.withResolvers()
  const workers=[], requests=[], released={A:Promise.withResolvers(),B:Promise.withResolvers()}
  const closing=Promise.withResolvers()
  const drafts=nativeDraft(origin,()=>{
    const resumed=workers.length===1
    const worker={closed:false,async cancel(){if(resumed)await closing.promise;this.closed=true},async write(){},async finish(){}}
    workers.push(worker)
    return worker
  })
  const channel=desktopChannel(origin,drafts,undefined,async()=>{
    entered.resolve()
    await binding.promise
    return {async prompt(){assert.fail("no speech")},async speak(){},stopSpeech(){}}
  })
  t.after(async()=>{binding.resolve();closing.resolve();await channel.close();await drafts.dispose()})
  async function open(name){
    const responses=new Map()
    const {Message}=await desktop(t,{
      Server:{IsLocal:()=>true,IsLive:()=>true,CanWrite:()=>true,async RequestAsync(_,path,body){
        assert.equal(path,"/api/voice-desktop")
        const response=await channel.handle([Buffer.from(JSON.stringify(body))])
        requests.push([name,body.op,response.status])
        if(body.op==="cancel") released[name].resolve()
        return {ok:response.ok,json:await response.json()}
      }},
    },(_,reply)=>responses.get(reply.id)?.resolve(reply))
    let id=0
    return op=>{
      const result=Promise.withResolvers()
      responses.set(++id,result)
      Message.Fire("original",{v:1,id,op})
      return result.promise
    }
  }
  const a=await open("A"), b=await open("B")
  const opening=a("live")
  await entered.promise
  assert.equal((await b("live")).ok,false)
  binding.resolve()
  const first=await opening
  assert.equal(first.ok,true)
  assert.equal("key" in first,false)
  assert.equal((await b("start")).ok,false)
  assert.equal((await a("mute")).ok,true)
  assert.equal(workers[0].closed,true)
  assert.equal((await b("live")).ok,false)
  assert.equal((await b("cancel")).ok,true)
  assert.equal((await a("unmute")).turn,"2")
  assert.equal((await a("cancel")).ok,true)
  // The document acknowledges End before native withdrawal finishes.
  // Admission must stay closed until the previous worker releases.
  assert.equal((await b("start")).ok,false)
  closing.resolve()
  await released.A.promise
  assert.equal((await b("start")).ok,true)
  assert.equal((await b("cancel")).ok,true)
  await released.B.promise
  assert.deepEqual(workers.map(w=>w.closed),[true,true,true])
  assert.deepEqual(requests.filter(r=>r[2]===409),[["B","live",409],["B","start",409],["B","live",409],["B","start",409]])
  assert.deepEqual(requests.filter(r=>r[1]==="cancel"),[["A","cancel",200],["B","cancel",200]])
})

test("unavailable history at startup and during navigation recovers without trusting stale menu text",async t=>{
  const Changed=hostKit.createSignal()
  let history
  const turn={role:"assistant",messageId:"reply",text:"Settled reply",completed:true}
  const {host,route}=await desktop(t,{Timeline:{Changed,Turns:()=>{
    if(history instanceof Error) throw history
    return history
  }}})
  const menu=host.find("AddMenuItem","copy-reply").spec
  const allowed=()=>menu.when("reply",{...turn,sessionId:"original"})
  assert.equal(allowed(),false)
  history=new Error("temporary timeline failure")
  Changed.Fire()
  assert.equal(allowed(),false)
  route("other")
  history=[]
  route("original")
  assert.equal(allowed(),false)
  history=[turn]
  Changed.Fire()
  assert.equal(allowed(),true)
})

test("Desktop Settings keeps catalog IDs across windows and requires confirmation before clone removal",async t=>{
  const voices=JSON.parse(readFileSync(new URL("../stack/voice-catalog.json",import.meta.url),"utf8"))
    .map(({id,name,lang})=>({value:id,label:name,lang}))
  const clone={value:"clone:demo-123abc",label:"Demo"}
  let clones=[clone]
  const removes=[]
  async function open(Store) {
    const {host}=await desktop(t,{Store,Server:{
      IsLocal:()=>true,IsLive:()=>true,CanWrite:()=>true,
      async RequestAsync(_,path,body) {
        if(body.op==="remove-clone") {
          removes.push(body)
          clones=[]
          return {ok:true,json:{removed:body.id}}
        }
        return {ok:true,json:{clones}}
      },
    }},()=>{},voices)
    return key=>{
      const page=host.find("AddSettingsPage","voice").spec.render()
      function find(node) {
        if(node?.key===key) return node.props
        for(const child of node?.children??[]) {
          const match=find(child)
          if(match) return match
        }
      }
      return find(page)
    }
  }
  const store=hostKit.createStoreService()
  const first=await open(store)
  assert.equal(first("continue").text,"Continue")
  first("continue").onPress()
  assert.equal(first("continue"),undefined)
  first("browse").onPress()
  assert.equal(first("voice").value,"heart")
  first("next").onPress()
  assert.equal(first("voice").value,voices[1].value)
  first("previous").onPress()
  assert.equal(first("voice").value,"heart")
  assert.deepEqual(Array.from(first("voice").options,v=>v.value),[clone.value,...voices.map(v=>v.value)])
  for(const {value} of voices) {
    first("voice").onChange({value})
    assert.equal(first("voice").value,value)
  }
  first("read").onChange({checked:true})
  assert.equal(first("next").disabled,true)
  first("done").onPress()
  assert.equal(first("browse").text,voices.at(-1).label)
  const restored=hostKit.createStoreService(store.__saved())
  const second=await open(restored)
  assert.equal(second("continue"),undefined)
  second("help").onPress()
  assert.equal(second("continue").text,"Continue")
  second("continue").onPress()
  second("browse").onPress()
  assert.equal(second("read").checked,true)
  assert.equal(second("voice").value,voices.at(-1).value)
  second("voice").onChange({value:clone.value})
  second("remove").onPress()
  assert.equal(second("remove").text,"Delete clone")
  second("refresh").onPress()
  assert.equal(removes.length,0)
  second("remove").onPress()
  second("remove").onPress()
  await tick()
  assert.equal(removes.length,1)
  assert.equal(removes[0].id,"demo-123abc")
  assert.equal(removes[0].confirm,true)
  assert.equal(restored.__saved().voice,"heart")
  assert.equal(second("remove"),undefined)
})

for(const close of ["Done","leave page"]) test(`the guide never captures, and ${close} stops the selected local preview and releases its reader`,async t=>{
  t.mock.timers.enable({apis:["setTimeout"]})
  const clip=Promise.withResolvers(), events=[]
  const {host}=await desktop(t,{
    Audio:{PlayBytesAsync(){events.push("playing");return clip.promise},Stop(){events.push("stop");clip.resolve(false)}},
    Server:{IsLocal:()=>true,IsLive:()=>true,CanWrite:()=>true,async RequestAsync(_,path,body){
      events.push(body.op)
      if(body.op==="speak"){
        assert.equal(body.voice,"velvet")
        return {ok:true,json:[{offset:0,last:true,wav:"UklGRg=="}]}
      }
      return {ok:true,json:{key:"reader",length:body.text?.length,clones:[]}}
    }},
  },()=>events.push("embed"),[{value:"heart",label:"Heart",lang:"en-us"},{value:"velvet",label:"Velvet",lang:"en-us"}])
  const render=()=>host.find("AddSettingsPage","voice").spec.render()
  function press(key) {
    const nodes=[render()]
    while(nodes.length) {
      const node=nodes.pop()
      if(node.key===key)return node.props.onPress()
      nodes.push(...(node.children||[]))
    }
    assert.fail("Missing control: "+key)
  }
  const intro=JSON.stringify(render())
  for(const title of ["Interrupt a reply","Choose a voice","Stay in this chat","Keep audio on this PC","may be remote"])
    assert.ok(intro.includes(title))
  events.length=0
  press("continue")
  press("browse")
  press("next")
  assert.match(JSON.stringify(render()),/US English · 2 of 2/)
  assert.deepEqual(events,[])
  press("preview")
  await tick()
  if(close==="Done")press("done")
  else {
    // Visible Settings responds to a refresh; Back/close stops rendering.
    render()
    t.mock.timers.tick(400)
    await tick()
    assert.equal(events.at(-1),"playing")
    t.mock.timers.tick(400)
  }
  await tick()
  assert.deepEqual(events,["claim","chunk","speak","playing","stop","release"])
  assert.doesNotMatch(JSON.stringify(render()),/Browse voices|Speech unavailable/)
})

test("reply menu rechecks public text, scopes private ratings and copies only on request",async t=>{
  const copied=[], notices=[], calls=[]
  let deny=false, local=true, playing, stops=0
  const turn={role:"assistant",messageId:"reply",text:"  Public\nreply.  ",completed:true}
  const context={...turn,sessionId:"original"}
  async function open(Store,scope={}) {
    const {host,route}=await desktop(t,{Store,...scope,
      Timeline:{Changed:hostKit.createSignal(),Turns:()=>[turn]},
      Toast:{Success:text=>notices.push(text),Error:text=>notices.push(text),Info:text=>notices.push(text)},
      System:{CopyText(text){if(deny)throw Error("denied");copied.push(text)}},
      Server:{IsLocal:()=>local,IsLive:()=>true,CanWrite:()=>true,async RequestAsync(_,path,body){
        calls.push(body)
        if(body.op==="speak")return {ok:true,json:[{offset:0,last:true,wav:"UklGRg=="}]}
        return {ok:true,json:{clones:[],key:"reader",length:body.text?.length}}
      }},
      Audio:{async PlayBytesAsync(){return playing?.promise ?? true},Stop(){stops++;playing.resolve(false)}},
    })
    const menu=id=>host.find("AddMenuItem",id).spec
    return {route,visible:(id,c=context)=>menu(id).when("reply",c),run:(id,c=context)=>menu(id).run("reply",c)}
  }
  const store=hostKit.createStoreService()
  const first=await open(store)
  assert.equal(first.visible("copy-reply"),true)
  assert.equal(first.visible("copy-reply",{...context,replyState:"unavailable"}),false)
  const selected={...context,replyState:"settled"}
  local=false
  for(const id of ["copy-reply","read-reply","rate-up","rate-down"]) {
    assert.equal(first.visible(id,selected),false)
    first.run(id,selected)
  }
  assert.deepEqual(copied,[])
  assert.equal(calls.some(c=>c.op==="speak"),false)
  assert.equal(store.__saved().localReplyRatings?.length||0,0)
  local=true
  turn.text="Prior step\n\n"+context.text
  assert.equal(first.visible("copy-reply"),false)
  assert.equal(first.visible("copy-reply",selected),true)
  first.run("copy-reply",selected)
  assert.deepEqual(copied,[context.text])
  copied.length=0
  turn.text=context.text
  for(const change of [{role:"user"},{text:"hidden reasoning"},{messageId:"other"},{sessionId:"other"}])
    assert.equal(first.visible("copy-reply",{...context,...change}),false)
  turn.completed=false
  first.run("copy-reply")
  turn.completed=true
  assert.deepEqual(copied,[])
  first.run("copy-reply")
  assert.match(notices.at(-1),/copied/)
  deny=true
  first.run("copy-reply")
  assert.match(notices.at(-1),/Could not copy/)
  first.run("rate-up")
  assert.equal(first.visible("rate-up"),false)
  assert.doesNotMatch(JSON.stringify(store.__saved()),/Public/)
  for(const [serverId,directory] of [["local","other"],["remote","demo"]]){
    const scoped=await open(hostKit.createStoreService(store.__saved()),{
      Sessions:{RoutedChanged:hostKit.createSignal(),Routed:()=>({id:"original",serverId,directory})},
    })
    assert.equal(scoped.visible("rate-clear"),false)
    assert.equal(scoped.visible("rate-up"),serverId==="local")
  }
  const second=await open(hostKit.createStoreService(store.__saved()))
  assert.equal(second.visible("rate-clear"),true)
  second.run("rate-down")
  assert.equal(second.visible("rate-down"),false)
  second.route("other")
  assert.equal(second.visible("rate-clear",{...context,sessionId:"other"}),false)
  second.run("read-reply")
  assert.equal(calls.some(c=>c.op==="speak"),false)
  second.route("original")
  second.run("rate-clear")
  assert.equal(second.visible("rate-clear"),false)
  second.run("read-reply")
  assert.equal(second.visible("stop-reply"),true)
  assert.equal(second.visible("read-reply"),false)
  second.run("read-reply")
  await tick()
  assert.equal(second.visible("stop-reply"),false)
  assert.deepEqual(calls.filter(c=>c.op==="speak").map(c=>c.text),["Public reply."])
  playing=Promise.withResolvers()
  second.run("read-reply")
  await tick()
  assert.equal(second.visible("stop-reply"),true)
  second.run("stop-reply")
  await tick()
  assert.equal(stops,1)
  assert.equal(second.visible("read-reply"),true)
  assert.equal(calls.filter(c=>c.op==="release").length,2)
  playing=undefined
  second.run("read-reply")
  await tick()
  assert.equal(calls.filter(c=>c.op==="release").length,3)
  assert.deepEqual(calls.filter(c=>c.op==="speak").map(c=>c.text),Array(3).fill("Public reply."))
  assert.deepEqual(copied,[turn.text])
})

test("Voice Settings reports only acknowledged local mic time and clears it on End",async t=>{
  const {host,Message,trust}=await desktop(t)
  const settings=()=>JSON.stringify(host.find("AddSettingsPage","voice").spec.render())
  const phase=muted=>Message.Fire("original",{v:1,op:"phase",phase:"live",muted})
  assert.doesNotMatch(settings(),/Mic time|Mic paused/)
  Message.Fire("original",{v:1,id:1,op:"live"})
  await tick()
  assert.match(settings(),/Connecting to the microphone/)
  phase(false)
  assert.match(settings(),/Local speech · Mic time 0:00. Model usage unavailable/)
  phase(true)
  assert.match(settings(),/Mic paused at 0:00/)
  trust(false)
  assert.match(settings(),/Voice disconnected/)
  trust(true)
  host.find("AddCommand","live").spec.run()
  assert.doesNotMatch(settings(),/Mic time|Mic paused|Model usage unavailable/)
})

// Card 12.5: End Live is drawn on the Settings page only while Live is on, and pressing it ends Live.
test("Voice Settings draws End Live only while Live is on, and pressing it ends Live",async t=>{
  const {host,Message}=await desktop(t)
  const tree=()=>host.find("AddSettingsPage","voice").spec.render()
  const endButton=()=>{let found
    const walk=n=>{if(!n||typeof n!=="object")return;if(Array.isArray(n))return n.forEach(walk)
      if(n.type==="button"&&n.props?.key==="end-live")found=n;(n.children||[]).forEach(walk)}
    walk(tree());return found}
  assert.equal(endButton(),undefined,"no End Live while Live is off")
  Message.Fire("original",{v:1,id:1,op:"live"})
  await tick()
  Message.Fire("original",{v:1,op:"phase",phase:"live",muted:false})
  const button=endButton()
  assert.ok(button,"End Live is drawn while Live is on")
  assert.equal(button.props.text,"End Live")
  assert.equal(button.props.variant,"neutral")
  assert.notEqual(button.props.disabled,true)
  button.props.onPress()
  await tick()
  assert.equal(endButton(),undefined,"pressing End Live ends Live")
  assert.doesNotMatch(JSON.stringify(tree()),/Mic time|Mic paused/)
})

test("sound toggle reaches the original audio document during the opening cue", async t=>{
  const sent=[]
  const {host,Message}=await desktop(t,{
    Composer:{Active:()=>true,Directory:()=>"demo",Delivery:()=>"send",
      Model:()=>({providerId:"local",modelId:"fixture"})},
  },(id,body)=>{if(typeof body.sounds==="boolean") sent.push([id,body.control,body.sounds])})
  Message.Fire("original",{v:1,op:"phase",phase:"idle"})
  Message.Fire("original",{v:1,id:1,op:"capabilities"})
  await tick()
  const run=id=>host.find("AddCommand",id).spec.run()
  run("sound")
  run("live")
  assert.deepEqual(sent.at(-1),["original","live",true])
  run("sound")
  assert.deepEqual(sent.at(-1),["original",undefined,false])
  assert.equal(sent.filter(([,control])=>control==="live").length,1)
})

test("read-aloud stays silent Off and speaks completed replies in the chosen voice", async t=>{
  const voices=[{value:"heart",label:"Heart",lang:"en-us"},{value:"velvet",label:"Velvet",lang:"en-us"},{value:"dora",label:"Dora",lang:"pt-br"}]
  const requests=[], playback=[], Changed=hostKit.createSignal(), turns=[]
  const store=hostKit.createStoreService()
  const {host}=await desktop(t,{
    Store:store,
    Timeline:{Changed,Turns:()=>turns},
    Audio:{PlayBytesAsync:async bytes=>{playback.push(Buffer.from(bytes).toString());return true},Stop(){},Pause(){},Resume(){}},
    Server:{IsLocal:()=>true,IsLive:()=>true,CanWrite:()=>true,async RequestAsync(_,path,body){
      requests.push(body)
      if(body.op==="speak")return {ok:true,json:[{offset:0,last:true,wav:"UklGRg=="}]}
      if(body.op==="chunk")return {ok:true,json:{length:body.text.length}}
      if(body.op==="claim")return {ok:true,json:{key:"reader"}}
      return {ok:true,json:{clones:[]}}
    }},
  },()=>{},voices)
  const settle=async()=>{for(let i=0;i<10;i++)await tick()}
  const page=()=>host.find("AddSettingsPage","voice").spec.render()
  const find=(key,type)=>{
    let found
    const visit=node=>{
      if(!node||typeof node!=="object"||found)return
      if(Array.isArray(node)){node.forEach(visit);return}
      if(node.key===key&&(!type||node.type===type)){found=node;return}
      ;(node.children??[]).forEach(visit)
    }
    visit(page())
    return found
  }
  const reply=async(messageId,text)=>{
    turns.push({role:"assistant",messageId,text,completed:false})
    Changed.Fire()
    turns.at(-1).completed=true
    Changed.Fire()
    await settle()
  }
  assert.equal(find("read","switch").props.checked,false,"read-aloud starts Off")
  await reply("off-reply","Off reply.")
  assert.equal(requests.some(r=>r.op==="speak"),false)
  assert.deepEqual(playback,[])
  find("read","switch").props.onChange({checked:true})
  assert.equal(store.__saved().readAloud,true)
  find("browse","button").props.onPress()
  find("next","button").props.onPress()
  assert.equal(store.__saved().voice,"velvet")
  assert.equal(find("voice","select").props.value,"velvet")
  await reply("on-reply","On reply.")
  const speak=requests.filter(r=>r.op==="speak")
  assert.equal(speak.length,1)
  assert.equal(speak[0].voice,"velvet")
  assert.equal(speak[0].text,"On reply.")
  assert.deepEqual(playback,["RIFF"])
  host.find("AddCommand","sound").spec.run()
  assert.equal(store.__saved().readAloud,false)
  requests.length=0
  await reply("off-again","Silent again.")
  assert.equal(requests.some(r=>r.op==="speak"),false)
})

// rules.md: "Muting Live must not write the read-aloud preference, and Live must not start muted because read-aloud is Off."
for (const readAloud of [false, true]) test(`Live speaks its replies with read-aloud ${readAloud ? "On" : "Off"}, and muting a call changes only that call`, async t=>{
  const Changed=hostKit.createSignal(), turns=[], spoken=[], store=hostKit.createStoreService()
  const {host,Message}=await desktop(t,{
    Store:store, Timeline:{Changed,Turns:()=>turns},
    Composer:{Active:()=>true,Directory:()=>"demo",Delivery:()=>"send",Text:()=>"",Composing:()=>false,
      Model:()=>({providerId:"local",modelId:"fixture"})},
    Audio:{PlayBytesAsync:async()=>true,Stop(){},Pause(){},Resume(){}},
    Server:{IsLocal:()=>true,IsLive:()=>true,CanWrite:()=>true,async RequestAsync(_,path,body){
      if(body.op==="summary")return {ok:true,json:{text:speechText(body.text,body.final)}}
      if(body.op==="speak"){spoken.push(body.text);return {ok:true,json:[{offset:0,last:true,wav:"UklGRg=="}]}}
      if(body.op==="chunk")return {ok:true,json:{length:body.text.length}}
      if(body.op==="claim")return {ok:true,json:{key:"reader"}}
      return {ok:true,json:body.op==="live"?{key:"owner",run:"1",turn:"1"}:{clones:[],live:true}}
    }},
  })
  const run=id=>host.find("AddCommand",id).spec.run()
  let id=0
  const send=data=>Message.Fire("original",{v:1,...data})
  const settle=async()=>{for(let i=0;i<12;i++)await tick()}
  const reply=async text=>{
    turns.push({role:"assistant",messageId:"m"+turns.length,text,completed:false}); Changed.Fire()
    turns.at(-1).completed=true; Changed.Fire(); await settle()
  }
  const start=async()=>{
    send({op:"phase",phase:"idle"}); send({id:++id,op:"capabilities"}); await settle()
    run("live"); send({id:++id,op:"live"}); await settle(); send({op:"phase",phase:"live"}); await settle()
  }
  if(readAloud)run("sound")
  await start()
  await reply("First answer.")
  assert.deepEqual(spoken,["First answer."])
  run("sound")
  await reply("Muted answer.")
  assert.deepEqual(spoken,["First answer."],"a muted call stays silent")
  assert.equal(!!store.__saved().readAloud,readAloud,"muting a call must not touch the saved read-aloud choice")
  run("live"); await settle()
  await start()
  await reply("Second call.")
  assert.deepEqual(spoken,["First answer.","Second call."],"the next call starts with its voice on")
  run("live"); await settle()
  await reply("After the call.")
  assert.equal(spoken.includes("After the call."),readAloud,"after the call read-aloud decides again")
})

test("End returns unsent words once to the original draft even after a chat switch", async t=>{
  const response=Promise.withResolvers(), edits=[], posts=[], warnings=[]
  let cancels=0
  const {host,Message,route}=await desktop(t,{
    Toast:{Error:(...args)=>warnings.push(args)},
    Composer:{Active:()=>true,Directory:()=>"demo",Text:()=>"Keep this",Composing:()=>false,
      Delivery:()=>"send",SetText:text=>edits.push(text),Model:()=>({providerId:"local",modelId:"fixture"})},
    Server:{IsLocal:()=>true,IsLive:()=>true,CanWrite:()=>true,async RequestAsync(_,path,body){
      if(body.op==="cancel"){cancels++;return response.promise}
      return {ok:true,json:body.op==="live"?{key:"private",run:"1",turn:"1"}:{clones:[]}}
    }},
  },(_,body)=>posts.push(body))
  Message.Fire("original",{v:1,id:1,op:"live"})
  await tick()
  Message.Fire("original",{v:1,op:"phase",phase:"live"})
  host.find("AddCommand","live").spec.run()
  Message.Fire("original",{v:1,id:2,op:"cancel"})
  route("other")
  response.resolve({ok:true,json:{unsent:"unfinished thought",checkChat:true}})
  await tick()
  assert.deepEqual(edits,[])
  route("original")
  await tick()
  await tick()
  assert.equal(cancels,1)
  assert.equal(warnings.length,1)
  assert.match(warnings[0][1],/may still run/)
  assert.deepEqual(edits,["Keep this unfinished thought"])
  assert.doesNotMatch(JSON.stringify(posts),/unfinished thought/)
})

for(const range of [[3,3],[3,8],[11,11]]) test(`manual finish preserves editing position ${range}`,async t=>{
  let draft="before", selection=[0,0]
  const finish=Promise.withResolvers(), ops=[]
  const {Message}=await desktop(t,{
    Composer:{Active:()=>true,Directory:()=>"demo",Delivery:()=>"send",Composing:()=>false,
      Text:()=>draft,Selection:()=>({start:selection[0],stop:selection[1]}),
      SetText(value){draft=value;selection=[value.length,value.length]},
      SetSelection(start,stop){selection=[start,stop];return true}},
    Server:{IsLocal:()=>true,IsLive:()=>true,CanWrite:()=>true,async RequestAsync(_,path,body){
      ops.push(body.op)
      if(body.op==="finish")return finish.promise
      return {ok:true,json:body.op==="start"?{key:"private",run:"1",turn:"1"}:{clones:[]}}
    }},
  })
  Message.Fire("original",{v:1,id:1,op:"start"})
  await tick()
  Message.Fire("original",{v:1,id:2,op:"finish"})
  await tick()
  draft="🎤 My edits"
  selection=range.slice()
  finish.resolve({ok:true,json:{text:"my words"}})
  await tick()
  assert.equal(draft,"🎤 My edits my words")
  assert.deepEqual(selection,range[0]===11?[draft.length,draft.length]:range)
  assert.equal(ops.includes("live"),false)
})

test("unsent words wait through several composer retries without disturbing input",async t=>{
  t.mock.timers.enable({apis:["setTimeout"]})
  let composing=true, draft="typing", writes=0
  const {host,Message}=await desktop(t,{
    Composer:{Active:()=>true,Directory:()=>"demo",Text:()=>draft,Composing:()=>composing,
      Delivery:()=>"send",SetText:text=>{draft=text;writes++},Model:()=>({providerId:"local",modelId:"fixture"})},
    Server:{IsLocal:()=>true,IsLive:()=>true,CanWrite:()=>true,async RequestAsync(_,path,body){
      if(body.op==="cancel")return {ok:true,json:{unsent:"spoken ending"}}
      return {ok:true,json:body.op==="live"?{key:"private",run:"1",turn:"1"}:{clones:[]}}
    }},
  })
  Message.Fire("original",{v:1,id:1,op:"live"})
  await tick()
  Message.Fire("original",{v:1,op:"phase",phase:"live"})
  host.find("AddCommand","live").spec.run()
  await tick()
  for(let i=0;i<4;i++){t.mock.timers.tick(300);await tick()}
  assert.equal(writes,0)
  draft="finished typing"
  composing=false
  t.mock.timers.tick(300)
  await tick()
  assert.equal(draft,"finished typing spoken ending")
  t.mock.timers.tick(600)
  assert.equal(writes,1)
})

test("recovery only renders allowlisted guidance and never restarts capture",async t=>{
  const controls=[]
  const {host,Message}=await desktop(t,{},(_,body)=>{if(body.control)controls.push(body.control)})
  const phase=(phase,issue)=>Message.Fire("original",{v:1,op:"phase",phase,issue})
  for(const [issue,expected] of [["permission","Allow microphone access"],["device","Reconnect your microphone"],
    ["offline","Reconnect to the local server"],["service","Check local speech"],["private detail","Check your mic and model"]]){
    phase("idle")
    phase("live-stopped",issue)
    const view=JSON.stringify(host.find("AddSlot","live-orb").spec.render())
    assert.ok(view.includes(expected))
    assert.doesNotMatch(view,/private detail|Listening/)
  }
  assert.deepEqual(controls.filter(c=>c==="start"||c==="live"),[])
})

test("the message box offers Live only while it is empty and the agent rests", async t=>{
  const {createSignal}=hostKit
  const TextChanged=createSignal(), Changed=createSignal(), RoutedChanged=createSignal()
  let text="", busy=false, refreshed=0
  const {host}=await desktop(t,{
    Sessions:{RoutedChanged,Changed,Routed:()=>({id:"original",serverId:"local",directory:"demo",busy})},
    Composer:{Active:()=>true,Directory:()=>"demo",Text:()=>text,TextChanged,Composing:()=>false,Delivery:()=>"send",
      Model:()=>({providerId:"local",modelId:"fixture"})},
  })
  const slot=host.find("AddSlot","message-box"), refresh=slot.Refresh
  slot.Refresh=(...a)=>{refreshed++;return refresh?.apply(slot,a)}
  assert.equal(boxLabel(host,"mic"),"Start dictation")
  assert.equal(boxLabel(host,"live"),"Start Live")
  text="Typed"
  TextChanged.Fire(text)
  assert.equal(boxButton(host,"live"),undefined)
  assert.equal(boxLabel(host,"mic"),"Start dictation","the microphone stays")
  text="  "
  assert.equal(boxLabel(host,"live"),"Start Live")
  busy=true
  Changed.Fire({id:"original"})
  assert.equal(boxButton(host,"live"),undefined,"hidden while the agent works")
  assert.deepEqual(host.contributionsOf("AddCommand").filter(c=>c.spec.id.startsWith("toolbar-")),[],
    "an older patched Desktop finds nothing to draw a second pair from")
})

test("composer rejects stale Live clicks and the shortcut ends Live while typing", async t=>{
  let text = "", composing = false
  const controls = []
  const {host,Message} = await desktop(t,{
    Composer:{Active:()=>true,Directory:()=>"demo",Text:()=>text,Composing:()=>composing,
      Delivery:()=>"send",Model:()=>({providerId:"local",modelId:"fixture"})},
  },(_,body)=>{if(body.control) controls.push(body.control)})
  const phase = (phase,muted=false)=>Message.Fire("original",{v:1,op:"phase",phase,muted})
  const command = name=>pressBox(host,name)
  const staleLive = boxButton(host,"live").props.onPress
  phase("idle")
  Message.Fire("original",{v:1,id:1,op:"capabilities"})
  await tick()
  text = "Do not send"
  assert.equal(boxButton(host,"live"),undefined,"typed text hides the Live button")
  staleLive()
  composing = true
  command("mic")
  assert.deepEqual(controls,[])
  composing = false
  command("mic")
  phase("recording")
  const finish = boxButton(host,"mic").props.onPress
  finish()
  phase("idle")
  finish()
  assert.deepEqual(controls,["start","finish"])
  text = ""
  command("live")
  Message.Fire("original",{v:1,id:2,op:"live"})
  await tick()
  phase("live")
  text = "Private draft"
  command("mic")
  phase("live",true)
  command("mic")
  host.find("AddCommand","live").spec.run()
  assert.deepEqual(controls,["start","finish","live","mute","unmute","end-live"])
  assert.equal(text,"Private draft")
})

for (const action of ["dictate","message-box microphone"]) test(`home ${action} creates only a local session and waits for its ready composer`, async t=>{
  const {createSignal}=hostKit
  const RoutedChanged=createSignal(), messages=[], requests=[]
  let chat, text="New draft.", active="draft"
  const {host,Message}=await desktop(t,{
    Sessions:{RoutedChanged,Routed:()=>chat},
    Composer:{Active:()=>true,Delivery:()=>"send",Composing:()=>false,Directory:()=>"demo",
      Model:()=>({providerId:"local",modelId:"fixture"}),Text:()=>text,SetText:value=>{text=value}},
    Tabs:{List:()=>[{active:true,id:active,sessionId:chat?.id,server:"local",directory:"demo"}],
      Open:({sessionId})=>{
        active="new"
        text=""
        chat={id:sessionId,directory:"demo",serverId:"local"}
        RoutedChanged.Fire()
        return active
      }},
    Server:{IsLocal:()=>true,IsLive:()=>true,CanWrite:()=>true,async RequestAsync(method,path,body){
      requests.push([method,path,body])
      return {ok:true,json:{data:{id:"ses_new"},clones:[]}}
    }},
  },(_,body)=>messages.push(body))
  assert.equal(boxButton(host,"live"),undefined)
  await tick()
  assert.equal(requests.filter(r=>r[1]==="/api/session").length,0)
  if(action==="dictate") host.find("AddCommand",action).spec.run()
  else pressBox(host,"mic")
  await tick()
  assert.equal(chat.id,"ses_new")
  assert.deepEqual(messages,[])
  Message.Fire("original",{v:1,op:"phase",phase:"idle"})
  await new Promise(resolve=>setTimeout(resolve,350))
  assert.equal(text,"New draft.")
  assert.deepEqual(messages.map(m=>m.control),["start"])
  assert.equal(requests.filter(r=>r[1]==="/api/session").length,1)
  assert.ok(!JSON.stringify(requests).includes("New draft."))
})

for (const change of [false,true]) test(`new-draft Live pins the selected variant, model changed: ${change}`,async t=>{
  const RoutedChanged=hostKit.createSignal(), messages=[], creates=[]
  let chat, text="Keep this.", modelId="chosen"
  const {host,Message}=await desktop(t,{
    Sessions:{RoutedChanged,Routed:()=>chat},
    Composer:{Active:()=>true,Delivery:()=>"send",Composing:()=>false,Directory:()=>"demo",
      Model:()=>({providerId:"local",modelId,variant:"fast"}),Text:()=>text,SetText:v=>{text=v}},
    Tabs:{List:()=>[{active:true,id:chat?"target":"draft",sessionId:chat?.id,server:"local"}],
      Open:({sessionId})=>{
        chat={id:sessionId,directory:"demo",serverId:"local"}
        if(change) modelId="different"
        text=""
        RoutedChanged.Fire()
        return "target"
      }},
    Server:{IsLocal:()=>true,IsLive:()=>true,CanWrite:()=>true,async RequestAsync(method,path,body){
      if(path==="/api/session") creates.push(JSON.parse(JSON.stringify(body)))
      return {ok:true,json:{data:{id:"ses_new"},clones:[],live:true}}
    }},
  },(_,body)=>messages.push(body))
  host.find("AddCommand","live").spec.run()
  await tick()
  assert.deepEqual(creates,[{location:{directory:"demo"},model:{providerID:"local",id:"chosen",variant:"fast"}}])
  Message.Fire("original",{v:1,op:"phase",phase:"idle"})
  Message.Fire("original",{v:1,id:1,op:"capabilities"})
  await new Promise(resolve=>setTimeout(resolve,350))
  assert.equal(messages.filter(m=>m.control==="live").length,change?0:1)
  assert.equal(text,change?"":"Keep this.")
})

for (const scenario of ["ready","cancel","switch","model","capabilities"]) test(`early shortcut: ${scenario}`,async t=>{
  const sent=[]
  let modelId="first"
  const {host,Message,route}=await desktop(t,{
    Tabs:{List:()=>[{active:true,id:"tab",server:"local",sessionId:"original",directory:"demo"}]},
    Composer:{Active:()=>true,Delivery:()=>"send",Composing:()=>false,Directory:()=>"demo",
      Model:()=>({providerId:"local",modelId})},
  },(_,body)=>{if(body.control && body.control!=="ready") sent.push(body.control)})
  const live=["model","capabilities"].includes(scenario)
  const press=()=>host.find("AddCommand",live?"live":"dictate").spec.run()
  const idle=()=>Message.Fire("original",{v:1,op:"phase",phase:"idle"})
  if(live) idle()
  press()
  assert.deepEqual(sent,[])
  if(scenario==="cancel") press()
  if(scenario==="switch"){route("other");route("original")}
  if(scenario==="model") modelId="other"
  idle()
  if(live) Message.Fire("original",{v:1,id:1,op:"capabilities"})
  await new Promise(resolve=>setTimeout(resolve,320))
  assert.deepEqual(sent,scenario==="ready"?["start"]:scenario==="capabilities"?["live"]:[])
})

test("Desktop overlay requires both Live ownership and capture acknowledgement", async t => {
  let focused=0
  const {host,Message,route,trust}=await desktop(t,{
    Composer:{Active:()=>true,Directory:()=>"demo",Model:()=>({providerId:"local",modelId:"fixture"}),Focus:()=>focused++},
  })
  for (const kind of ["AddPanel","AddComposerPill","AddTitlebarItem"])
    assert.equal(host.contributionsOf(kind).length,0,kind)
  assert.deepEqual(host.contributionsOf("AddSlot").map(c=>c.spec.at),["window.overlay","composer.toolbar"])
  const render = () => JSON.stringify(host.find("AddSlot","live-orb").spec.render())
  const hidden = () => assert.doesNotMatch(render(),/Live voice|Listening|"w":79\.2/)
  const phase = value => Message.Fire("original",{v:1,op:"phase",phase:value})
  hidden()
  for (const value of ["recording","finishing","live","idle","opening"]) {
    phase(value)
    hidden()
  }
  Message.Fire("original",{v:1,id:1,op:"live"})
  await tick()
  hidden()
  phase("live")
  assert.match(render(),/Listening/)
  assert.equal(render().match(/Live voice/g)?.length,1)
  trust(false)
  hidden()
  trust(true)
  phase("error")
  hidden()
  phase("live-stopped")
  hidden()
  phase("live-stopped")
  assert.equal(render().match(/Live stopped/g)?.length,1)
  assert.match(render(),/mic and model.*retry/)
  const children = host.find("AddSlot","live-orb").spec.render().children
  assert.equal(children.at(-1).props.h,160)
  const dismiss = children[0].children[1].props
  assert.equal(dismiss.text,"Dismiss")
  dismiss.onPress()
  phase("live-stopped")
  assert.doesNotMatch(render(),/Live stopped/)
  phase("error")
  assert.match(render(),/Dictation stopped.*Check mic access.*Dismiss/)
  host.find("AddSlot","live-orb").spec.render().children[0].children[1].props.onPress()
  phase("error")
  assert.doesNotMatch(render(),/Dictation stopped/)
  assert.equal(focused,2)
  phase("opening")
  phase("live-stopped")
  assert.match(render(),/Live stopped/)
  phase("live")
  assert.doesNotMatch(render(),/Live stopped/)
  phase("idle")
  assert.doesNotMatch(render(),/Live stopped/)
  Message.Fire("original",{v:1,id:2,op:"cancel"})
  await tick()
  phase("live")
  hidden()
  route("other")
  await tick()
  phase("live")
  hidden()
})

test("failed pop-out leaves the chat intact; a stopped microphone withdraws End before the document cancels", async t=>{
  const calls=[]
  const {host,Message}=await desktop(t,{
    Windows:{Open(){throw Error("window unavailable")},Close(){assert.fail("not open")}},
    Server:{IsLocal:()=>true,IsLive:()=>true,CanWrite:()=>true,async RequestAsync(_,path,body){
      calls.push(body)
      return {ok:true,json:body.op==="live"?{key:"owner",run:"1",turn:"1"}:{clones:[],live:true}}
    }},
  })
  const send=data=>Message.Fire("original",{v:1,...data})
  const end=()=>boxLabel(host,"live")==="End Live"
  const view=()=>JSON.stringify(host.find("AddSlot","live-orb").spec.render())
  send({id:1,op:"live"})
  await tick()
  send({op:"phase",phase:"live"})
  assert.equal(end(),true)
  host.window.FocusChanged.Fire(false)
  assert.equal(host.find("AddWindow","voice-call").spec.render(),null)
  host.window.FocusChanged.Fire(true)
  assert.match(view(),/Listening/)
  send({op:"phase",phase:"live-stopped",issue:"device"})
  assert.equal(end(),false)
  assert.match(view(),/Reconnect your microphone/)
  assert.doesNotMatch(view(),/Listening/)
  send({op:"cancel",id:2})
  await tick()
  assert.deepEqual(calls.filter(c=>c.op==="cancel").map(c=>c.key),["owner"])
})

for (const loss of ["same ID on another server","original window closed"]) {
  test(`Live cancels the original handle and rejects late frames: ${loss}`,async t=>{
    const calls=[], RoutedChanged=hostKit.createSignal()
    let serverId="local"
    const {host,Message}=await desktop(t,{
      Sessions:{RoutedChanged,Routed:()=>({id:"original",directory:"demo",serverId})},
      Tabs:{List:()=>[{id:"a",sessionId:"original",directory:"demo",server:serverId,active:true}]},
      Server:{IsLocal:()=>serverId==="local",IsLive:()=>true,CanWrite:()=>true,
        async RequestAsync(_,path,body,options) {
          calls.push({...body,target:options?.server})
          return {ok:true,json:body.op==="live"?{key:"owner",run:"1",turn:"1"}:{clones:[],live:true}}
        }},
    })
    const send=data=>Message.Fire("original",{v:1,...data})
    send({id:1,op:"live"})
    await tick()
    send({op:"phase",phase:"live"})
    send({id:2,op:"frame",packet:"A".repeat(40)})
    await tick()
    assert.equal(calls.filter(c=>c.op==="frame").length,1)
    if (loss==="original window closed") host.dispose("closed")
    else { serverId="remote"; RoutedChanged.Fire() }
    await tick()
    send({id:3,op:"frame",packet:"B".repeat(40)})
    await tick()
    assert.equal(calls.filter(c=>c.op==="frame").length,1)
    assert.deepEqual(calls.filter(c=>c.op==="cancel").map(c=>c.key),["owner"])
    assert.ok(calls.every(c=>c.target==="local"))
    assert.equal(calls.filter(c=>c.op==="live").length,1)
  })
}

test("floating actions belong to one opening, even across delayed cloud creation and repeated blur",async t=>{
  const posts=[], closed=[], opens=[], requests=[], pending=Promise.withResolvers()
  const Message=hostKit.createSignal()
  let clouds=0
  const {host}=await desktop(t,{
    Composer:{Active:()=>true,Directory:()=>"demo",Focus:()=>posts.push(["composer","focus"]),Model:()=>({providerId:"local",modelId:"fixture"})},
    Windows:{Open:id=>opens.push(id),Close(){},Focus:id=>posts.push(["focus",id])},
    Embeds:{Available:()=>true,Message,Changed:hostKit.createSignal(),
      CreateAsync:async opts=>opts.title!=="Live cloud"?"original":++clouds===1?pending.promise:"mini"+clouds,
      State:()=>({status:"ready",url:"about:srcdoc"}),Close:id=>closed.push(id),
      PostMessage:(id,data)=>posts.push([id,data])},
    Server:{IsLocal:()=>true,IsLive:()=>true,CanWrite:()=>true,async RequestAsync(_,path,body){
      requests.push(body.op)
      return {ok:true,json:body.op==="live"?{key:"owner",run:"1",turn:"1"}:{clones:[],live:true}}
    }},
  })
  const send=data=>Message.Fire("original",{v:1,...data})
  send({id:1,op:"live"})
  await tick()
  send({op:"phase",phase:"live"})
  const focus=value=>host.window.FocusChanged.Fire(value)
  const spec=host.find("AddWindow","voice-call").spec
  const buttons=()=>spec.render().children.flatMap(group=>group.children.filter(c=>c.props.onPress).map(c=>c.props))
  focus(false)
  const stale=buttons()
  focus(true)
  focus(false)
  focus(false)
  pending.resolve("late")
  await tick()
  assert.deepEqual(closed,["late"])
  assert.deepEqual(opens,["voice-call","voice-call"])
  assert.deepEqual(buttons().map(b=>b.help),["Return to chat","Mute microphone","Mute replies"])
  for(const b of buttons())assert.equal(b.label,b.help)
  const mute=buttons()[1]
  mute.onPress()
  assert.equal(posts.at(-1)[1].control,"mute")
  send({op:"phase",phase:"live",muted:true})
  const afterMute=posts.length
  mute.onPress()
  assert.equal(posts.length,afterMute,"a delayed mute press must not reopen the microphone")
  assert.equal(buttons()[1].help,"Unmute microphone")
  buttons()[1].onPress()
  assert.equal(posts.at(-1)[1].control,"unmute")
  buttons()[2].onPress()
  assert.equal(buttons()[2].help,"Enable replies")
  assert.ok(posts.some(([id,data])=>id==="original"&&data.sounds===false))
  assert.ok(posts.some(([id])=>id==="mini2"))
  for(const [id,data] of posts)if(id==="mini2")assert.deepEqual(Object.keys(data).sort(),["speaking","v"])
  const before=posts.length
  for(const b of stale)b.onPress()
  assert.deepEqual(posts.slice(before),[],"dismissed controls must not affect a later pop-out")
  spec.onClose()
  await tick()
  assert.equal(spec.render(),null)
  assert.deepEqual(closed,["late","mini2"])
  assert.equal(requests.filter(op=>op==="cancel").length,1)
  assert.equal(posts.filter(([id,data])=>id==="original"&&data.control==="end-live").length,1)
})

test("Return from a different tab keeps controls until focus arrives and never moves capture",async t=>{
  const events=[], posts=[], calls=[], closed=[]
  const backgrounds = new Map()
  const Message=hostKit.createSignal()
  const tabs=[{id:"a",sessionId:"original",directory:"demo",server:"local",active:true}]
  const {host,route}=await desktop(t,{
    Composer:{Active:()=>true,Directory:()=>"demo",Focus(){},Model:()=>({providerId:"local",modelId:"fixture"})},
    Windows:{Open:id=>events.push(["open",id]),Close:id=>events.push(["close",id]),
      Focus:id=>events.push(["focus",id])},
    Tabs:{List:()=>tabs,Changed:hostKit.createSignal(),Focus:id=>events.push(["tab",id])},
    Embeds:{Available:()=>true,Message,Changed:hostKit.createSignal(),
      CreateAsync:async opts=>{
        backgrounds.set(opts.title, opts.backgroundColor)
        return opts.title==="Live cloud"?"mini":"original"
      },
      State:()=>({status:"ready",url:"about:srcdoc"}),Close:id=>closed.push(id),
      PostMessage:(id,data)=>posts.push([id,data.control])},
    Server:{IsLocal:()=>true,IsLive:()=>true,CanWrite:()=>true,async RequestAsync(_,path,body){
      calls.push(body)
      return {ok:true,json:body.op==="live"?{key:"owner",run:"1",turn:"1"}:{clones:[],live:true}}
    }},
  })
  const send=data=>Message.Fire("original",{v:1,...data})
  send({id:1,op:"live"})
  await tick()
  send({op:"phase",phase:"live"})
  tabs[0].active=false
  tabs.push({id:"b",sessionId:"other",directory:"demo",server:"local",active:true})
  route("other")
  host.window.FocusChanged.Fire(false)
  await tick()
  assert.equal(backgrounds.get("Voice"), "#00000000")
  assert.equal(backgrounds.get("Live cloud"), "#00000000")
  const controls=()=>host.find("AddWindow","voice-call").spec.render()
  controls().children[0].children[0].props.onPress()
  assert.deepEqual(events,[["open","voice-call"],["tab","a"],["focus","@voice-parent"]])
  assert.deepEqual(posts.at(-1),["original","return"])
  assert.ok(controls())
  send({id:2,op:"frame",packet:"A".repeat(40)})
  await tick()
  assert.equal(calls.find(c=>c.op==="frame")?.key,"owner")
  host.window.FocusChanged.Fire(true)
  await tick()
  assert.equal(controls(),null)
  assert.deepEqual(events.at(-1),["close","voice-call"])
  assert.deepEqual(closed,["mini"])
  assert.deepEqual(calls.filter(c=>["live","cancel"].includes(c.op)).map(c=>c.op),["live"])
})

test("Live keeps one open tab across navigation, ignores other streams and stops on tab replacement",async t=>{
  const Changed=hostKit.createSignal(), tabsChanged=hostKit.createSignal()
  const calls=[], reads=[], focused=[]
  const tabs=[{id:"tab-a",sessionId:"original",directory:"demo",server:"local",active:true,title:"First chat"}]
  const turn={role:"assistant",messageId:"reply-a",text:"Partial",completed:false}
  let streaming=false, delayed, pendingChunk, plays=0
  const select = process.env.VOICE_PLAYBACK_WASM
    ? playbackBoundary(readFileSync(process.env.VOICE_PLAYBACK_WASM))
    : text => text.length
  const firstClip=Promise.withResolvers()
  const {host,Message,route}=await desktop(t,{
    Audio:{PlayBytesAsync:async()=>++plays===1?firstClip.promise:true,Stop(){}},
    Tabs:{List:()=>tabs,Changed:tabsChanged,Focus:id=>focused.push(id)},
    Timeline:{Changed,Turns:id=>{
      reads.push(id)
      if(!streaming)return []
      return id==="original"?[turn]:[{...turn,messageId:"reply-b",text:"Other chat"}]
    }},
    Server:{IsLocal:()=>true,IsLive:()=>true,CanWrite:()=>true,async RequestAsync(_,path,body){
      calls.push(body)
      if(body.op==="summary"){
        if(delayed) await delayed.promise
        return {ok:true,json:{text:speechText(body.text,body.final)}}
      }
      if(body.op==="frame")return {ok:true,json:{interrupt:body.packet.startsWith("B")}}
      if(body.op==="claim")return {ok:true,json:{key:"reader"}}
      if(body.op==="chunk"){
        assert.equal(body.key,"reader")
        assert.ok(body.text.length<=120)
        if(pendingChunk) await pendingChunk.promise
        return {ok:true,json:{length:select(body.text)}}
      }
      if(body.op==="speak")return {ok:true,json:[{offset:0,last:true,wav:"UklGRg=="}]}
      return {ok:true,json:body.op==="live"?{key:"owner",run:"1",turn:"1"}:{clones:[],live:true}}
    }},
  })
  const send=data=>Message.Fire("original",{v:1,...data})
  host.find("AddCommand","sound").spec.run()
  const render=()=>host.find("AddSlot","live-orb").spec.render()
  send({id:1,op:"live"})
  await tick()
  send({op:"phase",phase:"live"})
  streaming=true
  Changed.Fire()
  tabs[0].active=false
  tabs.push({id:"tab-b",sessionId:"other",directory:"demo",server:"local",active:true})
  route("other")
  await tick()
  assert.equal(calls.filter(c=>c.op==="cancel").length,0)
  const view=render()
  assert.match(JSON.stringify(view),/First chat/)
  assert.doesNotMatch(JSON.stringify(view),/Partial|Other chat/)
  view.children.find(n=>n.key==="return-live").props.onPress()
  assert.deepEqual(focused,["tab-a"])
  send({id:2,op:"frame",packet:"A".repeat(40)})
  await tick()
  assert.equal(calls.find(c=>c.op==="frame")?.key,"owner")
  turn.text="Partial reply continues"
  Changed.Fire()
  assert.equal(reads.at(-1),"original")
  assert.match(JSON.stringify(render()),/Thinking/)
  assert.equal(calls.filter(c=>c.op==="claim").length,0)
  turn.text="Partial reply continues. The second"
  // Desktop updates the background transcript without Timeline.Changed.
  await new Promise(resolve=>setTimeout(resolve,400))
  await tick()
  const phrases=()=>calls.filter(c=>c.op==="speak").map(c=>c.text)
  assert.deepEqual(phrases(),["Partial reply continues."])
  assert.equal(calls.filter(c=>c.op==="release").length,0)
  turn.text+=" sentence."
  turn.completed=true
  Changed.Fire()
  Changed.Fire()
  await tick()
  assert.equal(plays,1)
  assert.deepEqual(phrases(),["Partial reply continues."])
  assert.equal(calls.filter(c=>c.op==="release").length,0)
  firstClip.resolve(true)
  await tick()
  assert.equal(plays,2)
  assert.deepEqual(calls.filter(c=>c.op==="claim").map(c=>c.message),["reply-a"])
  assert.deepEqual(phrases(),["Partial reply continues.","The second sentence."])
  assert.equal(calls.filter(c=>c.op==="release").length,1)
  assert.doesNotMatch(JSON.stringify(render()),/Thinking/)
  Object.assign(turn,{messageId:"interrupted",completed:false,text:"A new reply. More"})
  Changed.Fire()
  await tick()
  send({id:3,op:"frame",packet:"B".repeat(40)})
  await tick()
  turn.text+=" must not play."
  turn.completed=true
  Changed.Fire()
  await tick()
  assert.deepEqual(phrases(),["Partial reply continues.","The second sentence.","A new reply."])
  assert.equal(calls.filter(c=>c.op==="release").length,2)
  Object.assign(turn,{messageId:"rewrite",completed:false,text:"Original. Next"})
  Changed.Fire()
  await tick()
  Object.assign(turn,{completed:true,text:"Different start. Never append this."})
  Changed.Fire()
  await tick()
  assert.equal(phrases().at(-1),"Original.")
  assert.equal(calls.filter(c=>c.op==="release").length,3)
  pendingChunk=Promise.withResolvers()
  Object.assign(turn,{messageId:"late-chunk",completed:false,text:"Never synthesize this. More"})
  Changed.Fire()
  await tick()
  assert.equal(calls.at(-1).op,"chunk")
  send({id:4,op:"frame",packet:"B".repeat(40)})
  await tick()
  pendingChunk.resolve()
  await tick()
  assert.equal(phrases().length,4)
  assert.equal(calls.filter(c=>c.op==="release").length,4)
  delayed=Promise.withResolvers()
  Object.assign(turn,{messageId:"late",completed:false,text:"Do not play. More"})
  Changed.Fire()
  await tick()
  assert.equal(calls.at(-1).op,"summary")
  tabs[0].id="different-tab"
  tabsChanged.Fire()
  delayed.resolve()
  await tick()
  assert.equal(phrases().length,4)
  assert.deepEqual(calls.filter(c=>c.op==="cancel").map(c=>c.key),["owner"])
  send({id:5,op:"frame",packet:"A".repeat(40)})
  await tick()
  assert.equal(calls.filter(c=>c.op==="frame").length,3)
})

function controlByKey(tree, key) {
  let found
  function visit(node) {
    if (!node || typeof node !== "object" || found) return
    if (node.key === key) {
      found = node
      return
    }
    for (const child of node.children ?? []) visit(child)
    for (const value of Object.values(node.props ?? {})) {
      if (value && typeof value === "object" && Array.isArray(value.children)) visit(value)
    }
  }
  visit(tree)
  return found
}

function settingsControl(host, key) {
  const page = host.find("AddSettingsPage", "voice").spec.render()
  return controlByKey(page, key)?.props
}

test("Desktop Voice Settings offers the owner's idle choices, persists them and applies them to the helper", async t => {
  const store = hostKit.createStoreService()
  const requests = []
  async function open() {
    const { host } = await desktop(t, {
      Store: store,
      Server: {
        IsLocal: () => true, IsLive: () => true, CanWrite: () => true,
        async RequestAsync(_, path, body) {
          requests.push(body)
          if (body.op === "set-idle") {
            return { ok: true, json: { ok: true, minutes: body.minutes, idleSeconds: body.minutes * 60, saved: true, applied: { asr: "not running", tts: "not running" } } }
          }
          return { ok: true, json: { clones: [] } }
        },
      },
    })
    return host
  }
  const host = await open()
  const initial = settingsControl(host, "idle")
  assert.equal(initial.value, "30")
  assert.deepEqual(Array.from(initial.options, option => option.value), ["5", "10", "15", "30", "60", "off"])
  assert.deepEqual(Array.from(initial.options, option => option.label),
    ["5 minutes", "10 minutes", "15 minutes", "30 minutes", "60 minutes", "Off (never unload)"])
  assert.equal(initial.disabled, false)

  initial.onChange({ value: "15" })
  await tick()
  assert.deepEqual(requests.at(-1), { op: "set-idle", minutes: 15 })
  assert.equal(store.__saved().idleMinutes, "15")
  assert.equal(settingsControl(host, "idle").value, "15")
  assert.match(JSON.stringify(host.find("AddSettingsPage", "voice").spec.render()), /Voice models unload after 15 minutes without use\./)
  assert.equal(host.toasts.at(-1).variant, "success")

  settingsControl(host, "idle").onChange({ value: "off" })
  await tick()
  assert.deepEqual(requests.at(-1), { op: "set-idle", minutes: 0 })
  assert.equal(store.__saved().idleMinutes, "off")
  assert.match(JSON.stringify(host.find("AddSettingsPage", "voice").spec.render()), /Voice models stay loaded until you unload them\./)

  const restoredStore = hostKit.createStoreService(store.__saved())
  const restored = await desktop(t, {
    Store: restoredStore,
    Server: {
      IsLocal: () => true, IsLive: () => true, CanWrite: () => true,
      async RequestAsync() { return { ok: true, json: { clones: [] } } },
    },
  })
  assert.equal(settingsControl(restored.host, "idle").value, "off")
  assert.equal(restoredStore.__saved().idleMinutes, "off")
})

test("Desktop Voice Settings reports idle save or apply failures without losing the choice", async t => {
  const store = hostKit.createStoreService()
  let writable = true
  let reply = { ok: true, json: { ok: false, saved: true, error: "The voice idle limit was saved, but a running worker could not be updated." } }
  const { host } = await desktop(t, {
    Store: store,
    Server: {
      IsLocal: () => true, IsLive: () => true, CanWrite: () => writable,
      async RequestAsync(_, path, body) {
        if (body.op === "set-idle") return reply
        return { ok: true, json: { clones: [] } }
      },
    },
  })
  settingsControl(host, "idle").onChange({ value: "10" })
  await tick()
  assert.equal(store.__saved().idleMinutes, "10")
  assert.match(JSON.stringify(host.find("AddSettingsPage", "voice").spec.render()), /Idle limit saved\. Running voice models update on their next start\./)
  assert.equal(host.toasts.at(-1).variant, "default")

  reply = { ok: true, json: { ok: false, saved: false, error: "Could not save the voice idle limit: read only" } }
  settingsControl(host, "idle").onChange({ value: "5" })
  await tick()
  assert.equal(store.__saved().idleMinutes, "10", "a failed save does not persist the unapplied choice")
  assert.equal(settingsControl(host, "idle").value, "10")
  assert.match(JSON.stringify(host.find("AddSettingsPage", "voice").spec.render()), /Could not save when voice models unload\. Try again\./)
  assert.equal(host.toasts.at(-1).variant, "error")

  reply = { ok: false }
  settingsControl(host, "idle").onChange({ value: "15" })
  await tick()
  assert.equal(store.__saved().idleMinutes, "10", "a failed request does not persist the choice")
  assert.equal(settingsControl(host, "idle").value, "10")

  writable = false
  settingsControl(host, "idle").onChange({ value: "60" })
  await tick()
  assert.equal(store.__saved().idleMinutes, "10", "an unwritable server does not persist the choice")
  assert.equal(settingsControl(host, "idle").value, "10")
  assert.match(JSON.stringify(host.find("AddSettingsPage", "voice").spec.render()), /Reconnect to the local server to change when voice models unload\./)
})

test("Desktop Voice Settings unloads idle models right away and explains every outcome", async t => {
  let reply = { ok: true, json: { ok: true, unloaded: ["asr", "tts"] } }
  let pendingClaim
  const requests = []
  const { host } = await desktop(t, {
    Server: {
      IsLocal: () => true, IsLive: () => true, CanWrite: () => true,
      async RequestAsync(_, path, body) {
        requests.push(body)
        if (body.op === "unload") return reply
        if (body.op === "claim" && pendingClaim) return pendingClaim
        if (body.op === "claim") return { ok: true, json: { clones: [] } }
        if (body.op === "chunk") return { ok: true, json: { length: body.text.length } }
        if (body.op === "speak") return { ok: true, json: [{ offset: 0, last: true, wav: "UklGRg==" }] }
        return { ok: true, json: { key: "reader", clones: [] } }
      },
    },
    Audio: { PlayBytesAsync: () => Promise.resolve(true), Stop() {} },
  }, () => {}, [{ value: "heart", label: "Heart", lang: "en-us" }])
  const button = () => settingsControl(host, "unload")
  const pageText = () => JSON.stringify(host.find("AddSettingsPage", "voice").spec.render())
  assert.equal(button().text, "Unload now")
  assert.equal(button().disabled, false)
  button().onPress()
  await tick()
  assert.deepEqual(requests.at(-1), { op: "unload" })
  assert.match(pageText(), /Voice models unloaded\. They reload on the next use\./)
  assert.equal(host.toasts.at(-1).variant, "success")

  reply = { ok: true, json: { ok: true, unloaded: [] } }
  button().onPress()
  await tick()
  assert.match(pageText(), /No voice models were loaded\./)

  reply = { ok: true, json: { ok: false, error: "busy" } }
  button().onPress()
  await tick()
  assert.match(pageText(), /End Live or stop playback before unloading voice models\./)
  assert.equal(host.toasts.at(-1).variant, "default")

  reply = { ok: false }
  button().onPress()
  await tick()
  assert.match(pageText(), /Could not unload voice models\. Try again\./)
  assert.equal(host.toasts.at(-1).variant, "error")

  const claim = Promise.withResolvers()
  pendingClaim = claim.promise
  settingsControl(host, "preview").onPress()
  await tick()
  assert.equal(button().disabled, true)
  assert.match(pageText(), /Stop playback before unloading voice models\./)
  claim.resolve({ ok: true, json: { key: "reader" } })
  await tick()
  await tick()
})
