// Embedded only in the generated document. No server secrets or chat IDs here.
export function connectPanel(host) {
  let sounds = false, cue, intent = 0, liveRequested = false, ended = false
  function silence() {
    cue?.()
    cue = undefined
  }
  host.addEventListener("pagehide", () => { ++intent; liveRequested = false; silence() })
  // Play outside the capture interval. No downloaded samples or speech engine.
  async function chime(start) {
    silence()
    if (!sounds || !host.AudioContext) return
    let audio, gain
    function disconnect() {
      try { gain?.disconnect() } catch {}
      gain = undefined
    }
    try {
      audio = new host.AudioContext()
      const oscillator = audio.createOscillator()
      gain = audio.createGain()
      const t = audio.currentTime
      oscillator.frequency.setValueAtTime(start ? 440 : 660, t)
      oscillator.frequency.exponentialRampToValueAtTime(start ? 660 : 440, t + .105)
      gain.gain.setValueAtTime(0, t)
      gain.gain.linearRampToValueAtTime(.045, t + .018)
      gain.gain.linearRampToValueAtTime(0, t + .12)
      oscillator.connect(gain)
      gain.connect(audio.destination)
      await new Promise(resolve => {
        const finish = () => {
          clearTimeout(timer)
          if (cue === finish) cue = undefined
          // Detach synchronously: a manual start can supersede this cue
          // in the same event, before AudioContext.close() settles.
          disconnect()
          resolve()
        }
        const timer = setTimeout(finish, 180)
        cue = finish
        oscillator.onended = finish
        oscillator.start(t)
        oscillator.stop(t + .125)
      })
    } catch { /* A missing output device must not prevent dictation. */ }
    finally {
      disconnect()
      // A driver may never settle close(). The disconnected oscillator
      // cannot reach the output, so do not hold up the microphone.
      try { void Promise.resolve(audio?.close()).catch(() => {}) } catch {}
    }
  }
  const pending = new Map()
  let levels = [], started = 0, elapsed = 0
  host.voiceReplyLevel = now => levels[Math.floor((elapsed + Math.max(0, now-started))/50)] ?? .55
  let next = 0
  host.addEventListener("opencode:message", event => {
    const value = event.detail
    if (value?.v === 1 && value.control === "ready" && host.voiceDraftAction) {
      if (value.probeLive && host.wasmBindings?.liveAvailable)
        send("capabilities").then(result => { if (result.live) host.wasmBindings.liveAvailable() }).catch(() => {})
      host.opencode.postMessage({v:1,op:"phase",phase:host.document.documentElement.dataset.phase || "idle"})
      return
    }
    // The window records through the local helper and only asks for the orb.
    if (value?.v === 1 && value.control === "show") {
      const root = host.document.documentElement
      if (value.phase === "opening") {
        root.dataset.speaking = "false"
        levels = []
        elapsed = 0
      }
      if (value.phase !== "live" || value.muted) root.style.removeProperty("--level")
      host.voiceShow?.(value.phase)
      return
    }
    if (value?.v === 1 && typeof value.level === "number") {
      host.document.documentElement.style.setProperty("--level", String(Math.min(1, value.level * 9)))
      return
    }
    if (value?.v === 1 && ["start","end"].includes(value.cue)) {
      sounds = value.sounds === true
      void chime(value.cue === "start")
      return
    }
    if (value?.v === 1 && typeof value.sounds === "boolean") {
      sounds = value.sounds
      if (!sounds) silence()
    }
    if (value?.v === 1 && value.control === "live") {
      if (liveRequested || host.document.visibilityState !== "visible") return
      ended = false
      liveRequested = true
      const token = ++intent
      void chime(true).then(async () => {
        if (token === intent && host.document.visibilityState === "visible")
          await host.voiceDraftAction?.("live")
        if (token === intent) liveRequested = false
      })
      return
    }
    if (value?.v === 1 && value.control === "end-live") {
      if (ended) return
      ended = true
      ++intent
      liveRequested = false
      silence()
      void host.voiceDraftAction?.("end-live")
      void chime(false)
      return
    }
    if (value?.v === 1 && value.control === "return") {
      host.focus()
      return
    }
    if (value?.v === 1 && ["mute","unmute"].includes(value.control)) {
      host.voiceDraftAction(value.control).then(ok => {
        if (ok) host.opencode.postMessage({v:1, op:"phase", phase:"live", muted:value.control === "mute"})
      })
      return
    }
    if (value?.v === 1 && typeof value.speaking === "boolean") {
      const now = host.performance?.now() ?? 0
      if (Array.isArray(value.levels)) {
        levels = value.levels
        started = now
        elapsed = 0
      } else if (host.document.documentElement.dataset.speaking !== String(value.speaking)) {
        if (value.speaking) started = now
        else elapsed += now - started
      }
      host.document.documentElement.dataset.speaking = String(value.speaking)
      return
    }
    if (value?.v === 1 && ["start","finish"].includes(value.control)) {
      ++intent
      liveRequested = false
      silence()
      if (host.document.visibilityState === "visible") host.voiceDraftAction?.(value.control)
      return
    }
    if (value?.v !== 1 || !pending.has(value.id)) return
    const item = pending.get(value.id)
    pending.delete(value.id)
    clearTimeout(item.timer)
    if (value.ok === true) item.resolve(value)
    else item.reject(Error("Desktop dictation unavailable"))
  })
  function send(op, packet, nextPacket) {
    return new Promise((resolve, reject) => {
      const id = ++next
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(Error("Desktop Voice timed out"))
      }, op === "finish" ? 185000 : 35000)
      pending.set(id, { resolve, reject, timer })
      // One string crosses the Desktop VM instead of thousands of JSON numbers.
      try { host.opencode.postMessage({ v: 1, id, op,
        ...(packet ? { packet: btoa(String.fromCharCode(...packet)) } : {}),
        ...(nextPacket ? { nextPacket: btoa(String.fromCharCode(...nextPacket)) } : {}),
      }) }
      catch (error) { clearTimeout(timer); pending.delete(id); reject(error) }
    })
  }
  if (host.wasmBindings?.liveAvailable)
    send("capabilities").then(result => { if (result.live) host.wasmBindings.liveAvailable() }).catch(() => {})
  return async (signal, live = false) => {
    signal.throwIfAborted()
    if (live) {
      const root = host.document.documentElement
      root.dataset.speaking = "false"
      levels = []
      elapsed = 0
      root.style.removeProperty("--level")
    }
    let cancelled
    const cancel = () => cancelled ??= send("cancel")
    const lost = () => { void cancel().catch(() => {}) }
    signal.addEventListener("abort", lost, { once: true })
    try {
      const { run, turn } = await send(live ? "live" : "start")
      signal.throwIfAborted()
      return {
        run, turn, cancel, desktop: true,
        pause() {
          host.document.documentElement.style.removeProperty("--level")
          return send("mute")
        },
        keepMuted: () => send("muted-ping"),
        resume: () => send("unmute"),
        push: (first, nextPacket) => {
          if (live) {
            const packet = nextPacket || first
            const pcm = new DataView(packet.buffer, packet.byteOffset, packet.byteLength)
            let energy = 0
            for (let i = 27; i + 1 < pcm.byteLength; i += 2) energy += (pcm.getInt16(i,true) / 32768) ** 2
            const rms = Math.sqrt(energy / Math.max(1, (pcm.byteLength - 27) / 2))
            host.document.documentElement.style.setProperty("--level", String(Math.min(1, rms * 9)))
          }
          return send("frame", first, nextPacket)
        },
        async finish() {
          const result = await send("finish")
          signal.removeEventListener("abort", lost)
          if (typeof result.text !== "string") throw Error("No draft")
          return result.text
        },
      }
    } catch (error) { lost(); throw error }
  }
}
