import test from "node:test"
import assert from "node:assert/strict"
import {EventEmitter} from "node:events"
import {PassThrough} from "node:stream"
import {mkdtempSync, rmSync, writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {join, resolve} from "node:path"
import {captureIssue, openHelperPipe} from "../src/helper_pipe.ts"

const config = {python:process.execPath, helper:resolve("voice_helper.py")}
const tick = () => new Promise(done=>setImmediate(done))

function fake(platform) {
  const children=[], events=[], issues=[], stops=[]
  const start=(exe,args,options)=>{
    const child=Object.assign(new EventEmitter(),{exe,args,options,pid:4000+children.length,exitCode:null,signalCode:null,
      stdout:new PassThrough(),stderr:new PassThrough(),kill(signal){this.killed=signal??"SIGTERM"}})
    children.push(child)
    return child
  }
  const open=mode=>openHelperPipe(config,mode,e=>events.push(e),i=>issues.push(i),{platform,start,
    readStop:path=>({host:"127.0.0.1",port:9,token:"token-for-"+path}),
    async stop(endpoint,command,descriptor){stops.push([command,descriptor.token]);return true}})
  const say=(child,...lines)=>child.stdout.write(lines.map(l=>JSON.stringify(l)+"\n").join(""))
  const end=(child,code)=>{child.exitCode=code;child.emit("close",code)}
  return {children,events,issues,stops,open,say,end}
}

test("the helper records by itself and stops through this run's own stop channel",async()=>{
  const f=fake("win32"), pipe=f.open("draft"), [child]=f.children
  assert.deepEqual(child.args.slice(3),["dictate","--levels"])
  assert.ok(!child.args.includes("--browser-pcm"))
  assert.equal(child.options.windowsHide,true)
  const finishing=pipe.finish()
  await tick()
  assert.deepEqual(f.stops,[],"an early press waits for the stop channel")
  f.say(child,{event:"starting",control:"run-1"},{event:"capture",pid:1,bound:true},{event:"listening",device:"mic"})
  await tick()
  assert.deepEqual(f.stops,[["stop","token-for-run-1"]])
  f.say(child,{event:"transcribing"},{ok:true,text:"hello"})
  await tick()
  f.end(child,0)
  await finishing
  assert.equal(f.events.at(-1).text,"hello")
  assert.deepEqual(f.issues,[])
  await assert.rejects(pipe.write(new Uint8Array(1)),/helper owns/)
})

test("POSIX asks with the helper's signal; Live opts into the fast preview",async()=>{
  const f=fake("linux"), pipe=f.open("live"), [child]=f.children
  assert.deepEqual(child.args.slice(3),["listen","--fast-preview","--levels"])
  f.say(child,{event:"starting"})
  const finishing=pipe.finish()
  await tick()
  await tick()
  assert.equal(child.killed,"SIGUSR1")
  f.say(child,{ok:true,turns:0})
  await tick()
  f.end(child,0)
  await finishing
})

test("a microphone failure is reported once, by category, with no private text",async()=>{
  const f=fake("win32")
  f.open("draft")
  const [child]=f.children
  f.say(child,{event:"starting",control:"x"},{ok:false,error:"Microphone capture failed: C:/private"})
  await tick()
  f.end(child,1)
  await tick()
  assert.deepEqual(f.issues,["device"])
  assert.equal(JSON.stringify(f.events).includes("private"),false)
  assert.equal(captureIssue("Live Voice needs the local ASR worker."),"service")
  assert.equal(captureIssue(undefined),"service")
})

test("cancel ends the whole tree and waits until the microphone is released",async()=>{
  const f=fake("win32"), pipe=f.open("draft"), [child]=f.children
  let released=false
  const cancelling=pipe.cancel().then(()=>{released=true})
  await tick()
  assert.deepEqual([f.children[1].exe,f.children[1].args],["taskkill",["/PID","4000","/T","/F"]])
  assert.equal(f.children[1].options.windowsHide,true)
  assert.equal(released,false)
  f.end(child,1)
  await cancelling
  assert.deepEqual(f.issues,[],"a requested stop is not a failure")
})

test("a real child process runs the whole exchange",async t=>{
  const root=mkdtempSync(join(tmpdir(),"voice-helper-pipe-"))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const script=join(root,"helper.cjs")
  writeFileSync(script,`console.log(JSON.stringify({ok:false,error:"no audio received"}));process.exitCode=1`)
  const issue=Promise.withResolvers()
  openHelperPipe({python:process.execPath,helper:script},"draft",()=>{},issue.resolve,
    {start:(exe,args,options)=>process.getBuiltinModule("node:child_process").spawn(exe,exe===process.execPath?[script]:args,options)})
  assert.equal(await issue.promise,"device")
})
