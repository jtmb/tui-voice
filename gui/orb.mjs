// The packager supplies a display-only Rust module to both documents.
export function renderer(module) {
  function cloudMotion(rate = NaN) {
    const rust = new WebAssembly.Instance(module).exports
    return (dt, mic, playing, level, pixels) => {
      const scale = rust.step(dt, mic, Number(playing), level, rate)
      if (pixels) {
        const offset = rust.paint()
        pixels.set(new Uint8Array(rust.memory.buffer, offset, pixels.length))
      }
      return {scale, wind: rust.wind(), height: rust.height(), turbulence: rust.turbulence()}
    }
  }
  function installCloud(host, rate) {
    const root = host.document.documentElement
    let canvas, id
    function start() {
      const motion = cloudMotion(rate)
      canvas = host.document.createElement("canvas")
      canvas.id = "voice-cloud"
      const size = canvas.width = canvas.height = 112
      host.document.body.append(canvas)
      const context = canvas.getContext("2d")
      const image = context.createImageData(size, size)
      let last = 0
      function draw(now) {
        const still = host.getComputedStyle(canvas).getPropertyValue("--still").trim() === "1"
        if (still || !last || now-last >= 30) {
          const dt = last ? (now-last)/1000 : 0
          last = now
          const state = motion(dt, Number(root.style.getPropertyValue("--level")),
            root.dataset.speaking === "true", host.voiceReplyLevel?.(now) ?? .55, image.data)
          context.putImageData(image, 0, 0)
          canvas.style.transform = `scale(${still ? 90/99 : state.scale})`
        }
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
  return {cloudMotion, installCloud}
}
