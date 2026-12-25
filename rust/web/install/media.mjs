// One instance per user gesture. The Rust encoder consumes mono Float32 blocks.
export function media(failed, host = globalThis) {
  const context = new host.AudioContext()
  let closed = false, requested = false, stream, input, player
  const listeners = new AbortController()
  const options = { signal: listeners.signal }
  function close() {
    if (closed) return
    closed = true
    listeners.abort()
    stream?.getTracks().forEach(track => track.stop())
    input?.port.close()
    input?.disconnect()
    if (player?.started) player.source.stop()
    void context.close().catch(() => {})
  }
  function lost(reason) {
    if (closed) return
    close()
    failed(reason)
  }
  host.addEventListener("pagehide", () => lost("Page closed"), options)
  host.addEventListener("offline", () => lost("Disconnected"), options)
  host.document.addEventListener("visibilitychange", () => {
    if (host.document.hidden) lost("Voice suspended")
  }, options)
  context.addEventListener("statechange", () => {
    if (context.state !== "running") lost("Audio interrupted")
  }, options)
  return {
    close,
    mute(value) {
      const track = stream?.getAudioTracks()[0]
      if (closed || track?.readyState !== "live") return false
      track.enabled = !value
      return track.enabled === !value
    },
    async start(feed) {
      if (closed || requested) throw Error("Capture unavailable")
      requested = true
      try {
        await context.resume()
        if (closed || context.state !== "running") throw Error("Audio unavailable")
        const tracks = await host.navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true }, video: false,
        })
        if (closed) {
          tracks.getTracks().forEach(track => track.stop())
          return false
        }
        stream = tracks
        const track = tracks.getAudioTracks()[0]
        if (track?.readyState !== "live") throw Error("No microphone")
        track.addEventListener("ended", () => lost("Microphone disconnected"), options)
        await context.audioWorklet.addModule(new URL("./input.js", import.meta.url))
        if (closed) return false
        input = new host.AudioWorkletNode(context, "voice-input", { numberOfOutputs: 0 })
        input.onprocessorerror = () => lost("Microphone interrupted")
        input.port.onmessage = ({ data }) => {
          if (closed) return
          if (!(data instanceof Float32Array)) return lost("Audio queue full")
          try {
            if (!feed(data, context.sampleRate)) return lost("Audio input rejected")
            input.port.postMessage(true)
          } catch { lost("Audio input interrupted") }
        }
        context.createMediaStreamSource(stream).connect(input)
        return true
      } catch (error) {
        lost(error.name === "NotAllowedError" ? "Microphone permission denied" : "Audio unavailable")
        return false
      }
    },
    async play(wav) {
      if (closed || player || !(wav instanceof Uint8Array) || !wav.length || wav.length > 8_388_608)
        throw Error("Playback unavailable")
      const source = context.createBufferSource()
      player = { source, started: false }
      try {
        await context.resume()
        if (closed || context.state !== "running") throw Error("Playback blocked")
        source.buffer = await context.decodeAudioData(wav.slice().buffer)
        if (closed) return false
        source.connect(context.destination)
        return await new Promise(resolve => {
          source.start()
          player.started = true
          const aborted = () => resolve(false)
          source.onended = () => {
            listeners.signal.removeEventListener("abort", aborted)
            resolve(!closed)
          }
          listeners.signal.addEventListener("abort", aborted, { once: true })
        })
      } finally {
        source.disconnect()
        player = undefined
      }
    },
  }
}
