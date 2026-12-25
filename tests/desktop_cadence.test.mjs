import test from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"
import {runInNewContext} from "node:vm"

const probe=readFileSync(new URL("../tools/desktop_cadence.js",import.meta.url),"utf8")
function fixture() {
  const reports=[], dataset={}
  let now=0
  class Context {
    canvas={id:"voice-cloud"}
    putImageData(){return 42}
  }
  const original=Context.prototype.putImageData
  runInNewContext(probe,{
    CanvasRenderingContext2D:Context,
    document:{documentElement:{dataset}},
    window:{opencode:{postMessage:value=>reports.push(value)}},
    performance:{timeOrigin:100000,now:()=>now},
  })
  const context=new Context()
  return {reports,restored:()=>Context.prototype.putImageData===original,
    paint(time,speaking,id="voice-cloud") {
      now=time
      dataset.speaking=String(speaking)
      context.canvas.id=id
      assert.equal(context.putImageData(),42)
    }}
}
test("cadence measures completed cloud writes, including a stalled frame, once",()=>{
  const f=fixture()
  f.paint(1,true,"other")
  for(let i=0;i<40;i++) f.paint(10+i*33,i>=35)
  assert.equal(f.reports.length,0)
  f.paint(1500,false)
  f.paint(1600,true)
  f.paint(1700,false)
  assert.ok(f.restored())
  assert.deepEqual(JSON.parse(JSON.stringify(f.reports)),[{v:1,op:"fixtureCadence",sample:{
    first:100010,speech:101165,resumed:101500,frames:41,speakingFrames:5,
    median:33,p95:33,max:203,
  }}])
})
for (const speaking of [false,true]) test(`bounded sampling without a transition: speaking=${speaking}`,()=>{
  const f=fixture()
  for(let i=0;i<1801;i++) f.paint(i*33,speaking)
  assert.ok(f.restored())
  f.paint(60000,false)
  assert.equal(f.reports.length,0)
})

test("cadence cannot silently run the server-only fixture",()=>{
  const source=readFileSync(new URL("../native/voice-host.test.ts",import.meta.url),"utf8")
  const guard=source.slice(source.indexOf("const live = process.env.VOICE_TEST_LIVE"),source.indexOf("let timing:"))
  const run=env=>runInNewContext(guard.replace("const permissionTrace: string[]","const permissionTrace"),{
    entryProbe:env.VOICE_TEST_ENTRY==="1",
    process:{env},desktop:env.VOICE_TEST_DESKTOP,audioFixture:env.VOICE_TEST_DESKTOP_AUDIO,
    replies:env.VOICE_TEST_REPLIES==="1",liveEntry:env.VOICE_TEST_LIVE_ENTRY,
  })
  const complete={VOICE_TEST_CADENCE:"1",VOICE_TEST_LIVE:"1",VOICE_TEST_MULTI:"1",
    VOICE_TEST_DESKTOP:"desktop",VOICE_TEST_DESKTOP_AUDIO:"synthetic",
    VOICE_TEST_CAPTURE:"driver",VOICE_TEST_REPLIES:"1",VOICE_TEST_COMMAND:"1",
    VOICE_TEST_MOTION:"animate"}
  run(complete)
  assert.throws(()=>run({VOICE_TEST_DENY_MIC:"1"}),/Permission retry requires/)
  run({...complete,VOICE_TEST_CADENCE:"0",VOICE_TEST_MULTI:"0",VOICE_TEST_CHORDS:"1",VOICE_TEST_DENY_MIC:"1"})
  assert.throws(()=>run({VOICE_TEST_LIVE_ENTRY:"new"}),/Live entry requires/)
  assert.throws(()=>run({...complete,VOICE_TEST_LIVE_ENTRY:"home"}),/Live entry requires/)
  run({})
  for(const key of Object.keys(complete).filter(key=>key!=="VOICE_TEST_CADENCE"))
    assert.throws(()=>run({...complete,[key]:undefined}),/Cadence requires/,key)
  assert.throws(()=>run({...complete,VOICE_TEST_MOTION:"reduce"}),/Cadence requires/)
})
