// Frozen pre-Rust comparison fixture. Never packaged in Desktop.
const clamp = n => Math.min(1, Math.max(0, n))
const ease = n => n * n * (3 - 2 * n)
const {sin, cos} = Math

// Slow only the moving texture, not the microphone or playback envelope.
export const driftRate = .72
export function cloudMotion(rate = driftRate) {
  let clock = 0, wind = 0, swell = 0, velocity = 0, reply = 0, input = 0
  return (dt, mic, playing, level) => {
    clock += dt
    input += (clamp(mic) - input) * (1 - Math.exp(-dt * 7))
    reply += (Number(playing) - reply) * (1 - Math.exp(-dt * 5))
    // Listening stirs the boundary. Only the reply swells the silhouette.
    wind += dt * rate * (1 + input * .5 + reply * (1.6 + level * 1.8))
    const target = playing ? .046 + .046 * level : 0
    velocity += ((target - swell) * 55 - velocity * 7) * dt
    swell += velocity * dt
    return {
      scale: Math.min(1, (90 + .52 * sin(clock * 1.34) + 90 * swell) / 99),
      angle: .56 * sin(wind * .44 - 1) + .43 * sin(wind * .72) + .28 * sin(wind * .2),
      height: -.12 + .46 * sin(.42 * wind) - .24 * sin(.91 * wind) + reply * .15,
      wind, turbulence: .08 + .085 * input + .055 * reply,
    }
  }
}

// A tile of smooth noise sampled at several scales forms the wispy edge.
function texture() {
  const grid = new Float32Array(4096)
  let seed = 451
  for (let i = 0; i < grid.length; i++) {
    seed = Math.imul(1664525, seed) + 1013904223 >>> 0
    grid[i] = seed / 2147483648 - 1
  }
  const at = (x,y) => grid[(y & 63) * 64 + (x & 63)]
  return (x,y) => {
    const i = Math.floor(x), j = Math.floor(y)
    const u = ease(x-i), v = ease(y-j)
    return (1-v)*((1-u)*at(i,j)+u*at(i+1,j)) + v*((1-u)*at(i,j+1)+u*at(i+1,j+1))
  }
}

export function paint(pixels, size, state, noise) {
  const {angle, height, wind, turbulence} = state
  const c = cos(angle), s = sin(angle)
  for (let row = 0, n = 0; row < size; row++) {
    const y = (2*row+1)/size-1
    for (let col = 0; col < size; col++, n += 4) {
      const x = (2*col+1)/size-1
      const u = x*c + y*s, v = y*c - x*s
      const a = u + wind*.25, b = v - wind*.11
      const edge = v - height + .11*sin(4*u+wind) + turbulence * (
        noise(a*3,b*2) + .48*noise(a*8,b*6) + .26*noise(a*17,b*13) + .16*noise(a*39,b*34))
      const white = ease(clamp(.52 + edge*1.85))
      const haze = ease(clamp(1 - Math.abs(edge)*1.95))
      const light = clamp((v+1)*.55)
      pixels[n] = 37 + light*43 + white*(154-light*36) + haze*37
      pixels[n+1] = 81 + light*59 + white*(125-light*50) + haze*30
      pixels[n+2] = 219 + light*22 + white*(34-light*19) + haze*12
      pixels[n+3] = 255
    }
  }
}

export function installCloud(host, rate = driftRate) {
  const root = host.document.documentElement
  let canvas, id, last, motion
  const noise = texture()
  function start() {
    canvas = host.document.createElement("canvas")
    canvas.id = "voice-cloud"
    const size = canvas.width = canvas.height = 112
    host.document.body.append(canvas)
    const context = canvas.getContext("2d")
    const image = context.createImageData(size,size)
    motion = cloudMotion(rate)
    last = 0
    function draw(now) {
      const still = host.getComputedStyle(canvas).getPropertyValue("--still").trim() === "1"
      if (!still && last && now-last < 30) { id = host.requestAnimationFrame(draw); return }
      const dt = last ? Math.min(.065,(now-last)/1000) : 0
      last = now
      const playing = root.dataset.speaking === "true"
      const level = host.voiceReplyLevel?.(now) ?? .55
      const state = motion(dt, Number(root.style.getPropertyValue("--level")), playing, level)
      paint(image.data,size,state,noise)
      context.putImageData(image,0,0)
      canvas.style.transform = `scale(${still ? 90/99 : state.scale})`
      if (!still) id = host.requestAnimationFrame(draw)
    }
    id = host.requestAnimationFrame(draw)
  }
  return phase => {
    root.dataset.phase = phase
    if (phase === "live") { if (!canvas) start(); return }
    if (canvas) {
      host.cancelAnimationFrame(id)
      canvas.remove()
      canvas = undefined
    }
  }
}
