// Run only against a fresh isolated build, before deleting the release.
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { installed } from "../native/runtime.ts"

const root = resolve(process.argv[2])
const hash = bytes => createHash("sha256").update(bytes).digest("hex")
const receiptBytes = readFileSync(join(root,"release.json"))
assert.equal(hash(receiptBytes), process.env.VOICE_TEST_RECEIPT)
const receipt = JSON.parse(receiptBytes)
for (const [folder, files] of [["",receipt.sha256],["gui",receipt.desktop]]) {
  for (const [name,digest] of Object.entries(files))
    assert.equal(hash(readFileSync(join(root,folder,name))),digest,name)
  console.log(folder || "release", Object.keys(files).length,"hashes verified")
}
console.log("revision",receipt.revision,"modified",receipt.working_tree_modified,"receipt",hash(receiptBytes))
const payload = JSON.parse(readFileSync(join(root,"gui","release.js"),"utf8").replace(/^module.exports = /,""))
const cloud = html => {
  const match = html.match(/import \{installCloud\} from "(data:text\/javascript;base64,[^"]+)"/)
  assert.ok(match)
  return match[1]
}
assert.equal(cloud(payload.html),cloud(payload.mini))
const {cloudMotion} = await import(cloud(payload.mini))
const motion = cloudMotion()
const pixels = new Uint8ClampedArray(112*112*4)
const idle = motion(0,0,false,0,pixels)
const before = hash(pixels)
let speaking
for (let i=0;i<30;i++) speaking = motion(1/30,0,true,.8,pixels)
assert.notEqual(before,hash(pixels))
assert.ok(speaking.scale > idle.scale)
console.log("main and floating module identical; painted diameters",idle.scale*99,speaking.scale*99)

// Stand in for the installer's build-time constant, not the HTTP auth layer.
process.env.TUI_VOICE_RELEASE = root
process.env.TUI_VOICE_ORIGIN = "https://voice.invalid"
const bind = () => installed({ address:"127.0.0.1",port:1 },"synthetic")
globalThis.VOICE_RECEIPT = "0".repeat(64)
assert.equal(bind(),undefined)
globalThis.VOICE_RECEIPT = process.env.VOICE_TEST_RECEIPT
const host = bind()(async () => undefined)
const call = body => host.desktop([Buffer.from(JSON.stringify(body))])
try {
  const message = "msg_isolated_playback"
  const claim = await call({op:"claim",message})
  assert.equal(claim.status,200)
  const {key} = await claim.json()
  assert.ok(key)
  const first = "The quick brown fox jumps over the lazy dog. "
  const input = {op:"chunk",key,text:(first+"x".repeat(100)).slice(0,120)}
  const speak = {op:"speak",key,voice:"heart",text:first}
  for (const body of [input,speak])
    assert.equal((await call({...body,key:"wrong"})).status,403)
  const {length} = await (await call(input)).json()
  assert.equal(input.text.slice(0,length),first)
  const result = await call({...speak,text:input.text.slice(0,length)})
  assert.equal(result.status,200)
  const events = await result.json()
  let size = 0
  const wav = Buffer.concat(events.map((event,i) => {
    assert.equal(event.offset,size)
    assert.equal(event.last,i===events.length-1)
    const block = Buffer.from(event.wav,"base64")
    size += block.length
    return block
  }))
  assert.equal(wav.toString("ascii",0,4),"RIFF")
  assert.equal(wav.readUInt32LE(4)+8,size)
  assert.equal(wav.readUInt32LE(24),24000)
  const start = wav.indexOf("data",36)
  assert.ok(start>=36)
  const bytes = wav.readUInt32LE(start+4)
  assert.equal(start+8+bytes,size)
  let peak = 0
  for (let i=start+8;i<size;i+=2) peak=Math.max(peak,Math.abs(wav.readInt16LE(i)))
  assert.ok(peak>0)
  assert.equal((await call({op:"release",key})).status,200)
  for (const body of [input,speak]) assert.equal((await call(body)).status,403)
  assert.equal((await call({op:"claim",message})).status,409)
  console.log("receipt mismatch rejected; wrong and released keys 403; duplicate 409; PCM bytes",bytes,"peak",peak)
} finally { await host.dispose() }
for (let i=0;i<30 && readdirSync(process.env.TEMP).length;i++) await delay(100)
assert.deepEqual(readdirSync(process.env.TEMP),[])
console.log("private speech files 0")
