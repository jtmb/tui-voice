import { randomUUID } from "node:crypto"
import type { nativeDraft } from "./native_draft.ts"
import type { voicePreview } from "./voice_preview.ts"
import { validIdleMinutes, type voiceWorkers } from "./voice_workers.ts"
import { speechText, type LiveDependencies } from "../live_controller.ts"
import { LiveAdapterError } from "../opencode_live.ts"

const clusters = new Intl.Segmenter(undefined, { granularity: "grapheme" })

/** The newest whole words that fit beside the Live orb. */
export function spokenTail(text: string, limit = 180) {
  const clean = text.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g, " ").trim()
  if (clean.length <= limit) return clean
  // Whole characters first, then whole words where the language has spaces.
  const cut = clean.length - limit
  const start = Array.from(clusters.segment(clean), part => part.index).find(at => at >= cut) ?? cut
  const tail = clean.slice(start)
  const space = clean[start - 1] === " " ? -1 : tail.indexOf(" ")
  return "\u2026" + tail.slice(space + 1).trimStart()
}

// Called only after the native listener authorizes the Desktop request.
// The private run handle stays in the window half, never in the embed.
export function desktopChannel(origin: string, drafts: ReturnType<typeof nativeDraft>,
  speech?: ReturnType<typeof voicePreview>,
  bindLive?: (session: string, directory: string, signal: AbortSignal, model: unknown) =>
    LiveDependencies | undefined | Promise<LiveDependencies | undefined>,
  boundary?: (prefix: string) => number,
  workers?: ReturnType<typeof voiceWorkers>) {
  let lifetime: AbortController | undefined
  type Recovery = {words: {turn:number; text:string}[]; checkChat:boolean; reason?:string}
  // One short line for the window. The first problem is the cause; later
  // ones come from closing down.
  const words = (error: unknown) => Array.from(String((error as Error)?.message ?? "").replace(/\s+/g, " ").trim())
    .slice(0, 240).join("") || undefined
  let owner: { key: string; link: ReturnType<typeof drafts.connect>; interrupted: boolean; live: boolean; muted: boolean; recovery: Recovery
    /** What the window may show while the person speaks. `seen` counts changes. */
    said: { seen: number; words: string; sending: boolean } } | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let busy = false, disposed = false
  let reloads = 0
  let draining: Promise<void> | undefined
  // Join a close already in progress. Keep only failed jobs for the
  // next reload, without restoring the old request keys.
  const unfinished = new Map<() => Promise<unknown>, Promise<void> | undefined>()
  function cleanup(job: () => Promise<unknown>) {
    const pending = unfinished.get(job)
    if (pending) return pending
    const work = Promise.resolve().then(job).then(
      () => { unfinished.delete(job) },
      error => { unfinished.set(job, undefined); throw error },
    )
    unfinished.set(job, work)
    return work
  }
  let reader: string | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  const spoken = new Set<string>()
  async function release() {
    clearTimeout(expiry)
    const key = reader
    reader = undefined
    if (key && speech) await cleanup(() => speech.revoke(key))
  }
  function renew() {
    clearTimeout(expiry)
    expiry = setTimeout(() => { void release().catch(() => {}) }, 6000)
    expiry.unref()
  }
  const reply = (status: number, data = {}) =>
    Response.json(data, { status, headers: { "Cache-Control": "no-store" } })
  async function stop() {
    lifetime?.abort()
    lifetime = undefined
    clearTimeout(timer)
    const previous = owner
    owner = undefined
    if (previous) await cleanup(() => previous.link.cancel())
  }
  async function drain() {
    const retries = Array.from(unfinished.keys(), cleanup)
    const results = await Promise.allSettled([...retries, stop(), release()])
    for (const result of results) if (result.status === "rejected") throw result.reason
  }
  function arm(ms: number) {
    clearTimeout(timer)
    timer = setTimeout(() => { void stop().catch(() => {}) }, ms)
    timer.unref()
  }
  return {
    async suspend() {
      reloads++
      try {
        draining ??= drain()
        await draining
      } catch (error) {
        if (--reloads === 0) draining = undefined
        throw error
      }
      return () => { if (--reloads === 0) draining = undefined }
    },
    async close() { disposed = true; await (draining ?? drain()) },
    async handle(body: AsyncIterable<Uint8Array>, bindLiveOverride?: typeof bindLive) {
      const activeBindLive = bindLiveOverride ?? bindLive
      let input
      try {
        const bytes = Buffer.alloc(16384)
        let n = 0
        for await (const block of body) {
          if (block.length > bytes.length - n) return reply(413)
          bytes.set(block, n)
          n += block.length
        }
        input = JSON.parse(bytes.toString("utf8", 0, n))
      } catch { return reply(400) }
      if (disposed || !input || typeof input !== "object") return reply(400)
      if (reloads || Array.from(unfinished.values()).includes(undefined)) return reply(503)
      // Only the authenticated window endpoint accepts a phrase. Never
      // bind this operation to the paired browser's fixed preview route.
      if (input.op === "clones" || input.op === "remove-clone") {
        if (!speech) return reply(503)
        const remove = input.op === "remove-clone"
        if (remove && (typeof input.id !== "string" || input.confirm !== true)) return reply(400)
        if (remove && reader) return reply(409)
        try { return reply(200, await speech.library(remove ? input.id : undefined)) }
        catch { return reply(503) }
      }
      if (input.op === "set-idle") {
        if (!workers) return reply(503)
        if (!validIdleMinutes(input.minutes)) return reply(400)
        try { return reply(200, await workers.setIdle(input.minutes)) }
        catch { return reply(503) }
      }
      if (input.op === "unload") {
        if (!workers) return reply(503)
        // Never unload under a live microphone, reply or preview. The user
        // ends those first; an idle models check is free either way.
        if (owner || reader || busy) return reply(200, { ok: false, error: "busy" })
        try { return reply(200, await workers.unload()) }
        catch { return reply(503) }
      }
      if (input.op === "claim" && speech) {
        const id = input.message
        if (id !== undefined && (typeof id !== "string" || !id || id.length > 256)) return reply(400)
        if (reader || (id && spoken.has(id))) return reply(409)
        reader = randomUUID()
        if (id) {
          spoken.add(id)
          if (spoken.size > 512) spoken.delete(spoken.values().next().value!)
        }
        renew()
        return reply(200, { key: reader })
      }
      if (input.op === "renew" || input.op === "release") {
        if (!reader || reader !== input.key) return reply(403)
        if (input.op === "release") await release()
        else renew()
        return reply(200)
      }
      if (input.op === "chunk") {
        if (!reader || reader !== input.key) return reply(403)
        if (!boundary) return reply(503)
        if (typeof input.text !== "string" || !input.text.length || input.text.length > 120) return reply(400)
        return reply(200, { length: boundary(input.text) })
      }
      if (input.op === "speak" && speech) {
        if (typeof input.voice !== "string" || typeof input.text !== "string" ||
            !input.text.trim() || input.text.length > 120 || input.text.includes("\0")) return reply(400)
        if (!reader || reader !== input.key) return reply(403)
        const peer = { origin, principal: reader }
        return speech.sample(input.voice, peer, () => reader === peer.principal ? peer : undefined, input.text)
      }
      if (input.op === "capabilities") return reply(200, { live: !!activeBindLive })
      if (input.op === "start" || input.op === "live") {
        if (input.capture !== undefined && input.capture !== "helper") return reply(400)
        if (owner || busy) return reply(409)
        const key = randomUUID()
        busy = true
        const run = lifetime = new AbortController()
        try {
          const live = input.op === "live" && typeof input.session === "string" &&
            typeof input.directory === "string" ? await activeBindLive?.(input.session, input.directory, run.signal, input.model) : undefined
          if (disposed || run.signal.aborted) return reply(409)
          if (input.op === "live" && !live) return reply(403)
          const recovery: Recovery = {words:[], checkChat:false}
          const said = {seen:0, words:"", sending:false}
          const link = drafts.connect(() => disposed ? undefined : { principal: key, origin },
            run.signal, live && { ...live,
            onView(text, status) {
              said.words = spokenTail(text)
              said.sending = status !== "saying"
              said.seen++
              live.onView?.(text, status)
            },
            onUnsent(text, turn = Number.MAX_SAFE_INTEGER) {
              recovery.words.push({turn,text})
              live.onUnsent?.(text,turn)
            },
            onError(error) { recovery.checkChat = true; recovery.reason ??= words(error); live.onError?.(error) },
            onCleanupError(error) { recovery.checkChat = true; recovery.reason ??= words(error); live.onCleanupError?.(error) },
            stopSpeech() {
              if (owner?.key === key) owner.interrupted = true
              live.stopSpeech()
            } }, input.capture)
          owner = { key, link, interrupted: false, live: !!live, muted:false, recovery, said }
          arm(30000)
          return reply(200, { key, run: link.run, turn: link.turn })
        } catch (error) {
          // A plain error may carry internals, so it gets a plain sentence.
          return reply(409, error instanceof LiveAdapterError ? { code: error.code, reason: words(error) }
            : { reason: input.op === "live" ? "OpenCode did not answer in time, so Live did not start. Try again."
              : "The speech helper did not start. Try again, or check Voice settings." })
        }
        finally {
          busy = false
          if (!owner) run.abort()
        }
      }
      if (!owner || input.key !== owner.key) return reply(403)
      if (input.op === "summary") {
        if (!owner.live) return reply(403)
        if (typeof input.text !== "string" || typeof input.final !== "boolean") return reply(400)
        return reply(200,{text:speechText(input.text,input.final)})
      }
      if (input.op === "cancel") {
        const {recovery} = owner
        await stop()
        return reply(200, {
          ...(recovery.words.length ? {unsent:recovery.words.sort((a,b)=>a.turn-b.turn).map(item=>item.text).join(" ")} : {}),
          ...(recovery.checkChat ? {checkChat:true, ...(recovery.reason ? {reason:recovery.reason} : {})} : {}),
        })
      }
      // The window polls a helper-owned capture: is it listening, how loud is
      // it, did it stop. Each poll also proves the window is still there.
      if (input.op === "listen") {
        const current = owner
        // Only a change since the window's last answer carries words.
        const heard = () => {
          const {seen, words, sending} = current.said
          return seen === (input.seen ?? 0) ? {} : {seen, words, ...(sending ? {sending:true} : {})}
        }
        if (current.recovery.checkChat) return reply(200, {checkChat:true,
          ...(current.recovery.reason ? {reason:current.recovery.reason} : {})})
        if (current.muted) {
          if (busy) return reply(200, {muted:true, ...heard()})
          try { current.link.keepPaused() } catch { return reply(409) }
          arm(15000)
          return reply(200, {muted:true, ...heard()})
        }
        let state
        try { state = current.link.status() } catch { return reply(409) }
        if (!current.live && (state.words ?? "") !== current.said.words) {
          current.said.words = state.words ?? ""
          current.said.seen++
        }
        // Keep the owner: the window's cancel still collects unsent words.
        if (state.ended) return reply(200, {ended:true, issue:state.issue ?? "service", ...heard()})
        if (!busy) arm(15000)
        const interrupt = current.interrupted
        current.interrupted = false
        return reply(200, {listening:state.listening, level:state.level, ...(interrupt ? {interrupt:true} : {}), ...heard()})
      }
      if (busy) return reply(409)
      const current = owner
      if (current.recovery.checkChat) return reply(200,{checkChat:true})
      busy = true
      try {
        if (input.op === "mute" || input.op === "unmute" || input.op === "muted-ping") {
          if (!current.live || current.muted === (input.op === "mute")) return reply(409)
          let result = {}
          if (input.op === "mute") {
            await current.link.pause()
            if (current !== owner) return reply(409)
            current.muted = true
            current.interrupted = false
          } else if (input.op === "unmute") {
            result = current.link.resume()
            current.muted = false
          } else current.link.keepPaused()
          arm(current.muted ? 15000 : 30000)
          return reply(200,result)
        }
        if (input.op === "frame") {
          if (current.muted) return reply(409)
          const packets = []
          for (const p of input.nextPacket === undefined ? [input.packet] : [input.packet, input.nextPacket]) {
            if (typeof p !== "string" || p.length < 40 || p.length > 4304) return reply(400)
            const packet = Buffer.from(p, "base64")
            if (packet.length < 29 || packet.length > 3227 || packet.toString("base64") !== p)
              return reply(400)
            packets.push(packet)
          }
          for (const packet of packets) {
            await current.link.push(packet)
            if (current !== owner) return reply(409)
          }
          arm(15000)
          if (current.interrupted) {
            current.interrupted = false
            return reply(200, { interrupt: true })
          }
          return reply(200)
        }
        if (input.op !== "finish" || current.live) return reply(400)
        arm(175000)
        const text = await current.link.finish()
        if (owner !== current) return reply(409)
        clearTimeout(timer)
        owner = undefined
        return reply(200, current.link.retract ? { text, retract: true } : { text })
      } catch {
        await stop()
        return reply(409)
      } finally { busy = false }
    },
  }
}
