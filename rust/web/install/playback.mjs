import { media } from "./media.mjs"

export function bindPreview(base, report, host = globalThis) {
  if (base.protocol !== "https:" || base.pathname !== "/api/voice/") throw Error("Invalid preview mount")
  let current
  return async voice => {
    if (current) {
      const old = current
      current = undefined
      await old.stop()
      report("idle")
      return
    }
    if (!/^[a-z][a-z0-9_-]{0,47}$/.test(voice)) return
    const abort = new AbortController()
    async function* events() {
      const response = await host.fetch(new URL("preview/" + voice, base), {
        method: "POST", mode: "same-origin", credentials: "same-origin",
        cache: "no-store", redirect: "error", referrerPolicy: "no-referrer",
        signal: AbortSignal.any([abort.signal, AbortSignal.timeout(65000)]),
      })
      if (!response.ok) throw Error("Preview unavailable")
      const blocks = await response.json()
      if (!Array.isArray(blocks) || blocks.length > 32) throw Error("Invalid preview")
      yield* blocks
    }
    let player
    try {
      player = playback({ events: events(), cancel: () => abort.abort(), played() {} }, host)
      current = player
      report("preview")
      await player.run()
      if (current === player) report("idle")
    } catch {
      if (current === player) report("preview-error")
    } finally {
      if (current === player) current = undefined
    }
  }
}

// Consume a private pull stream. The next chunk cannot be requested
// until the browser has finished playing and acknowledged this one.
export function playback(channel, host = globalThis) {
  const device = media(stop, host)
  let stopped = false, started = false, teardown
  function stop() {
    if (!stopped) {
      stopped = true
      device.close()
      teardown = Promise.resolve().then(() => channel.cancel())
      teardown.catch(() => {})
    }
    return teardown
  }
  return {
    stop,
    async run() {
      if (started || stopped) throw Error("Playback unavailable")
      started = true
      let index = 0, offset = 0, part, seconds
      const blocks = []
      try {
        for await (const event of channel.events) {
          if (stopped) return false
          if (event.event !== "audio" || event.chunk !== index || event.offset !== offset ||
              typeof event.last !== "boolean" || typeof event.wav !== "string" ||
              !event.wav.length || event.wav.length > 32768 ||
              !Number.isFinite(event.seconds) || event.seconds <= 0 || event.seconds > 300 ||
              !(event.part === null || (Number.isSafeInteger(event.part) && event.part >= 0)))
            throw Error("Invalid speech sequence")
          if (!offset) {
            part = event.part
            seconds = event.seconds
          }
          const block = atob(event.wav)
          if (part !== event.part || seconds !== event.seconds || !block.length ||
              (!event.last && block.length !== 24576) || offset + block.length > 8388608)
            throw Error("Invalid speech block")
          blocks.push(Uint8Array.from(block, char => char.charCodeAt(0)))
          offset += block.length
          if (!event.last) continue
          const wav = new Uint8Array(offset)
          let position = 0
          for (const bytes of blocks) {
            wav.set(bytes, position)
            position += bytes.length
          }
          blocks.length = 0
          offset = 0
          if (!await device.play(wav) || stopped) return false
          await channel.played(index++, part)
        }
        if (stopped) return false
        if (offset || !index) throw Error("Incomplete speech")
        return true
      } catch (error) {
        await stop()
        throw error
      } finally {
        stopped = true
        device.close()
      }
    },
  }
}
