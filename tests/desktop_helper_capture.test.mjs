import test from "node:test"
import assert from "node:assert/strict"
import {copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join} from "node:path"
import hostKit from "../test/psychoscript-host.cjs"
import {runInNewContext} from "node:vm"
import {desktopChannel, spokenTail} from "../src/desktop_channel.ts"
import {nativeDraft} from "../src/native_draft.ts"
import {LiveAdapterError} from "../opencode_live.ts"
import {boxLabel, boxPhase, pressBox} from "./message_box.mjs"

// OpenCode Desktop 2.6 draws the Voice page on about:blank, which has no
// microphone. These tests press the real buttons with a page that never
// answers, against the real server channel and a stand-in helper.
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
async function until(check, what, timeout=4000) {
  const end = Date.now()+timeout
  while (!check()) {
    if (Date.now() > end) assert.fail("Timed out waiting for "+what)
    await wait(5)
  }
}

async function setup(t, {embeds="silent", helper=true, live=true, statusAfter=0, refuses, native=false}={}) {
  const root = mkdtempSync(join(tmpdir(),"voice-helper-capture-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  for (const name of ["init.js","plugin.toml","composer-controls.js", "voice-io.js"])
    copyFileSync(new URL("../gui/"+name,import.meta.url),join(root,name))
  writeFileSync(join(root,"release.js"),"module.exports="+JSON.stringify({html:"synthetic",mini:"synthetic",
    voices:[{value:"heart",label:"Heart",lang:"en-us"}]}))
  const s = {draft:"Keep", posts:[], ops:[], helpers:[], embed:"ready", created:0, closed:[], chat:"original", up:true, statuses:0,
    prompts:[], voice:undefined}
  // The real message box applies plugin edits a moment later, replaces only
  // the selection, and drops them while Settings covers it.
  s.editable=true; s.caret=[s.draft.length,s.draft.length]; s.setTexts=0
  const later = work => setTimeout(()=>{ if (s.editable) work() },3)
  s.type = value => { s.draft=value; s.caret=[value.length,value.length] }
  const box = !native ? {} : {
    Selection:()=>({start:Math.min(...s.caret),stop:Math.max(...s.caret)}),
    SetSelection(a,b){ later(()=>{s.caret=[a,b]}); return true },
    InsertText(text){ later(()=>{ const [a,b]=s.caret; s.draft=s.draft.slice(0,a)+text+s.draft.slice(b); s.caret=[a+text.length,a+text.length]; TextChanged.Fire(s.draft) }) },
    SetText(value){ s.setTexts++; later(()=>s.type(value)) },
    Delivery:()=>s.editable?"send":null}
  const TextChanged=hostKit.createSignal()
  if (native) box.TextChanged=TextChanged
  const drafts = nativeDraft("https://voice.invalid",(_run,_turn,emit,fail,mode,source)=>{
    const pipe = {mode, source, emit, fail, closed:false,
      write(){assert.fail("the page must not send sound")},
      async finish(){ if (s.broken) throw Error("gone"); emit({ok:true,text:s.final ?? "my words"}) },
      async cancel(){ pipe.closed=true }}
    s.helpers.push(pipe)
    return pipe
  })
  const channel = desktopChannel("https://voice.invalid",drafts,undefined,async()=>refuses ? (()=>{throw new LiveAdapterError("status-unavailable",refuses)})() : live ? {
    async prompt(text){s.prompts.push(text)}, async speak(){}, stopSpeech(){s.stopped=true}} : undefined)
  t.after(async()=>{await channel.close(); await drafts.dispose()})
  const {createSignal} = hostKit
  const Message=createSignal(), Changed=createSignal(), RoutedChanged=createSignal()
  const host = hostKit.createHost({root,library:"es2019",services:{
    Sessions:{RoutedChanged,Routed:()=>({id:s.chat,serverId:"local",directory:"demo"})},
    Tabs:{List:()=>[{id:"tab-"+s.chat,sessionId:s.chat,directory:"demo",server:"local",active:true}],Changed:createSignal()},
    Composer:{Active:()=>true,Directory:()=>"demo",Delivery:()=>"send",Composing:()=>false,Focus(){},
      Text:()=>s.draft,SetText(value){s.draft=value},Model:()=>({providerId:"local",modelId:"fixture"}),...box},
    Timeline:{Changed:createSignal(),Turns:()=>[]},
    Windows:{Open(){},Close(){},Focus(){}},
    Audio:{PlayBytesAsync:async()=>true,Stop(){},Pause(){},Resume(){}},
    Embeds:{Available:()=>embeds!=="none",Message,Changed,
      CreateAsync:async()=>"page"+(++s.created),
      State:()=>({status:s.embed,url:s.embed==="ready"?"about:srcdoc":""}),
      Close:id=>s.closed.push(id),PostMessage:(id,data)=>s.posts.push([id,data])},
    Http:{async FetchAsync(){return {ok:true,status:200,json:{token:"fixture-token"}}}},
    Server:{IsLocal:()=>true,IsLive:()=>s.up,CanWrite:()=>true,
      async RpcAsync(id,method,input){
        if (method==="status") {
          if (++s.statuses <= statusAfter) return {ok:false,status:503}
          return {ok:true,json:{output:JSON.stringify({ready:true,desktopPort:4321,live,
            ...(helper?{capture:"helper"}:{})})}}
        }
        const body=JSON.parse(input.body)
        s.ops.push(body)
        const answer=await channel.handle([Buffer.from(input.body)])
        const text=await answer.text()
        return {ok:true,json:{output:JSON.stringify({status:answer.status,body:text?JSON.parse(text):{}})}}
      }},
  }})
  t.after(()=>host.dispose())
  await host.startWindow()
  await wait(20)
  s.host=host; s.Changed=Changed; s.Message=Message
  s.route=id=>{s.chat=id;RoutedChanged.Fire()}
  s.press=id=>({"toolbar-mic":()=>pressBox(host,"mic"),"toolbar-finish":()=>pressBox(host,"mic"),
    "toolbar-live":()=>pressBox(host,"live"),"toolbar-end":()=>pressBox(host,"live")}[id] || host.find("AddCommand",id).spec.run)()
  s.has=id=>id==="toolbar-finish" ? boxLabel(host,"mic")==="Finish dictation" : boxLabel(host,"live")==="End Live"
  s.phase=()=>boxPhase(host)
  s.view=()=>JSON.stringify(host.find("AddSlot","live-orb").spec.render())
  s.named=op=>s.ops.filter(o=>o.op===op)
  return s
}

for (const embeds of ["silent","none"]) test("the microphone button dictates through the local helper, page "+embeds,async t=>{
  const s = await setup(t,{embeds})
  s.press("toolbar-mic")
  await until(()=>s.helpers.length===1,"the helper to start")
  assert.equal(s.helpers[0].source,"helper")
  assert.equal(s.helpers[0].mode,"draft")
  assert.equal(s.named("start")[0].capture,"helper")
  assert.equal(s.has("toolbar-finish"),false,"not recording until the helper hears the microphone")
  assert.match(s.view(),/Starting the microphone/)
  s.helpers[0].emit({event:"listening",device:"private name"})
  await until(()=>s.has("toolbar-finish"),"the recording state")
  assert.match(s.view(),/Recording\. Press the microphone again to finish\./)
  s.press("toolbar-finish")
  assert.match(s.view(),/Writing your words/)
  await until(()=>s.draft==="Keep my words","the words in the draft")
  assert.doesNotMatch(s.view(),/Recording|Writing/)
  assert.equal(s.has("toolbar-finish"),false)
  assert.equal(s.named("frame").length,0)
  assert.doesNotMatch(JSON.stringify(s.posts)+JSON.stringify(s.ops),/private name|my words/)
  s.press("toolbar-mic")
  await until(()=>s.helpers.length===2,"a second dictation")
})

test("the Live button starts, mutes, unmutes and ends a call without the page",async t=>{
  const s = await setup(t)
  s.draft=""
  s.press("toolbar-live")
  await until(()=>s.helpers.length===1,"the helper to start")
  assert.equal(s.helpers[0].mode,"live")
  assert.doesNotMatch(s.view(),/Listening/)
  s.helpers[0].emit({event:"listening"})
  s.helpers[0].emit({event:"level",value:.25})
  await until(()=>s.has("toolbar-end"),"Live")
  assert.match(s.view(),/Listening/)
  await until(()=>s.posts.some(([,d])=>d.level===.25),"the orb level")
  s.press("toolbar-mic")
  await until(()=>/Microphone muted/.test(s.view()),"mute")
  assert.equal(s.helpers[0].closed,true,"mute releases the microphone")
  await wait(450)
  assert.match(s.view(),/Microphone muted/,"a muted call stays open")
  s.press("toolbar-mic")
  await until(()=>s.helpers.length===2 && /Listening/.test(s.view()),"unmute")
  s.press("toolbar-end")
  await until(()=>s.helpers[1].closed,"the microphone release")
  assert.equal(s.has("toolbar-end"),false)
  assert.doesNotMatch(s.view(),/Listening|Live stopped/)
})

for (const [issue,words] of [["device",/Reconnect your microphone, or let desktop apps/],["service",/Check local speech/]])
  test("a "+issue+" failure is explained and the next press works",async t=>{
    const s = await setup(t)
    s.press("toolbar-mic")
    await until(()=>s.helpers.length===1,"the helper to start")
    s.helpers[0].fail(issue)
    await until(()=>/Dictation stopped/.test(s.view()),"the reason")
    assert.match(s.view(),words)
    await until(()=>s.named("cancel").length===1,"the release")
    s.press("toolbar-mic")
    await until(()=>s.helpers.length===2,"a new recording")
    assert.doesNotMatch(s.view(),/Dictation stopped/)
  })

test("a page the engine dropped is redrawn while the recording goes on",async t=>{
  const s = await setup(t)
  assert.equal(s.created,1)
  s.press("toolbar-mic")
  await until(()=>s.helpers.length===1,"the helper to start")
  s.helpers[0].emit({event:"listening"})
  await until(()=>s.has("toolbar-finish"),"recording")
  s.embed="closed"
  s.Changed.Fire("page1")
  s.Changed.Fire("page1")
  assert.equal(s.helpers[0].closed,false)
  s.embed="ready"
  await until(()=>s.created===2,"a new page")
  s.posts.length=0
  s.Message.Fire("page2",{v:1,op:"phase",phase:"idle"})
  assert.deepEqual(s.posts.map(([id,d])=>[id,d.phase]),[["page2","recording"]],"the new page learns the state; it never sets it")
  assert.equal(s.has("toolbar-finish"),true)
  s.press("toolbar-finish")
  await until(()=>s.draft==="Keep my words","the words")
})

test("a press before the server half is ready waits, then records",async t=>{
  // Startup asks once; its probe and the clone list share the question.
  const s = await setup(t,{statusAfter:1,embeds:"none"})
  assert.equal(s.helpers.length,0)
  s.press("toolbar-mic")
  await until(()=>s.helpers.length===1,"the helper to start")
})

test("a press that cannot start Voice says so instead of doing nothing",async t=>{
  // The old path: the page never reports, and no helper is offered.
  const s = await setup(t,{helper:false})
  t.mock.timers.enable({apis:["setTimeout","Date"]})
  s.press("toolbar-mic")
  for (let i=0;i<100;i++) { t.mock.timers.tick(100); await new Promise(resolve=>setImmediate(resolve)) }
  assert.equal(s.host.toasts.length,1)
  assert.equal(s.host.toasts[0].title,"Voice could not start")
})

test("with no page and no server half, a press still gets an answer",async t=>{
  const s = await setup(t,{helper:false,embeds:"none"})
  s.press("toolbar-live")
  s.draft=""
  s.press("toolbar-live")
  await until(()=>s.host.toasts.length===1,"the answer")
  assert.match(s.host.toasts[0].description,/not ready/)
})

test("switching chat ends the recording and never writes into the other chat",async t=>{
  const s = await setup(t)
  s.press("toolbar-mic")
  await until(()=>s.helpers.length===1,"the helper to start")
  s.helpers[0].emit({event:"listening"})
  await until(()=>s.has("toolbar-finish"),"recording")
  s.route("other")
  await until(()=>s.helpers[0].closed,"the release")
  assert.equal(s.draft,"Keep")
  assert.equal(s.has("toolbar-finish"),false)
})

test("the message box hears every phase of a dictation and of a call",async t=>{
  const s = await setup(t)
  assert.equal(s.phase(),"")
  s.press("toolbar-mic")
  await until(()=>s.phase()==="opening","the microphone spinner")
  await until(()=>s.helpers.length===1,"the helper")
  s.helpers[0].emit({event:"listening"})
  await until(()=>s.phase()==="recording","recording")
  s.press("toolbar-mic")
  assert.equal(s.phase(),"writing")
  await until(()=>s.phase()==="","rest after dictation")
  s.draft=""
  s.press("toolbar-live")
  assert.equal(s.phase(),"starting")
  assert.match(s.view(),/Starting Live/)
  await until(()=>s.helpers.length===2,"the Live helper")
  // Accepted, but its models still load: the words stay.
  await wait(400)
  assert.match(s.view(),/Starting Live/)
  s.helpers[1].emit({event:"listening"})
  await until(()=>s.phase()==="live","listening")
  assert.doesNotMatch(s.view(),/Starting Live/)
  s.press("toolbar-mic")
  await until(()=>s.phase()==="live muted","muted")
  s.press("toolbar-end")
  assert.equal(s.phase(),"stopping")
  assert.match(s.view(),/Ending Live/)
  await until(()=>s.phase()==="","rest after the call")
  assert.doesNotMatch(s.view(),/Ending Live/)
})

test("a second press while Live connects takes it back",async t=>{
  const s = await setup(t)
  s.draft=""
  s.press("toolbar-live")
  assert.equal(s.phase(),"starting")
  s.press("toolbar-live")
  await until(()=>s.phase()==="","rest")
  await wait(400)
  assert.equal(s.has("toolbar-end"),false)
  assert.doesNotMatch(s.view(),/Live stopped/)
})

test("a refused call shows the server's own reason and can be tried again",async t=>{
  const s = await setup(t,{refuses:"Choose a model for this chat, then start Live again."})
  s.draft=""
  s.press("toolbar-live")
  await until(()=>/Live stopped/.test(s.view()),"the refusal")
  assert.match(s.view(),/Choose a model for this chat, then start Live again\./)
  assert.equal(s.phase(),"")
  s.press("toolbar-live")
  assert.equal(s.phase(),"starting")
})

for (const [name, final, edit, expected] of [
  ["marker", "(gunshots)", null, "Keep"],
  ["edited marker", "(gunshots)", "Keep my edits", "Keep my edits"],
  ["missing final", "", null, "Keep gunshots"],
]) test(`helper dictation: ${name}`, async t => {
  const s = await dictating(t)
  s.say("gunshots")
  await until(() => s.draft === "Keep gunshots", "partial")
  if (edit) s.type(edit)
  s.final = final
  s.press("toolbar-finish")
  await until(() => s.named("finish").length === 1 && !/Writing|Recording/.test(s.view()), "finish")
  await wait(250) // Include deferred edits beyond the host's 150 ms acknowledgement window.
  assert.equal(s.draft, expected)
  assert.deepEqual(s.prompts, [])
})

async function dictating(t, options) {
  const s = await setup(t,{native:true,...options})
  s.press("toolbar-mic")
  await until(()=>s.helpers.length===1,"the helper to start")
  s.helpers[0].emit({event:"listening"})
  await until(()=>s.has("toolbar-finish"),"recording")
  s.say=text=>s.helpers[0].emit({event:"partial",text})
  return s
}

test("dictated words appear while speaking, are corrected in place and never sent",async t=>{
  const s = await dictating(t)
  s.say("write the")
  await until(()=>s.draft==="Keep write the","the first words")
  assert.equal(s.has("toolbar-finish"),true,"still recording")
  s.say("Right, the words (sig")
  await until(()=>s.draft==="Keep Right, the words","the correction")
  s.say("Right, the words are here.")
  await until(()=>s.draft==="Keep Right, the words are here.","more words")
  assert.equal(s.setTexts,0,"only the changed words are replaced")
  s.final="Right, the words are here now."
  s.press("toolbar-finish")
  await until(()=>s.draft==="Keep Right, the words are here now.","the final words, once")
  assert.deepEqual(s.prompts,[])
  assert.doesNotMatch(JSON.stringify(s.posts)+JSON.stringify(s.ops),/Right/)
})

test("typing, moving the caret and sending while speaking are all respected",async t=>{
  const s = await dictating(t)
  s.say("one two")
  await until(()=>s.draft==="Keep one two","words")
  s.caret=[1,3]
  s.say("one two three")
  await until(()=>s.draft==="Keep one two three","more words")
  await wait(10)
  assert.deepEqual(s.caret,[1,3],"the caret stays where the person put it")
  s.type("Keep one 2 three, typed")
  s.say("one two three four")
  await until(()=>s.draft==="Keep one 2 three, typed four","only the new word after an edit")
  s.type("")
  s.say("one two three four five")
  await until(()=>s.draft==="five","only new words after a send")
  s.final="one two three four five six"
  s.press("toolbar-finish")
  await until(()=>s.draft==="five six","the last word")
})

test("a sent box is not filled again with the words that were just sent",async t=>{
  const s = await dictating(t)
  s.type("")
  s.say("hello there")
  await until(()=>s.draft==="hello there","words")
  s.type("")
  s.say("hello there friend")
  await until(()=>s.draft==="friend","only the new word")
})

test("words wait behind Settings and are not lost when the host drops an edit",async t=>{
  const s = await dictating(t)
  s.editable=false
  s.say("held words")
  await wait(450)
  assert.equal(s.draft,"Keep")
  s.editable=true
  await until(()=>s.draft==="Keep held words","the held words")
  // Settings opens between the plugin's edit and the host applying it.
  const seen=s.named("listen").length
  s.say("held words again")
  await until(()=>s.named("listen").length>seen+1,"a poll")
  await wait(20)
  s.draft="Keep held words"
  s.final="held words again and more"
  s.press("toolbar-finish")
  await until(()=>/and more$/.test(s.draft),"the end")
  assert.equal(s.draft.match(/held/g).length,1)
})

test("an edit the host dropped is written again in full",()=>{
  const module={exports:{}}
  runInNewContext(readFileSync(new URL("../gui/composer-controls.js",import.meta.url),"utf8"),{module})
  const {dictationDraft} = module.exports
  const draft=dictationDraft()
  const retract=dictationDraft()
  retract.edit("Keep", "gunshots")
  retract.seen("Keep gunshots")
  assert.equal(retract.edit("Keep gunshots", "", true, true), "Keep")
  assert.equal(draft.edit("Hi","one"),"Hi one")
  assert.equal(draft.edit("Hi","one two"),"Hi one two","never seen, so it was dropped")
  draft.seen("Hi one two")
  assert.equal(draft.edit("Hi","one two three"),"Hi three","seen, then deleted by the person")
})

test("typing after the host dropped an edit does not lose the dropped words",()=>{
  const module={exports:{}}
  runInNewContext(readFileSync(new URL("../gui/composer-controls.js",import.meta.url),"utf8"),{module})
  const {dictationDraft} = module.exports
  const front=dictationDraft()
  front.edit("Keep","one two")
  assert.equal(front.edit("Note: Keep","one two three"),"Note: Keep one two three")
  const back=dictationDraft()
  back.edit("Keep","one"); back.seen("Keep one")
  back.edit("Keep one","one two")
  assert.equal(back.edit("Keep one, typed","one two three"),"Keep one, typed two three","only the dropped word comes back")
  const landed=dictationDraft()
  landed.edit("Keep","one two")
  assert.equal(landed.edit("Keep one two, typed","one two three"),"Keep one two, typed three","an older host says nothing about edits")
})

test("words that arrive together with the end are written once",async t=>{
  const s = await dictating(t)
  s.say("do not lose this")
  s.helpers[0].fail(Error("The microphone is gone"))
  await until(()=>/Dictation stopped/.test(s.view()),"the failure")
  await wait(500)
  assert.equal(s.draft,"Keep do not lose this")
})

test("a dictation that fails keeps the words it recognized",async t=>{
  const s = await dictating(t)
  s.say("do not lose this")
  await until(()=>s.draft==="Keep do not lose this","words")
  s.broken=true
  s.press("toolbar-finish")
  await until(()=>/Dictation stopped/.test(s.view()),"the failure")
  await wait(30)
  assert.equal(s.draft,"Keep do not lose this")
})

test("Live shows the words beside the orb while speaking, not in the message box, then sends them",async t=>{
  const s = await setup(t,{native:true})
  s.type("")
  s.press("toolbar-live")
  await until(()=>s.helpers.length===1,"the helper")
  const [helper]=s.helpers
  helper.emit({event:"listening"})
  await until(()=>/Listening/.test(s.view()),"Live")
  helper.emit({event:"speech_start",turn_id:1})
  helper.emit({event:"partial",turn_id:1,text:"what is"})
  await until(()=>/what is/.test(s.view()),"the words")
  helper.emit({event:"partial",turn_id:1,text:"what is the time"})
  await until(()=>/what is the time/.test(s.view()),"more words")
  assert.deepEqual(s.prompts,[],"nothing is sent while speaking")
  assert.equal(s.draft,"")
  helper.emit({event:"speech_end",turn_id:1})
  helper.emit({event:"turn",turn_id:1,text:"What is the time?"})
  await until(()=>s.prompts.length===1,"the send")
  assert.deepEqual(s.prompts,["What is the time?"])
  await until(()=>!/the time/.test(s.view()),"the words to leave once they are in the chat")
  assert.equal(s.draft,"")
  assert.doesNotMatch(JSON.stringify(s.posts)+JSON.stringify(s.ops),/the time/)
})

test("Live words stay out of other chats",async t=>{
  const s = await setup(t,{native:true})
  s.type("")
  s.press("toolbar-live")
  await until(()=>s.helpers.length===1,"the helper")
  s.helpers[0].emit({event:"listening"})
  await until(()=>/Listening/.test(s.view()),"Live")
  s.helpers[0].emit({event:"speech_start",turn_id:1})
  s.helpers[0].emit({event:"partial",turn_id:1,text:"private thought"})
  await until(()=>/private thought/.test(s.view()),"the words")
  s.route("other")
  await wait(30)
  assert.doesNotMatch(s.view(),/private thought/)
})

test("long speech keeps the newest whole words",()=>{
  assert.equal(spokenTail("short  one\n"),"short one")
  const long=spokenTail("word ".repeat(80)+"the end")
  assert.ok(long.length<=181 && long.startsWith("\u2026word ") && long.endsWith("the end"),long)
  const flags=spokenTail("\u{1F468}\u200D\u{1F469}\u200D\u{1F467}".repeat(40),50)
  assert.ok(flags.startsWith("\u2026\u{1F468}"),"never half a character")
})
