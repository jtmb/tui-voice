import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { playbackBoundary } from "../src/playback_boundary.ts"
import { desktopChannel } from "../src/desktop_channel.ts"

const boundary = playbackBoundary(readFileSync(process.argv[2]))
const channel = desktopChannel("https://fixture.invalid", {}, { revoke: async () => {} }, undefined, boundary)
const call = data => channel.handle([Buffer.from(JSON.stringify(data))])
let steps = 0
function compare(value) {
  while (value) {
    const match = value.match(/^.{1,110}(?:\s|$)/)
    const expected = match ? match[0] : Array.from(value).slice(0, 60).join("")
    const n = boundary(value.slice(0,120))
    assert.ok(n > 0 && n <= 120)
    assert.equal(value.slice(0,n), expected)
    value = value.slice(n).trim()
    steps++
  }
}
for (let n = 0; n <= 125; n++) {
  for (const sep of ["", " ", "\r\n", "\n", "\u2028", "\u2029", "\t", "\ufeff", "\u0085", "\u3000", "\u00a0"]) {
    compare("x".repeat(n) + sep + "x".repeat(155))
    compare("😀".repeat(n) + sep + "中".repeat(132))
  }
}
for (const c of ["\ud800", "\udfff", "e\u0301", "👩‍💻", "日", "a\nb"]) compare(c.repeat(241))
assert.equal(boundary(""),0)
assert.equal(boundary("a".repeat(121)),0)
console.log("Rust matched previous selector at", steps, "successive playback boundaries")

try {
  const {key} = await (await call({op:"claim"})).json()
  assert.ok(key)
  const input = {op:"chunk",key,text:"😀".repeat(60)}
  assert.equal((await call({...input,key:"wrong"})).status,403)
  for (const text of ["",null,123,"a".repeat(121)])
    assert.equal((await call({...input,text})).status,400)
  assert.deepEqual(await (await call(input)).json(),{length:120})
  assert.deepEqual(await (await call({...input,text:"hello\nworld"})).json(),{length:6})
  assert.equal((await call({op:"release",key})).status,200)
  assert.equal((await call(input)).status,403)
  console.log("Desktop channel: authorized, malformed, wrong-owner and released requests passed")
} finally { await channel.close() }
