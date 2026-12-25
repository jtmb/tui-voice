import { capture } from "./capture.mjs"

// Native pairing owns the private channel. No fallback to a different host.
export function bindDraft(wasm, connect, host = globalThis) {
  let active
  const report = (phase, text = "") => wasm.draftState(phase, text)
  function stop() {
    const old = active
    active = undefined
    clearTimeout(old?.heartbeat)
    old?.abort.abort()
    void old?.mic?.cancel().catch(() => {})
    report("idle")
  }
  host.addEventListener("pagehide", stop)
  report("idle")
  function keepMuted(session) {
    session.heartbeat = setTimeout(async () => {
      if (active !== session || !session.muted || session.changing) return
      try {
        session.ping = session.link.keepMuted()
        await session.ping
        if (active === session && session.muted && !session.changing) keepMuted(session)
      } catch {
        if (active === session) { stop(); report("live-stopped") }
      }
    }, 4000)
  }
  function microphone(session, ids) {
    const {link,live} = session
    return capture(wasm.VoiceEncoder, {
      run: BigInt(ids.run), turn: BigInt(ids.turn),
      desktop: link.desktop === true,
      push: (...packets) => link.push(...packets),
      async finish() { session.text = await link.finish() },
      async cancel(reason) {
        if (active === session) {
          active = undefined
          clearTimeout(session.heartbeat)
          const phase = live ? "live-stopped" : "error"
          if (link.desktop) {
            const issue = reason === "Microphone permission denied" ? "permission"
              : reason === "Disconnected" ? "offline"
              : reason === "Voice link failed" ? "service" : "device"
            wasm.draftState(phase, "", issue)
          } else report(phase)
        }
        await link.cancel()
      },
    }, host)
  }
  return async function action(command) {
    if (command === "mute" || command === "unmute") {
      const session = active
      if (!session?.live || !session.recording || session.changing) return false
      const mute = command === "mute"
      if (!session.link.desktop) return session.mic.mute(mute)
      if (!!session.muted === mute) return false
      session.changing = true
      try {
        if (mute) {
          await session.mic.pause()
          if (active !== session) return false
          await session.link.pause()
          if (active !== session) return false
          session.muted = true
          keepMuted(session)
        } else {
          clearTimeout(session.heartbeat)
          await session.ping
          if (active !== session) return false
          const ids = await session.link.resume()
          if (active !== session) return false
          session.mic = microphone(session, ids)
          if (!await session.mic.start() || active !== session) return false
          session.muted = false
        }
        return true
      } catch {
        if (active === session) { stop(); report("live-stopped") }
        return false
      } finally { session.changing = false }
    }
    if (command === "end-live") {
      if (active?.live) stop()
      return
    }
    if (command === "cancel") return stop()
    if (command === "finish" && active?.recording && !active.live) {
      const session = active
      session.recording = false
      report("finishing")
      try {
        await session.mic.finish()
        if (active === session) {
          active = undefined
          report("idle", session.text)
        }
      } catch { if (active === session) { stop(); report("error") } }
      return
    }
    const live = command === "live"
    if ((!live && command !== "start") || active) return
    const session = { abort: new AbortController(), text: "", live }
    active = session
    report("opening")
    try {
      const link = await connect(session.abort.signal, live)
      if (active !== session) return await link.cancel()
      session.link = link
      session.mic = microphone(session, link)
      if (await session.mic.start() && active === session) {
        session.recording = true
        report(live ? "live" : "recording")
      }
    } catch { if (active === session) { stop(); report(live ? "live-stopped" : "error") } }
  }
}
