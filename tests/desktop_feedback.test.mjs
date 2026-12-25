import test from "node:test"
import assert from "node:assert/strict"
import {connectPanel} from "../gui/document.mjs"

function fixture(outputUnavailable = false, closing) {
  const events = {}, log = []
  let audible = false
  const param = {setValueAtTime(){},linearRampToValueAtTime(){},
    exponentialRampToValueAtTime(hz){log.push(hz)}}
  connectPanel({
    document:{visibilityState:"visible"},
    addEventListener(name,fn){events[name]=fn},
    voiceDraftAction(action){
      if (action === "start" || action === "live") assert.equal(audible,false)
      log.push(action)
    },
    AudioContext:class {
      constructor(){ if (outputUnavailable) throw Error("No output") }
      currentTime=0
      createGain(){return {gain:param,connect(){audible=true},disconnect(){audible=false}}}
      createOscillator(){return {frequency:param,connect(){},start(){},stop(){queueMicrotask(this.onended)}}}
      close(){log.push("closed");return closing}
    },
  })
  return {log, events, audible:()=>audible, send:(control,sounds)=>events["opencode:message"]({detail:{v:1,control,sounds}})}
}
const settle=()=>new Promise(resolve=>setImmediate(resolve))
test("turning reply sound off during the opening cue immediately disconnects it without cancelling Live",async()=>{
  const {send,log,audible}=fixture()
  send("live",true)
  assert.equal(audible(),true)
  send(undefined,false)
  assert.equal(audible(),false)
  await settle()
  assert.deepEqual(log,[660,"closed","live"])
})
test("a disconnected cue cannot strand Live if the audio driver never finishes closing",async()=>{
  const {send,log}=fixture(false,new Promise(()=>{}))
  send("live",true)
  await settle()
  assert.deepEqual(log,[660,"closed","live"])
})
test("repeated End delivery plays only one falling cue",async()=>{
  const {send,log}=fixture()
  send("live",true)
  await settle()
  send("end-live",true)
  send("end-live",true)
  await settle()
  assert.deepEqual(log,[660,"closed","live","end-live",440,"closed"])
})
test("one rising cue precedes capture; falling cue follows stop", async()=>{
  const {send,log}=fixture()
  send("live",true); send("live",true)
  await settle()
  send("end-live",true)
  await settle()
  assert.deepEqual(log,[660,"closed","live","end-live",440,"closed"])
})
test("ending during the rising cue cannot open the microphone later",async()=>{
  const {send,log}=fixture()
  send("live",true)
  send("end-live",false)
  await settle()
  assert.deepEqual(log,[660,"end-live","closed"])
})
test("missing audio output does not strand Live or block manual dictation",async()=>{
  const {send,log}=fixture(true)
  send("live",true)
  await settle()
  send("end-live",true)
  await settle()
  send("start",true)
  send("finish",true)
  assert.deepEqual(log,["live","end-live","start","finish"])
})
test("manual dictation supersedes a pending Live cue without submitting",async()=>{
  const {send,log}=fixture()
  send("live",true)
  send("start",false)
  await settle()
  assert.deepEqual(log,[660,"start","closed"])
})
test("muted Live is silent and navigation cancels a pending start",async()=>{
  const {send,events,log}=fixture()
  send("live",false); await settle()
  send("end-live",false); await settle()
  assert.deepEqual(log,["live","end-live"])
  send("live",true); events.pagehide(); await settle()
  assert.deepEqual(log.slice(2),[660,"closed"])
})
