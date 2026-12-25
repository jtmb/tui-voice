import test from "node:test"
import assert from "node:assert/strict"
import { connectPanel } from "../gui/document.mjs"
import { cloudMotion, installCloud } from "./orb_fixture.mjs"

test("painted cloud changes blue coverage at the measured idle and reply rates and stops on End", () => {
  let callback, canvas, pixels, reduced = false
  const root = {dataset:{},style:{getPropertyValue:()=>"0"}}
  const host = {
    document:{documentElement:root, body:{append:node=>{ canvas=node }},
      createElement:()=>({style:{},remove(){canvas=undefined},getContext:()=>({
        createImageData:()=>({data:new Uint8ClampedArray(112*112*4)}),
        putImageData:image=>{pixels=image.data},
      })})},
    requestAnimationFrame:fn=>{callback=fn;return 1},
    cancelAnimationFrame:()=>{callback=undefined},
    getComputedStyle:()=>({getPropertyValue:()=>reduced?"1":"0"}),
  }
  let phase = installCloud(host, 1)
  function rate(speaking) {
    root.dataset.speaking = String(speaking)
    phase("live")
    let previous, total=0
    for (let frame=0;frame<900;frame++) {
      callback(100+frame*1000/30)
      let blue=0
      for (let i=0;i<112*112;i++)
        if ((i%112-55.5)**2+(Math.floor(i/112)-55.5)**2<56**2 && pixels[4*i]<150) blue++
      if (previous !== undefined) total+=Math.abs(blue-previous)
      previous=blue
    }
    phase("idle")
    assert.equal(canvas,undefined)
    assert.equal(callback,undefined)
    return total*100/(30*Math.PI*56**2)
  }
  const idle=rate(false), reply=rate(true)
  console.log("Painted blue coverage change, percentage points/s", {idle,reply})
  assert.ok(idle>8 && idle<12)
  assert.ok(reply>28 && reply<38)
  phase = installCloud(host)
  const calmer = [rate(false),rate(true)]
  console.log("Owner-adjusted idle and reply rates",calmer)
  for (const [i,old] of [idle,reply].entries())
    assert.ok(calmer[i] > old*.63 && calmer[i] < old*.86)
  reduced=true
  phase("live")
  const first=callback
  callback=undefined
  first(100)
  assert.equal(callback,undefined)
  phase("idle")
})

test("slower drift keeps input and reply timing unchanged", () => {
  const before = cloudMotion(1), after = cloudMotion()
  for (let i=0;i<360;i++) {
    const args = [1/30,i<90?.6:0,i>=120 && i<270,.6+.3*Math.sin(i/6)]
    const a=before(...args), b=after(...args)
    assert.ok(Math.abs(b.wind-a.wind*.72)<1e-9)
    assert.equal(b.scale,a.scale)
    assert.equal(b.turbulence,a.turbulence)
  }
})

test("quiet breathing, input ripples, and faster speech swells stay within the reference silhouette", () => {
  function sample(input, speaking) {
    const step = cloudMotion()
    const sizes = []
    let displacement = 0, previous = 0
    for (let i=0; i<900; i++) {
      const state = step(1/30, input, speaking, .5 + .5*Math.sin(i/4))
      if (i>30) {
        sizes.push(state.scale*99)
        displacement += Math.abs(state.height-previous)
      }
      previous = state.height
    }
    return { min:Math.min(...sizes), max:Math.max(...sizes), displacement }
  }
  const idle = sample(0,false), listening = sample(.7,false), reply = sample(0,true)
  assert.ok(idle.min > 89 && idle.max < 91 && idle.max-idle.min > .9)
  assert.equal(listening.max,idle.max)
  assert.ok(listening.displacement > idle.displacement)
  assert.ok(reply.displacement > 3*idle.displacement && reply.displacement < 4*idle.displacement)
  assert.ok(reply.max > 97 && reply.max <= 99)
})

test("Live cloud follows PCM and playback, not header bytes or manual dictation", async () => {
  const levels = []
  let receive
  const root = { dataset: { speaking: "true" }, style: { removeProperty(key) {
    assert.equal(key, "--level")
    levels.length = 0
  }, setProperty(key, value) {
    assert.equal(key, "--level")
    levels.push(Number(value))
  } } }
  const connect = connectPanel({
    document: { documentElement: root },
    addEventListener(_, handler) { receive = detail => handler({detail}) },
    opencode: { postMessage({ id }) { receive({v:1, id, ok:true, run:"1", turn:"1"}) } },
  })
  const frame = new Uint8Array(64).subarray(3)
  frame.fill(127, 0, 27)
  const manual = await connect(new AbortController().signal)
  await manual.push(frame)
  await manual.cancel()
  assert.deepEqual(levels, [])
  const live = await connect(new AbortController().signal, true)
  assert.equal(root.dataset.speaking, "false")
  await live.push(frame)
  frame.fill(127, 27)
  await live.push(frame)
  frame.fill(0)
  await live.push(frame)
  assert.deepEqual(levels, [0,1,0])
  for (const speaking of [true,false]) {
    receive({v:1, speaking})
    assert.equal(root.dataset.speaking, String(speaking))
  }
  await live.cancel()
})
