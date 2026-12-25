import test from "node:test"
import assert from "node:assert/strict"
import {installCloud} from "./orb_fixture.mjs"

// Sample the painted canvas with its CSS scale and circular mask applied.
// The recording uses a 99 px box; Desktop scales that box to 79.2 points.
test("reference-space raster separates input ripples, playback swell and interruption", () => {
  let draw, pixels, input = 0, frame = 0
  const canvas = {style:{}, remove(){}, getContext:()=>({
    createImageData:(w,h)=>({data:new Uint8ClampedArray(w*h*4)}),
    putImageData:image=>{pixels=image.data},
  })}
  const root = {dataset:{},style:{getPropertyValue:()=>String(input)}}
  const phase = installCloud({
    document:{documentElement:root,body:{append(){}},createElement:()=>canvas},
    getComputedStyle:()=>({getPropertyValue:()=>"0"}),
    requestAnimationFrame:fn=>{draw=fn;return 1},
    cancelAnimationFrame:()=>{draw=undefined},
    voiceReplyLevel:()=>.5+.5*Math.sin(frame/4),
  })
  phase("live")
  function sample(name, mic, playing, count) {
    input=mic
    root.dataset.speaking=String(playing)
    const diameters=[]
    let last, variation=0, maxJump=0
    for(let i=0;i<count;i++,frame++) {
      draw(100+frame*1000/30)
      const width=99*Number(canvas.style.transform.slice(6,-1))
      let area=0, blue=0
      for(let y=-49;y<=49;y++) for(let x=-49;x<=49;x++) {
        if(x*x+y*y>=width*width/4) continue
        const index=4*(Math.floor(56+y*112/width)*112+Math.floor(56+x*112/width))
        if(pixels[index+2]<=135) continue
        area++
        if(pixels[index]<150) blue++
      }
      const diameter=2*Math.sqrt(area/Math.PI)
      if(i) maxJump=Math.max(maxJump,Math.abs(diameter-diameters.at(-1)))
      diameters.push(diameter)
      if(i) variation+=Math.abs(blue/area-last)
      last=blue/area
    }
    const sorted=[...diameters].sort((a,b)=>a-b)
    const result={min:sorted[0],median:sorted[Math.floor(count/2)],max:sorted.at(-1),
      end:diameters.at(-1), maxJump, pointsPerSecond:variation*3000/(count-1)}
    console.log(name,JSON.stringify(result))
    assert.ok(maxJump<1.5)
    return result
  }
  const idle=sample("quiet",0,false,900)
  const mic=sample("synthetic input",.7,false,900)
  const reply=sample("reply",0,true,900)
  const stop=sample("interruption",.7,false,45)
  assert.ok(idle.min>89 && idle.max<91)
  assert.ok(mic.pointsPerSecond>idle.pointsPerSecond && mic.max<91)
  assert.ok(reply.pointsPerSecond>2*idle.pointsPerSecond)
  assert.ok(Math.abs(reply.median-95.76)<1 && Math.abs(reply.max-98.4)<1)
  assert.ok(stop.end<91 && stop.end>89)
  phase("idle")
  assert.equal(draw,undefined)
})
