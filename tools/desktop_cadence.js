// Disposable Desktop document only. Measure completed canvas writes, not
// requestAnimationFrame callbacks (the renderer intentionally skips some).
;(() => {
  const proto = CanvasRenderingContext2D.prototype
  const original = proto.putImageData
  const gaps = []
  let first, previous, speech, speakingFrames = 0
  proto.putImageData = function (...args) {
    const result = original.apply(this, args)
    if (this.canvas.id !== "voice-cloud") return result
    const now = performance.now()
    if (first === undefined) first = now
    if (previous !== undefined) gaps.push(now - previous)
    previous = now
    if (document.documentElement.dataset.speaking === "true") {
      speech ??= now
      speakingFrames++
    } else if (speech !== undefined && gaps.length) {
      proto.putImageData = original
      gaps.sort((a,b)=>a-b)
      const epoch = t => Math.round(performance.timeOrigin + t)
      window.opencode.postMessage({v:1, op:"fixtureCadence", sample:{
        first:epoch(first), speech:epoch(speech), resumed:epoch(now),
        frames:gaps.length+1, speakingFrames,
        median:gaps[Math.floor(gaps.length*.5)],
        p95:gaps[Math.floor(gaps.length*.95)], max:gaps.at(-1),
      }})
    }
    if (gaps.length >= 1800) proto.putImageData = original
    return result
  }
})()
