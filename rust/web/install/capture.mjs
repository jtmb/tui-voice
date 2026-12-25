import { media } from "./media.mjs"

// The caller supplies the generated WASM class and a private, already
// admitted channel. Never reconnect or replay frames after a failed write.
export function capture(VoiceEncoder, channel, host = globalThis) {
  let encoder, rate, ended = false, cancelled = false, pending = 0
  let writes = Promise.resolve()
  let waiting
  let teardown, finished = false, paused = false
  const device = media(cancel, host)
  function cancel(reason) {
    if (finished) return Promise.resolve()
    if (!cancelled) {
      cancelled = ended = true
      device.close()
      encoder?.free()
      encoder = undefined
      teardown = Promise.resolve().then(() => channel.cancel(reason))
      teardown.catch(() => {})
    }
    return teardown
  }
  function queue(packet) {
    if (!packet.length) return
    if (pending >= 10) throw Error("Voice link too slow")
    pending++
    // Coalesce only already-waiting Desktop packets. Never delay the
    // first packet, change its sequence, or increase the ten-frame bound.
    if (channel.desktop && waiting && waiting.length === 1) {
      waiting.push(packet)
      return
    }
    const batch = [packet]
    waiting = batch
    writes = writes.then(async () => {
      if (waiting === batch) waiting = undefined
      if (!cancelled && !paused) await channel.push(...batch)
      pending -= batch.length
    }).catch(() => { cancel("Voice link failed") })
  }
  return {
    async pause() {
      if (ended) throw Error("Capture already closed")
      paused = ended = true
      device.close()
      encoder?.free()
      encoder = undefined
      await writes
      if (cancelled) throw Error("Capture interrupted")
    },
    mute: value => !ended && device.mute(value),
    start() {
      return device.start((samples, hz) => {
        if (ended) return false
        if (!encoder) {
          rate = hz
          encoder = new VoiceEncoder(channel.run, channel.turn, hz)
          if (channel.desktop) encoder.desktop()
        }
        if (hz !== rate) return false
        for (let i = 0; i < samples.length; i += 320)
          queue(encoder.push(samples.subarray(i, i + 320)))
        return true
      })
    },
    cancel,
    async finish() {
      if (ended) throw Error("Capture already closed")
      ended = true
      device.close()
      try {
        const last = encoder
        encoder = undefined
        if (last) queue(last.finish())
        await writes
        if (cancelled) throw Error("Capture interrupted")
        await channel.finish()
        if (cancelled) throw Error("Capture interrupted")
        finished = true
      } catch (error) {
        await cancel()
        throw error
      }
    },
  }
}
