const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const release = require("./release")
const { composerControls, microphoneClock, dictationDraft, finalEdit } = require("./composer-controls")

// Native Embeds takes an RGBA byte string, not CSS var() or a theme name.
// Both windows must let the chat show through outside the circular canvas.
const transparentSurface = { red: 0, green: 0, blue: 0, alpha: 0 }
function embedColor({ red, green, blue, alpha }) {
  return "#" + [red, green, blue, alpha].map(channel => channel.toString(16).padStart(2, "0")).join("")
}
// Voice's own blue, the same in both themes. White on it passes 4.5:1.
const LIVE = { blue: "#2973DA", hover: "#3F84E4", press: "#1F5FB8", ink: "#FFFFFF", quiet: "#FFFFFF80" }
const orbBackground = embedColor(transparentSurface)

// The speech helper sends a single WAV in independently encoded blocks.
function decodeClip(events) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
  if (!Array.isArray(events) || !events.length || events.length > 32) throw Error("No audio")
  let size = 0
  events.forEach((e, i) => {
    if (e.offset !== size || e.last !== (i === events.length - 1) ||
        typeof e.wav !== "string" || e.wav.length > 32768 || e.wav.length % 4) throw Error("Invalid audio")
    size += e.wav.length / 4 * 3 - (e.wav.endsWith("==") ? 2 : e.wav.endsWith("=") ? 1 : 0)
  })
  const bytes = new Uint8Array(size)
  let pos = 0
  for (const event of events) {
    let bits = 0, count = 0
    for (let i = 0; i < event.wav.length; i++) {
      const c = event.wav[i]
      if (c === "=") break
      const n = alphabet.indexOf(c)
      if (n < 0) throw Error("Invalid audio")
      bits = (bits << 6) | n
      count += 6
      if (count >= 8) bytes[pos++] = bits >> (count -= 8)
    }
  }
  if (pos !== size || bytes[0] !== 82 || bytes[1] !== 73 || bytes[2] !== 70 || bytes[3] !== 70)
    throw Error("Invalid WAV")
  return bytes
}

// Reduce local mono PCM to one loudness value per 50 ms. Never send reply audio to the view.
function envelope(wav) {
  const u16 = i => wav[i] | wav[i+1] << 8
  const u32 = i => (u16(i) | u16(i+2) << 16) >>> 0
  if (wav.length < 44 || u16(20) !== 1 || u16(22) !== 1 || u16(34) !== 16) return []
  const stride = Math.round(u32(24) / 20) * 2
  if (stride < 400 || stride > 19200) return []
  for (let i = 12; i+8 <= wav.length;) {
    const size = u32(i+4)
    if (i+8+size > wav.length) break
    if (u32(i) === 0x61746164) {
      const levels = []
      for (let j = i+8; j < i+8+size && levels.length < 1200; j += stride) {
        let sum = 0, count = 0
        for (let k = j; k+1 < Math.min(j+stride,i+8+size); k += 16) {
          const sample = (u16(k) << 16 >> 16) / 32768
          sum += sample * sample
          count++
        }
        levels.push(Math.min(1, 9*Math.sqrt(sum/Math.max(1,count))))
      }
      return levels
    }
    i += 8 + size + (size & 1)
  }
  return []
}

module.exports = plugin.defineWindow(ctx => {
  const { Embeds, Layout, Server, Composer, Sessions } = ctx.services
  const entries = new Map()
  const pending = new Map()
  let retry = false
  let ending = 0
  let disposed = false
  let focused = true, floating = false
  const { Windows } = ctx.services
  const key = props => JSON.stringify([props.directory, props.sessionId, props.instance || ""])
  function routed(entry) {
    const chat = Sessions.Routed()
    return chat && chat.serverId === "local" && chat.id === entry.sessionId &&
      chat.directory === entry.directory && Server.IsLocal()
  }
  function ownerTab(entry) {
    try {
      const tabs = ctx.services.Tabs.List()
      if (Array.isArray(tabs)) return tabs.find(tab => tab.server === "local" &&
        tab.directory === entry.directory && tab.sessionId === entry.sessionId &&
        (entry.tabId ? tab.id === entry.tabId : tab.active))
    } catch { /* Without tab identity only the routed chat is eligible. */ }
  }
  function retained(entry) {
    if (!entry.live || !entry.tabId || !trusted(entry) || !ownerTab(entry)) return false
    const chat = Sessions.Routed()
    return chat?.serverId === "local" && chat.id !== entry.sessionId
  }
  function liveOwner() {
    return Array.from(entries.values()).find(entry => entry.live && (routed(entry) || retained(entry)))
  }
  function flush() {
    if (disposed || !pending.size) return
    const chat = Sessions.Routed()
    const item = chat && pending.get(chat.id)
    if (!item || !routed(item)) return
    const soon = settling()
    if (soon || !editable(item)) {
      if (!retry) {
        retry = true
        task.delay(soon ? 0.05 : 0.3, () => { retry = false; flush() })
      }
      return
    }
    const current = Composer.Text()
    writeDraft(current, item.edits.reduce((text, edit) => edit(text), current))
    pending.delete(chat.id)
  }
  // Desktop 2.6.3 Active() stays true behind Settings. Delivery() uses
  // the same editability guard as the deferred text operations.
  function editable(item) {
    return Server.IsLive() && Server.CanWrite() && Composer.Active() && Composer.Delivery() &&
      Composer.Directory() === item.directory && !Composer.Composing()
  }
  // The host applies an edit a moment later. A second one worked out before
  // that would write the same words twice.
  let unsettled
  function settling() {
    if (unsettled && (Composer.Text() !== unsettled.text || Date.now() - unsettled.at > 150)) unsettled = undefined
    return !!unsettled
  }
  function writeDraft(current, next) {
    if (next === current) return
    unsettled = { text: current, at: Date.now() }
    // Desktop 1.22 exposes sorted UTF-16 offsets, matching JS string indices.
    // Keep a mid-draft edit in place; an end caret follows the new words.
    const range = Composer.Selection?.()
    let same = 0
    while (same < current.length && same < next.length && current[same] === next[same]) same++
    if (/[\uD800-\uDBFF]/.test(next[same - 1] || "")) same--
    // Replace only what changed, so mentions and typed text stay as they are.
    if (Composer.InsertText && Composer.SetSelection && range && same < next.length) {
      Composer.SetSelection(same, current.length)
      Composer.InsertText(next.slice(same))
    } else Composer.SetText(next)
    if (range && Number.isInteger(range.start) && Number.isInteger(range.stop) &&
        range.start >= 0 && range.start <= range.stop && range.stop <= same &&
        range.start < current.length) Composer.SetSelection?.(range.start,range.stop)
  }
  // Words appear while the person speaks. A box that is hidden or busy gets
  // the newest words at the next poll, never a backlog.
  function showWords(entry) {
    if (!entry.draft || !entry.words || !routed(entry) || !editable(entry) || settling()) return
    const current = Composer.Text()
    entry.draft.seen(current)
    if (entry.words === entry.shown || pending.has(entry.sessionId)) return
    entry.shown = entry.words
    const next = entry.draft.edit(current, entry.words)
    if (next !== undefined) writeDraft(current, next)
  }
  Composer.TextChanged?.Connect(text => entries.forEach(entry => { if (routed(entry)) entry.draft?.seen(text) }))
  function appendDraft(entry, text, draft, retract) {
    if (disposed) return
    const edit = finalEdit(text.trim(), draft, retract)
    if (!edit) return
    const { sessionId, directory } = entry
    const item = pending.get(sessionId) || { sessionId, directory, edits: [] }
    if (item.directory !== directory) return
    item.edits.push(edit)
    pending.set(sessionId, item)
    flush()
  }
  if (Sessions.RoutedChanged) Sessions.RoutedChanged.Connect(() => task.defer(flush))
  const DESKTOP_RPC = "tui-voice.desktop"
  function rpcOutput(json) {
    return json && typeof json === "object" && Object.prototype.hasOwnProperty.call(json, "output")
      ? json.output : json
  }
  function parseRpcOutput(response) {
    let payload = rpcOutput(response.json)
    if (typeof payload === "string") payload = JSON.parse(payload)
    if (!payload || typeof payload !== "object") throw Error("Invalid RPC output")
    return payload
  }
  let desktopToken, desktopTokenPending, nativeTransport = false
  function desktopSecret() {
    if (desktopToken) return Promise.resolve(desktopToken)
    if (desktopTokenPending) return desktopTokenPending
    const pending = (async () => {
      try {
        const Http = ctx.services.Http
        if (!Server || typeof Server.RpcAsync !== "function" || !Http || typeof Http.FetchAsync !== "function")
          return undefined
        const response = await Server.RpcAsync(DESKTOP_RPC, "status", {}, { server: "local", timeout: 15 })
        if (!response || !response.ok) return undefined
        const status = parseRpcOutput(response)
        adopt(status)
        const port = status && Number(status.desktopPort)
        if (!Number.isInteger(port) || port < 1 || port > 65535) return undefined
        const answer = await Http.FetchAsync({ url: "http://127.0.0.1:" + port + "/voice-token",
          method: "GET", timeout: 5 })
        if (!answer || !answer.ok) return undefined
        let data = answer.json
        if (!data && typeof answer.text === "string") data = JSON.parse(answer.text)
        if (!data || typeof data.token !== "string" || !data.token) return undefined
        desktopToken = data.token
        return desktopToken
      } catch { return undefined }
      finally { desktopTokenPending = undefined }
    })()
    desktopTokenPending = pending
    return pending
  }
  async function rpcRequest(body, directory, refresh) {
    if (refresh) desktopToken = undefined
    const chat = Sessions.Routed()
    const target = directory || (chat && chat.serverId === "local" ? chat.directory : "")
    const options = { server: "local", timeout: body.op === "finish" ? 180 : 30 }
    if (target) options.directory = target
    const token = await desktopSecret()
    const input = { body: JSON.stringify(body) }
    if (token) input.token = token
    const response = await Server.RpcAsync(DESKTOP_RPC, "request", input, options)
    if (!response || !response.ok) return undefined
    const payload = parseRpcOutput(response)
    const status = Number(payload.status) || 503
    const bodyValue = payload.body && typeof payload.body === "object" ? payload.body : {}
    return { status, body: bodyValue }
  }
  async function nativeRequest(body) {
    if (!Server || typeof Server.RequestAsync !== "function") return undefined
    try {
      const result = await Server.RequestAsync("POST", "/api/voice-desktop", body,
        { server: "local", timeout: body.op === "finish" ? 180 : 30 })
      if (!result || typeof result !== "object") return undefined
      const status = Number(result.status) || (result.ok === false ? 503 : 200)
      return { ok: result.ok !== false && status === 200, status,
        json: result.json && typeof result.json === "object" ? result.json : {} }
    } catch { return undefined }
  }
  // Desktop 2.6 calls the plugin's server half and fetches the window's
  // per-process token from that server's loopback broker. The native source
  // build still exposes POST /api/voice-desktop and is used as the fallback.
  async function request(body, directory) {
    if (!nativeTransport && Server && typeof Server.RpcAsync === "function") {
      try {
        let result = await rpcRequest(body, directory, false)
        if (result && result.status === 403 && result.body.error === "desktop-auth")
          result = await rpcRequest(body, directory, true)
        if (result) return { ok: result.status === 200, status: result.status, json: result.body }
      } catch { /* A host without the plugin RPC route falls back below. */ }
    }
    const fallback = await nativeRequest(body)
    if (fallback) {
      if (!nativeTransport && fallback.ok) nativeTransport = true
      return fallback
    }
    return { ok: false, status: 0, json: { ok: false, error: "unavailable" } }
  }
  function selection(entry) {
    if (!routed(entry) || !Composer.Active() || Composer.Directory() !== entry.directory) return
    return composerModel()
  }
  function composerModel() {
    const model = Composer.Model()
    if (model && model.providerId && model.modelId)
      return {providerID:model.providerId, id:model.modelId, variant:model.variant || "default"}
  }
  function cancel(entry) {
    const wasLive = entry.live
    entry.clock = undefined
    if (entry.live) {
      entry.live = false
      thinking = false
      syncFloat()
      stopAudio()
      if (!disposed && !routed(entry)) task.defer(prepare)
    }
    if (!entry.handle) return
    const handle = entry.handle
    entry.handle = undefined
    // A dictation that stops early keeps the words it already recognized.
    if (!wasLive && entry.words) appendDraft(entry, entry.words, entry.draft)
    forget(entry)
    // Only the authenticated window receives unsent words. Never pass
    // them to the document, retry the request or submit the draft.
    if (wasLive) ending++
    request({ op: "cancel", key: handle }, entry.directory).then(result => {
      if (wasLive && !disposed && result.json?.checkChat)
        ctx.services.Toast.Error("Check the original chat", entry.reason ||
          (typeof result.json.reason === "string" ? result.json.reason : "") ||
          "A spoken request may still run. Check before sending it again.")
      if (wasLive && result.ok && typeof result.json?.unsent === "string")
        appendDraft(entry, result.json.unsent)
    }).catch(() => {}).then(() => {
      if (!wasLive) return
      ending--
      if (!disposed) redrawVoice()
    })
    if (wasLive && !disposed) redrawVoice()
  }
  function forget(entry) {
    entry.seen = 0
    entry.words = entry.shown = ""
    entry.sending = false
    entry.draft = undefined
  }
  // Set once the server half says its local helper records. A 2.6 page is
  // drawn on about:blank, which has no microphone at all, so the window runs
  // the capture itself and the page only draws the orb.
  let helperCapture = false, helperLive = false
  function drawn(entry) {
    if (!entry.embed || disposed) return false
    const state = Embeds.State(entry.embed)
    return state.status === "ready" && state.url === "about:srcdoc"
  }
  function trusted(entry) {
    if (!entry.active || disposed || (!helperCapture && !drawn(entry))) return false
    return Server.IsLocal() && Server.IsLive() && Server.CanWrite()
  }
  // The browser engine can hang or restart under a page. With the helper that
  // costs the orb drawing, never the call.
  function post(entry, data) {
    if (helperCapture && !drawn(entry)) return
    try { Embeds.PostMessage(entry.embed, data) }
    catch (error) { if (!helperCapture) throw error }
  }
  function adopt(status) {
    if (status?.capture !== "helper" || disposed) return
    helperLive = status.live === true
    helperCapture = true
    entries.forEach(entry => {
      entry.phase ??= "idle"
      entry.canLive = helperLive
    })
  }
  const pause = seconds => new Promise(resolve => task.delay(seconds, resolve))
  const phase = (k, entry, value, extra) => {
    const done = message(k, entry, { v:1, op:"phase", phase:value, ...extra })
    // A lost connection cannot leave the microphone button on "recording".
    entry.phase = value
    show(entry)
    return done
  }
  function show(entry) {
    post(entry, { v:1, control:"show", phase:entry.phase, muted:!!entry.muted })
  }
  // Run one checked operation as the page would, and return its answer.
  function perform(k, entry, op) {
    return new Promise(resolve => {
      const id = entry.last + 1
      entry.reply = { id, resolve }
      message(k, entry, { v:1, id, op }).catch(() => cancel(entry)).then(() => {
        if (entry.reply?.id === id) entry.reply = undefined
        resolve({ ok:false })
      })
    })
  }
  async function record(k, entry, live) {
    if (entry.handle || entry.busy || liveOn()) return
    const cue = live && soundOn()
    phase(k, entry, "opening")
    if (live) entry.requested = true
    post(entry, { v:1, sounds:soundOn(), ...(cue ? {cue:"start"} : {}) })
    const generation = entry.generation
    const result = await perform(k, entry, live ? "live" : "start")
    if (disposed || entries.get(k) !== entry) return
    if (!result.ok || !entry.handle) {
      if (generation === entry.generation) phase(k, entry, live ? "live-stopped" : "error", { issue:"service", reason:result.reason })
      return
    }
    follow(k, entry, entry.handle, live)
  }
  // Poll the helper about five times a second. Allow a short gap: the server
  // ends the capture itself after 15 seconds without a poll.
  async function follow(k, entry, handle, live) {
    let missed = 0
    while (true) {
      await pause(0.2)
      if (disposed || entries.get(k) !== entry || entry.handle !== handle || entry.finishing) return
      if (entry.busy) continue
      if (live && !retained(entry) && JSON.stringify(selection(entry)) !== entry.pin) {
        cancel(entry)
        return phase(k, entry, "live-stopped", { issue:"service", reason:"The model or the chat changed, so Live ended. Start it again to use the new one." })
      }
      let result
      try { result = await request({ op:"listen", key:handle, seen:entry.seen }, entry.directory) } catch {}
      if (disposed || entries.get(k) !== entry || entry.handle !== handle || entry.finishing) return
      if (!result?.ok) {
        // A refusal is final. Only a lost connection is worth another try.
        if (![403,409].includes(result?.status) && ++missed < 20) continue
        return phase(k, entry, live ? "live-stopped" : "error", { issue:result?.status ? "service" : "offline", reason:result?.json?.reason })
          .then(() => cancel(entry))
      }
      missed = 0
      const state = result.json || {}
      if (typeof state.words === "string") {
        entry.seen = state.seen
        entry.words = state.words
        entry.sending = !!state.sending
        if (live) redrawVoice()
      }
      if (!live) showWords(entry)
      if (state.ended || state.checkChat) {
        await phase(k, entry, live ? "live-stopped" : "error", { issue:state.issue === "device" ? "device" : "service", reason:state.reason })
        return cancel(entry)
      }
      if (state.interrupt && (routed(entry) || retained(entry))) stopAudio()
      if (state.listening && entry.phase === "opening") phase(k, entry, live ? "live" : "recording")
      if (typeof state.level === "number") post(entry, { v:1, level:state.level })
    }
  }
  async function finishRecording(k, entry) {
    phase(k, entry, "finishing")
    while (entry.busy) await pause(0.05)
    const result = await perform(k, entry, "finish")
    if (!disposed && entries.get(k) === entry)
      phase(k, entry, result.ok ? "idle" : "error", result.ok ? undefined : { issue:"service" })
  }
  async function muteCall(k, entry, muted) {
    if (!entry.live || !!entry.muted === muted || entry.busy) return
    const result = await perform(k, entry, muted ? "mute" : "unmute")
    if (disposed || entries.get(k) !== entry || !entry.live) return
    if (result.ok) phase(k, entry, "live", { muted })
    else phase(k, entry, "live-stopped", { issue:"service" })
  }
  // One place for every microphone command, whoever records.
  function command(entry, control, extra) {
    if (!helperCapture) return post(entry, { v:1, control, ...extra })
    const k = key(entry)
    if (entries.get(k) !== entry) return
    if (control === "start" || control === "live") record(k, entry, control === "live")
    else if (control === "finish") finishRecording(k, entry)
    else if (control === "mute" || control === "unmute") muteCall(k, entry, control === "mute")
    else if (control === "end-live") {
      post(entry, { v:1, control:"show", phase:"idle" })
      if (extra?.sounds) post(entry, { v:1, sounds:true, cue:"end" })
    } else post(entry, { v:1, control, ...extra })
  }
  async function message(k, entry, data) {
    if (trusted(entry) && data?.v === 1 && data.op === "phase" &&
        ["idle", "opening", "recording", "live", "live-stopped", "finishing", "error"].includes(data.phase)) {
      // Explicit End reports idle. Only an unexpected stop needs recovery advice.
      if (data.phase !== entry.phase) {
        entry.showRecovery = ["live-stopped","error"].includes(data.phase)
        entry.issue = ["permission","offline","service","device"].includes(data.issue) ? data.issue : undefined
        // Only this window's own calls carry words. A page never writes here.
        entry.reason = helperCapture && typeof data.reason === "string" ? data.reason : undefined
      }
      entry.phase = data.phase
      if (entry.live && (data.phase === "live-stopped" || data.phase === "error")) {
        entry.generation++
        cancel(entry)
      }
      if (["live","live-stopped","error","idle"].includes(data.phase)) entry.requested = false
      if (typeof data.muted === "boolean") entry.muted = data.muted
      if (entry.live && entry.phase === "live") {
        if (!entry.clock) entry.clock = microphoneClock()
        entry.clock.running(!entry.muted)
      } else entry.clock = undefined
      syncFloat()
      redrawVoice()
      page.Refresh()
      return
    }
    if (!trusted(entry) || !data || data.v !== 1 || !Number.isSafeInteger(data.id) ||
        data.id <= entry.last || !["capabilities", "live", "start", "frame", "finish", "cancel","mute","unmute","muted-ping"].includes(data.op)) return
    const op = data.op
    entry.last = data.id
    const respond = payload => {
      if (entry.reply?.id === data.id) return entry.reply.resolve(payload)
      if (entries.get(k) === entry && trusted(entry))
        post(entry, { v: 1, id: data.id, ...payload })
    }
    if (op === "cancel") {
      entry.generation++
      cancel(entry)
      return respond({ ok: true })
    }
    if (op === "capabilities") {
      const res = await request({op}, entry.directory)
      entry.canLive = res.ok && res.json?.live === true
      return respond({ok:true, live: entry.canLive})
    }
    const starting = op === "start" || op === "live"
    if (entry.busy || (starting ? entry.handle : !entry.handle)) return respond({ ok: false })
    if (starting && (!routed(entry) || liveOn())) return respond({ ok: false })
    const body = starting && helperCapture ? { op, capture:"helper" } : { op }
    if (op === "live") {
      body.session = entry.sessionId
      body.directory = entry.directory
      body.model = selection(entry)
      if (!body.model) return respond({ok:false})
      entry.pin = JSON.stringify(body.model)
      entry.tabId = ownerTab(entry)?.id
    }
    if (entry.live && !retained(entry) && JSON.stringify(selection(entry)) !== entry.pin) {
      cancel(entry)
      return respond({ok:false})
    }
    if (entry.handle) body.key = entry.handle
    if (op === "frame") {
      if (typeof data.packet !== "string" || data.packet.length < 40 || data.packet.length > 4304)
        return respond({ ok: false })
      body.packet = data.packet
      if (data.nextPacket !== undefined) {
        if (typeof data.nextPacket !== "string" || data.nextPacket.length < 40 || data.nextPacket.length > 4304)
          return respond({ ok: false })
        body.nextPacket = data.nextPacket
      }
    }
    const generation = entry.generation
    entry.finishing = op === "finish"
    entry.busy = true
    try {
      const res = await request(body, entry.directory)
      if (!res.ok || !res.json) throw Object.assign(Error("Voice unavailable"), { reason:res.json?.reason ||
        (starting && res.status === 409 ? "Voice is still in use in another window or chat. End it there, then try again." :
          starting && res.status === 503 ? "The speech helper is restarting. Try again in a moment." : undefined) })
      if (res.json.checkChat) throw Error("Check the original chat")
      if (starting) { entry.handle = res.json.key; entry.live = op === "live"; entry.muted = false; forget(entry); if (!entry.live) entry.draft = dictationDraft() }
      if (disposed || generation !== entry.generation) {
        cancel(entry)
        return respond({ok:false})
      }
      // Finish stays with the original chat after panel unmount.
      if (op !== "finish" && (entries.get(k) !== entry || !trusted(entry))) return cancel(entry)
      if (op === "frame" && res.json.interrupt && (routed(entry) || retained(entry))) stopAudio()
      if (op === "finish") {
        entry.handle = undefined
        if (typeof res.json.text !== "string") throw Error("No draft")
        appendDraft(entry, res.json.text, entry.draft, res.json.retract === true)
        forget(entry)
        respond({ ok: true, text: res.json.text })
      } else if (starting || op === "unmute") {
        if (!entry.handle || !/^\d{1,20}$/.test(res.json.run) ||
            (starting ? res.json.turn !== "1" : !/^[1-9]\d{0,19}$/.test(res.json.turn))) throw Error("Invalid run")
        respond({ ok: true, run: res.json.run, turn: res.json.turn })
      } else respond({ ok: true })
    } catch (error) { cancel(entry); respond({ ok: false, ...(helperCapture && error?.reason ? { reason:error.reason } : {}) }) }
    finally { entry.busy = false; entry.finishing = false }
  }
  function close(k) {
    const entry = entries.get(k)
    entries.delete(k)
    if (entry && (!entry.finishing || disposed)) cancel(entry)
    if (entry && entry.embed) Embeds.Close(entry.embed)
  }
  async function open(k, entry, width, height) {
    if (disposed || entries.get(k) !== entry || (helperCapture && !Embeds.Available())) return
    try {
      const embed = await Embeds.CreateAsync({ title: "Voice", html: release.html, width, height, backgroundColor: orbBackground })
      if (!embed) throw Error("Embed unavailable")
      if (disposed || entries.get(k) !== entry) return Embeds.Close(embed)
      entry.embed = embed
    } catch {
      entry.failed = !helperCapture
    }
    if (!disposed && entries.get(k) === entry) redrawVoice()
  }
  // A page the browser engine dropped never comes back by itself.
  function redraw(embed) {
    entries.forEach((entry, k) => {
      if (entry.embed !== embed || entry.redrawing ||
          !["closed","error"].includes(Embeds.State(embed).status)) return
      if (!helperCapture) return entry.handle || entry.busy ? undefined : (close(k), task.defer(prepare))
      entry.redrawing = true
      Embeds.Close(embed)
      entry.embed = undefined
      // Not at once: a restarting engine would drop the new page as well.
      task.delay(2, () => {
        entry.redrawing = false
        if (!disposed && entries.get(k) === entry) open(k, entry, 96, 96)
      })
    })
  }
  function prepare() {
    if (disposed || (!helperCapture && !Embeds.Available())) return
    const chat = Sessions.Routed()
    entries.forEach((entry, k) => {
      if (entry.live && entry.tabId && !ownerTab(entry)) close(k)
      else if (entry.live && routed(entry) && JSON.stringify(selection(entry)) !== entry.pin) close(k)
      else if (!routed(entry) && !retained(entry)) close(k)
    })
    redrawVoice()
    if (liveOwner()) return
    if (!chat || chat.serverId !== "local" || !Server.IsLocal() || !chat.directory) return
    const entry = { last: 0, generation: 0, sessionId: chat.id, directory: chat.directory, active: true }
    const k = key(entry)
    if (entries.has(k)) return
    if (helperCapture) { entry.phase = "idle"; entry.canLive = helperLive }
    entries.set(k, entry)
    task.defer(() => open(k, entry, 96, 96))
  }
  const overlay = ctx.AddSlot({
    id: "live-orb", at: "window.overlay",
    render() {
      const entry = liveOwner() || Array.from(entries.values()).find(item => routed(item) && (item.embed || item.showRecovery || helperCapture))
      if (!entry) return null
      // Reparenting the audio document suspends capture in Desktop.
      const visible = !floating && trusted(entry) && entry.live && entry.phase === "live"
      const size = visible ? 79.2 : 1
      const activity = player?.playing && !player.paused ? "Speaking"
        : player?.paused ? "Reply paused" : player?.text ? "Preparing reply"
        : thinking ? "Thinking" : "Listening"
      // A call shows the words being spoken beside the orb, in its own chat only.
      const words = visible && routed(entry) ? entry.words : ""
      const status = words && entry.sending && activity === "Listening" ? "Sending" : !entry.muted ? activity : activity === "Listening"
        ? "Microphone muted" : activity + " · Mic muted"
      // Say what Voice is doing before it listens and after it stops, with a
      // spinner whenever a person has to wait. The first start loads models.
      const closing = helperCapture && ending && !entry.live && !["opening", "recording", "finishing"].includes(entry.phase)
      const waits = closing || entry.phase === "opening" || entry.phase === "finishing"
      // An accepted call still loads its models before it listens.
      const recording = closing ? "Ending Live" : helperCapture && (!entry.live || entry.phase === "opening") && trusted(entry) && {
        opening: entry.live || entry.requested ? "Starting Live" : "Starting the microphone",
        recording: "Recording. Press the microphone again to finish.",
        finishing: "Writing your words" }[entry.phase]
      return ui.col({ w:"full", h:"full", align: "center", justify: "end" }, [
        ...(recording ? [ui.row({key:"recording", align:"center", gap:8, px:12, py:6, radius:8, fill:"surface-1"},
          [...(waits ? [ui.loader({size:14})] : []), ui.text(recording)])] : []),
        ...(entry.showRecovery && ["live-stopped","error"].includes(entry.phase) && trusted(entry) ? [
          ui.row({align:"center", gap:8, pad:8, radius:8, fill:"surface-1"}, [
            ui.col({gap:2}, [
              ui.text(entry.phase === "error" ? "Dictation stopped" : "Live stopped"),
              ui.text(entry.reason ? entry.reason : entry.issue === "permission" ? "Allow microphone access for Desktop, then retry."
                : entry.issue === "offline" ? "Reconnect to the local server, then retry."
                : entry.issue === "device" ? (helperCapture
                  ? "Reconnect your microphone, or let desktop apps use it in your system's privacy settings, then retry."
                  : "Reconnect your microphone, then retry.")
                : entry.issue === "service" ? "Check local speech and the chat before retrying."
                : entry.phase === "error" ? "Check mic access, then try again." : "Check your mic and model, then retry."),
            ]),
            ui.button({key:"dismiss-recovery", text:"Dismiss", variant:"ghost", onPress() {
              entry.showRecovery = false
              redrawVoice()
              if (routed(entry) && Composer.Active()) Composer.Focus()
            }}),
          ]),
        ] : []),
        ...(visible && retained(entry) ? [ui.button({key:"return-live",variant:"ghost",
          text:"Return to " + (ownerTab(entry)?.title || "Live chat").slice(0,32),
          onPress() { if (retained(entry)) ctx.services.Tabs.Focus(entry.tabId) }})] : []),
        ...(words ? [ui.col({key:"words", align:"center", px:12, py:6, radius:8, fill:"surface-1", maxW:520},
          [ui.text(words, {key:"words-text", textAlign:"center", wrap:true, label:"You said: "+words})]), ui.col({ h:6, shrink:false }, [])] : []),
        ...(visible ? [ui.text(status)] : []),
        // Between calls the page only plays sound. Desktop paints it as a short line, wider than
        // asked, so its box cuts it to one point and fades it. The box stays, or the page reloads.
        ...(entry.embed ? [ui.col({key:"audio-box", w:size, h:size, shrink:false, clip:size/2, opacity:visible ? 1 : .01}, [
          ui.embed({ key:"audio", embed:entry.embed, w:size, h:size, maxW:size, maxH:size,
            radius:size/2, label:visible ? "Live voice" : "Voice audio" })])] : []),
        // Clear of a one-line message box and the tabs that stand on it (Goal, Subagents).
        ui.col({ h:160, shrink:false }, []),
      ])
    },
  })
  // What the two message-box buttons show.
  function composerState() {
    const live = Array.from(entries.values()).find(entry => entry.live || entry.requested)
    if (live) {
      if (live.phase !== "live") return "starting"
      const doing = player?.playing && !player.paused ? "speaking" : thinking ? "thinking" : "listening"
      return doing + (live.muted ? " muted" : "")
    }
    if (ending) return "stopping"
    if (openingDraft) return openingDraft.live ? "starting" : "opening"
    const phase = Array.from(entries.values()).find(entry => routed(entry) && entry.phase)?.phase
    return phase === "opening" ? "opening" : phase === "recording" ? "recording" : phase === "finishing" ? "writing" : ""
  }
  // Voice's two buttons, in the message box's own row of controls. The Live waveform, Send and
  // Stop share one place (rules.md): the waveform covers a Send that cannot be pressed, and gives
  // way as soon as there is something to send or stop. Ctrl+Alt+L works then.
  const canOfferLive = () => (Composer.IsEmpty ? Composer.IsEmpty() : !(Composer.Text?.() || "").trim()) && !Sessions.Routed()?.busy
  // The waveform's bars [height, breathing seconds, speaking seconds]: still at rest, slow while
  // it listens, lively while it speaks, a travelling light while the model works.
  const BARS = [[4, 1.5, .42], [9, 1.9, .51], [14, 1.7, .6], [7, 2.1, .47], [4, 1.6, .55]]
  const bars = (doing, muted) => ui.row({key:"bars", gap:1, align:"center"}, BARS.map(([h, slow, fast], i) => ui.box({
    key:"bar-" + i, w:2, h, radius:1, fill:muted && doing === "listening" ? LIVE.quiet : LIVE.ink,
    ...(doing === "speaking" ? {loop:"blink:" + fast + ":0.3"} : doing === "thinking" ? {loop:"blink:" + (1.1 + i * .12) + ":0.35"}
      : doing === "listening" && !muted ? {loop:"blink:" + slow + ":0.55"} : {}) })))
  const messageBoxSlot = {
    id: "message-box", at: "composer.toolbar",
    render() {
      const [doing, muted] = (disposed ? "" : composerState()).split(" ")
      const calling = ["listening", "thinking", "speaking"].includes(doing)
      const between = doing === "starting" || doing === "stopping"
      const offered = canOfferLive()
      const round = (key, fill, child) => ui.row({key, w:28, h:28, radius:14, shrink:false, align:"center", justify:"center", fill}, [child])
      const button = (key, icon, label, props) => round(key + "-box", undefined, ui.iconButton({
        key, icon, label, help:label, helpSide:"top", variant:"ghost", w:28, h:28, ...props }))
      const wait = label => round("voice-mic-box", "surface-2", ui.loader({key:"voice-mic", size:14, label, help:label}))
      const mic = doing === "opening" ? wait("Starting the microphone")
        : doing === "writing" ? wait("Writing your words")
        : doing === "recording" ? ui.row({key:"voice-mic-box", w:28, h:28, shrink:false}, [
          ui.box({key:"halo", pin:{left:0, top:0}, w:28, h:28, radius:14, fill:"status-danger", opacity:.2}, []),
          ui.box({key:"halo-breath", pin:{left:0, top:0}, w:28, h:28, loop:"blink:1.6:0.1"}, [
            ui.box({key:"halo-light", w:28, h:28, radius:14, fill:"status-danger", opacity:.25}, [])]),
          ui.iconButton({key:"voice-mic", icon:"stop", label:"Finish dictation", help:"Finish dictation", helpSide:"top", variant:"ghost",
            w:28, h:28, color:"status-danger", onPress() {
              const entry = currentCapture()
              if (entry?.phase === "recording" && !entry.live) toggle()
            }})])
        : button("voice-mic", muted ? "mic-off" : "mic", muted ? "Unmute microphone" : calling ? "Mute microphone" : "Start dictation",
          {...(muted ? {color:"status-danger", pressed:true} : {}), disabled:between, onPress:() => toolbarAction(true)})
      const blue = (label, child, press) => ui.row({key:"voice-live", w:28, h:28, radius:14, shrink:false, align:"center", justify:"center",
        role:"button", label, help:label, helpSide:"top", fill:LIVE.blue, hoverGroup:true,
        ...(press ? {focusable:true, hover:LIVE.hover, press:LIVE.press, pressScale:.94, onPress:press} : {disabled:true})}, child)
      const end = () => {
        if (currentCapture()?.live || Array.from(entries.values()).some(item => item.requested)) endLive()
      }
      const spinner = () => ui.icon("live-wait", {key:"live-wait", size:16, color:LIVE.ink, spin:true})
      const live = !offered ? undefined
        : doing === "stopping" ? blue("Ending Live", [spinner()])
        : doing === "starting" ? blue("Cancel Live", [spinner()], end)
        // Pointing at a running call shows what the press does.
        : calling ? blue("End Live", [bars(doing, muted), ui.row({key:"live-stop", pin:{left:4, top:4}, w:20, h:20, radius:10,
          fill:LIVE.hover, revealOnHover:true, align:"center", justify:"center"}, [ui.box({w:10, h:10, radius:2, fill:LIVE.ink}, [])])], end)
        : !doing ? blue("Start Live", [bars()], () => toolbarAction(false))
        : undefined
      // The slot stands before the row's own spacer. Taking all the free room and drawing at its
      // end puts the microphone beside Send; the waveform reaches over Send and its outline.
      return ui.row({key:"voice-buttons", grow:1000, minW:28, h:28, align:"center", justify:"end", raise:true}, [mic,
        ...(live ? [ui.row({key:"voice-over-send", pin:{right:-34.4, top:-2}, w:32, h:32, raise:true, align:"center", justify:"center",
          fill:ctx.services.Theme?.IsDark() === false ? "bg-base" : "surface-1"}, [live])] : [])])
    },
  }
  // Desktop 2.6.6 and 2.7.0 keep the drawn message box when a slot in it asks for a
  // redraw, but not when one is added. So a changed look adds the slot again.
  let messageBox, boxLook
  function drawMessageBox() {
    const look = disposed ? undefined : composerState() + "|" + canOfferLive()
    if (look === boxLook) return
    boxLook = look
    messageBox?.Withdraw()
    messageBox = look === undefined ? undefined : ctx.AddSlot(messageBoxSlot)
  }
  Composer.TextChanged?.Connect(drawMessageBox)
  Sessions.Changed?.Connect(drawMessageBox)
  Sessions.RoutedChanged?.Connect(drawMessageBox)
  function redrawVoice() {
    drawMessageBox()
    overlay.Refresh()
  }
  const enabled = ctx.services.Store.Value("readAloud", false)
  // Live has its own reply sound (rules.md): every call starts with it on, whatever read-aloud says, and muting a call
  // never changes the saved read-aloud choice.
  let liveSound = true
  function soundOn() {
    return Array.from(entries.values()).some(entry => entry.live || entry.requested) ? liveSound : enabled.Get()
  }
  const floatId = "voice-call"
  let mini, floatGeneration = 0
  async function openMini(generation) {
    try {
      const id = await Embeds.CreateAsync({title:"Live cloud",html:release.mini,
        width:28,height:28,backgroundColor:orbBackground})
      if (!id) return
      if (disposed || !floating || generation !== floatGeneration) return Embeds.Close(id)
      mini = id
      callWindow.Refresh()
    } catch { /* The audio controls remain usable without the visual. */ }
  }
  const callWindow = ctx.AddWindow({
    id:floatId, title:"Live voice", width:176, height:44, minWidth:176, minHeight:44,
    alwaysOnTop:true, frameless:true, transparent:true, resizable:false,
    render() {
      const entry = currentCapture()
      if (!floating || !entry?.live || entry.phase !== "live") return null
      // A delayed press from a dismissed window must not control its replacement.
      const generation = floatGeneration
      const muted = entry.muted
      // Icon-only, so a host icon button: help is its hover name, label its accessible name (design rules 18 and 20).
      const button = (key, icon, help, press) => ui.iconButton({
        key, icon, help, label:help, variant:"ghost", w:36, h:36,
        onPress() {
          if (!floating || generation !== floatGeneration || !entry.live || entry.phase !== "live" ||
              !trusted(entry) || (!routed(entry) && !retained(entry))) return
          press()
        },
      })
      return ui.row({align:"center", gap:8}, [
        ui.row({fill:"surface-1", radius:20, pad:2}, [
          button("chat","square-pen","Return to chat", () => {
            if (retained(entry)) ctx.services.Tabs.Focus(entry.tabId)
            // Ask the original document to activate its own window. Only
            // FocusChanged may dismiss the controls after a return request.
            try { Windows.Focus("@voice-parent") } catch { /* Stock hosts lack parent activation. */ }
            post(entry, {v:1, control:"return"})
            Composer.Focus()
          }),
        ]),
        ui.row({align:"center", gap:8, fill:"surface-1", radius:20, pad:2}, [
          button("mic",muted ? "mic-off" : "mic",muted ? "Unmute microphone" : "Mute microphone", () => {
            if (entry.muted === muted)
              command(entry, muted ? "unmute" : "mute")
          }),
          mini ? ui.embed({key:"cloud", embed:mini, w:28, h:28, maxW:28, maxH:28, radius:14, label:"Live voice"})
            : ui.col({w:28,h:28,radius:14,fill:"surface-2"},[]),
          button("speaker",
            soundOn() ? (player?.playing ? "volume-2" : "volume") : (player?.paused ? "volume-off" : "volume-x"),
            soundOn() ? "Mute replies" : (player?.paused ? "Resume reply" : "Enable replies"),sound),
        ]),
      ])
    },
    onClose() { if (floating) { hideFloat(false); endLive() } },
  })
  function hideFloat(closeWindow = true) {
    if (!floating) return
    floating = false
    floatGeneration++
    if (mini) Embeds.Close(mini)
    mini = undefined
    if (closeWindow) Windows.Close(floatId)
    if (!disposed) redrawVoice()
  }
  function syncFloat() {
    const entry = currentCapture()
    if (focused || disposed || !entry?.live || entry.phase !== "live") return hideFloat()
    if (!floating) {
      try { Windows.Open(floatId) } catch { return }
      floating = true
      openMini(++floatGeneration)
      redrawVoice()
    }
    callWindow.Refresh()
  }
  ctx.FocusChanged.Connect(value => { focused = value; syncFloat() })
  const voice = ctx.services.Store.Value("voice", "heart")
  let clones = [], loadingClones = false, cloneError = false, confirmClone
  const cloned = () => voice.Get().startsWith("clone:")
  async function library(remove) {
    if (loadingClones || disposed || !Server.IsLocal() || !Server.IsLive() || !Server.CanWrite()) return
    if (remove && (remove !== confirmClone || remove !== voice.Get() || player)) return
    loadingClones = true
    confirmClone = undefined
    cloneError = false
    page.Refresh()
    try {
      if (remove) {
        const id = remove.slice(6)
        const result = await request({ op: "remove-clone", id, confirm: true })
        if (!result.ok || result.json?.removed !== id) throw Error("Removal failed")
        if (disposed) return
        if (voice.Get() === remove) voice.Set("heart")
      }
      const result = await request({ op: "clones" })
      if (!result.ok || !Array.isArray(result.json?.clones)) throw Error("Unavailable")
      if (disposed) return
      clones = result.json.clones
      if (cloned() && !clones.some(item => item.value === voice.Get())) voice.Set("heart")
    } catch { cloneError = true }
    finally { loadingClones = false; if (!disposed) page.Refresh() }
  }
  const { Audio, Timeline } = ctx.services
  let player, playbackError = false
  function refreshAudio() {
    if (disposed) return
    if (floating) callWindow.Refresh()
    if (mini && Embeds.State(mini).status === "ready")
      Embeds.PostMessage(mini, {v:1, speaking:!!player?.playing && !player.paused})
    const entry = currentCapture()
    if (entry?.live) post(entry, {v:1, sounds:soundOn(), speaking:!!player?.playing && !player.paused,
      ...(player?.levels ? {levels:player.levels} : {})})
    else if (entry?.requested) post(entry, {v:1, sounds:soundOn()})
    redrawVoice()
    page.Refresh()
  }
  function releaseReader(job) {
    if (!job?.key) return
    request({ op: "release", key: job.key }).catch(() => {})
    job.key = undefined
  }
  function keepReader(job) {
    task.delay(1, async () => {
      if (player !== job || disposed) return
      try {
        if ((await request({ op: "renew", key: job.key })).ok) {
          if (player === job) keepReader(job)
          return
        }
      } catch {}
      if (player === job) stopAudio()
    })
  }
  let stream
  function stopAudio() {
    stream = undefined
    const old = player
    player = undefined
    if (old && old.wake) old.wake()
    if (old && old.playing) Audio.Stop()
    releaseReader(old)
    refreshAudio()
  }
  async function play(job) {
    if (job.running || player !== job || job.paused) return
    job.running = true
    try {
      if (!job.key) {
        const claim = await request(job.preview || job.selected ? { op: "claim" } : { op: "claim", message: job.message })
        if (!claim.ok || !claim.json?.key) {
          if (player === job && job.selected) ctx.services.Toast.Info("Speech is busy. Try again.")
          if (player === job) player = undefined
          return
        }
        job.key = claim.json.key
        if (player !== job) return
        keepReader(job)
      }
      while (job.text && player === job && !job.paused) {
        const prefix = job.text.slice(0, 120)
        const chunk = await request({ op: "chunk", key: job.key, text: prefix })
        if (job !== player) return
        const length = chunk.json?.length
        if (!chunk.ok || !Number.isInteger(length) || length < 1 || length > prefix.length)
          throw Error("Invalid playback boundary")
        if (job.paused) await new Promise(resolve => { job.wake = resolve })
        if (job !== player) return
        const text = prefix.slice(0, length)
        const result = await request({ op: "speak", key: job.key, voice: job.voice, text })
        if (job !== player) return
        if (job.paused) await new Promise(resolve => { job.wake = resolve })
        if (job !== player) return
        if (!result.ok) throw Error("Speech unavailable")
        const blocks = result.json
        if (!Array.isArray(blocks) || !blocks.length || blocks.length > 32) throw Error("No speech")
        let start = 0
        for (let i = 0; i < blocks.length; i++) {
          if (!blocks[i].last) continue
          if (job.paused) await new Promise(resolve => { job.wake = resolve })
          if (job !== player) return
          const clip = decodeClip(blocks.slice(start, i + 1))
          start = i + 1
          job.playing = true
          if (liveOn()) job.levels = envelope(clip)
          refreshAudio()
          job.levels = undefined
          const completed = await Audio.PlayBytesAsync(clip, "audio/wav")
          job.playing = false
          if (player !== job) return
          refreshAudio()
          if (!completed) throw Error("Playback unavailable")
        }
        if (start !== blocks.length) throw Error("Incomplete speech")
        job.text = job.text.slice(text.length).trim()
      }
      if (!job.text && !job.streaming && player === job) player = undefined
    } catch {
      if (player === job) {
        playbackError = true
        player = undefined
        if (job.selected) ctx.services.Toast.Error("Could not read this reply. Check local speech in Voice settings.")
      }
    } finally {
      job.running = false
      if (player !== job) releaseReader(job)
      refreshAudio()
    }
  }
  // One outstanding summary and one latest snapshot. Hold the reader claim
  // between sentences, never synthesize a repeated or rewritten prefix.
  async function drainStream(cursor) {
    if (cursor.busy) return
    cursor.busy = true
    try {
      while (cursor === stream && cursor.next) {
        const snapshot = cursor.next
        cursor.next = undefined
        const result = await request({op:"summary",key:cursor.key,text:snapshot.text,final:snapshot.final})
        if (cursor !== stream) return
        const text = result.json?.text
        if (!result.ok || typeof text !== "string" || liveOwner() !== cursor.owner ||
            cursor.owner.handle !== cursor.key || !trusted(cursor.owner) ||
            (cursor.prefix && text !== cursor.prefix && !text.startsWith(cursor.prefix + " ")))
          return stopAudio()
        const extra = text.slice(cursor.prefix.length).trim()
        cursor.prefix = text
        if (!cursor.job && extra) {
          if (!soundOn() || player) return stopAudio()
          cursor.job = player = {text:"",voice:voice.Get(),message:cursor.id,paused:false}
        }
        const job = cursor.job
        if (snapshot.final) stream = undefined
        if (!job) continue
        if (player !== job) { stream = undefined; return }
        job.streaming = !snapshot.final
        if (extra) job.text = (job.text + " " + extra).trim()
        if (!job.text && !job.streaming && !job.running) return stopAudio()
        if (job.text) play(job)
      }
    } catch { if (stream === cursor) stopAudio() }
    finally { cursor.busy = false }
  }
  function speak(text, preview, message, selected) {
    if (!Server.IsLocal() || !Server.IsLive() || !Server.CanWrite() || disposed) return
    stopAudio()
    playbackError = false
    player = { text: text.replace(/\s+/g, " ").trim(), voice: voice.Get(), preview, message, selected, paused: false }
    refreshAudio()
    play(player)
  }
  function applySound() {
    const on = soundOn()
    if (player && player.paused === on) {
      player.paused = !on
      if (player.playing) { if (on) Audio.Resume(); else Audio.Pause() }
      else if (on && player.wake) { player.wake(); player.wake = undefined }
      else if (on) play(player)
    }
    refreshAudio()
  }
  function setSound(on) {
    enabled.Set(on)
    applySound()
  }
  function sound() {
    if (Array.from(entries.values()).some(entry => entry.live || entry.requested)) {
      liveSound = !liveSound
      return applySound()
    }
    if (player && (player.preview || player.selected) && !player.paused && !enabled.Get()) return stopAudio()
    setSound(!enabled.Get())
  }
  // Desktop has no Settings-close signal. Only a preview started from
  // this page needs continued confirmation that the page still renders.
  let pageFrame = 0
  function watchPreview(job) {
    const frame = pageFrame
    page.Refresh()
    task.delay(0.4, () => {
      if (disposed || player !== job) return
      if (frame !== pageFrame) return watchPreview(job)
      browsing = false
      stopAudio()
    })
  }
  function sample(fromSettings) {
    if (player) return stopAudio()
    if (!Server.IsLocal() || !Server.IsLive() || !Server.CanWrite()) {
      playbackError = true
      page.Refresh()
      return
    }
    speak("The quick brown fox jumps over the lazy dog. This is a sample of your local reading voice.", true)
    if (fromSettings === true && player?.preview) watchPreview(player)
  }
  ctx.AddCommand({ id: "sound", title: "Toggle read-aloud", bind: "ctrl+alt+m", run: sound })
  ctx.AddCommand({ id: "preview", title: "Preview local voice", run: sample })
  const settings = () => Layout.OpenSettings("voice")
  function currentCapture() {
    const owner = liveOwner()
    if (owner && trusted(owner)) return owner
    let found
    entries.forEach(entry => {
      if (entry.phase && routed(entry) && trusted(entry)) found = entry
    })
    return found
  }
  let openingDraft
  function draftTab() {
    if (disposed || Sessions.Routed() || !Server.IsLocal() || !Server.IsLive() || !Server.CanWrite() ||
        !Composer.Active() || !Composer.Delivery() || Composer.Composing()) return
    return ctx.services.Tabs?.List?.().find(t => t.active && t.server === "local" && !t.sessionId)
  }
  async function activateDraft(live) {
    if (openingDraft) { openingDraft = undefined; drawMessageBox(); return }
    const tab = draftTab()
    const directory = tab && Composer.Directory()
    if (!directory || !tab.id) return refuse("The message box is not ready yet. Try again in a moment.")
    const model = live ? composerModel() : undefined
    if (live && !model) return refuse("Choose a model for this chat, then try again.")
    const token = openingDraft = {live}
    drawMessageBox()
    const current = () => !disposed && token === openingDraft
    const finish = () => { if (current()) { openingDraft = undefined; drawMessageBox() } }
    try {
      const result = await Server.RequestAsync("POST","/api/session",{location:{directory},...(live ? {model} : {})},
        {server:"local",timeout:8})
      const id = result.json?.data?.id
      if (current() && (!result.ok || typeof id !== "string" || !id.startsWith("ses"))) {
        finish()
        return refuse("OpenCode could not open a new chat for Voice. Try again.")
      }
      if (!current() ||
          draftTab()?.id !== tab.id || directory !== Composer.Directory() ||
          (live && JSON.stringify(composerModel()) !== JSON.stringify(model))) return finish()
      const text = Composer.Text()
      const target = ctx.services.Tabs.Open({sessionId:id})
      if (!target) return finish()
      let entered = false, copied = false, restarted = false, unanswered = 0
      function ready(left) {
        if (current() && !left) {
          finish()
          return refuse("Voice did not get ready in time. Try again, or check Voice settings.")
        }
        if (!current()) return
        const chat = Sessions.Routed()
        const active = ctx.services.Tabs.List().find(t=>t.active && t.server === "local")
        if (!chat && !entered && (active?.id === tab.id || active?.id === target))
          return task.delay(0.1,()=>ready(left-1))
        if (chat?.id !== id || chat.serverId !== "local" || chat.directory !== directory ||
            active?.id !== target || active.sessionId !== id) return finish()
        if (!entered) prepare()
        entered = true
        if (Composer.Directory() === directory && Composer.Delivery() && !Composer.Composing()) {
          if (live && JSON.stringify(composerModel()) !== JSON.stringify(model)) return finish()
          if (text && !Composer.Text() && !copied) {
            copied = true
            Composer.SetText(text)
            return task.delay(0.1,()=>ready(left-1))
          }
          if (Composer.Text() !== text) return finish()
        }
        const entry = currentCapture()
        if (left%5 === 0) entries.forEach((item,k)=>{
          const probeLive = live && item.canLive === undefined
          if (!routed(item) || !trusted(item) || (item.phase && !probeLive)) return
          // Navigation readiness does not guarantee the audio module ran.
          // Replace only an unanswered document, never retry a capture.
          if (!restarted && !item.phase && !item.last && !item.busy && !item.handle &&
              !item.requested && !item.live && unanswered++ >= 3) {
            restarted = true
            close(k)
            task.defer(()=>{ if (current() && Sessions.Routed()?.id === id) prepare() })
            return
          }
          post(item,{v:1,control:"ready",probeLive})
        })
        if (!entry || !Composer.Delivery() || Composer.Composing() || Composer.Directory() !== directory ||
            entry.phase !== "idle" || (live && (!entry.canLive || !selection(entry))))
          return task.delay(0.1,()=>ready(left-1))
        if (live && JSON.stringify(selection(entry)) !== JSON.stringify(model)) return finish()
        finish()
        if (Composer.Text() === text) live ? toggleLive() : toggle()
      }
      task.delay(0.1,()=>ready(80))
    } catch {
      if (!current()) return
      finish()
      refuse("OpenCode could not open a new chat for Voice. Try again.")
    }
  }
  const refuse = reason => { ctx.services.Toast.Error("Voice could not start", reason) }
  function waitForAudio(live) {
    if (disposed || liveOn() || Composer.Composing()) return
    if (!Composer.Active() || !Composer.Delivery()) return refuse("Open a chat with its message box first, then try again.")
    prepare()
    const item = Array.from(entries.values()).find(routed)
    const tab = item && ownerTab(item)
    const model = live && item && selection(item)
    if (!item && !helperCapture) {
      // The server half may have been starting when this window opened.
      const chat = Sessions.Routed()?.id
      desktopSecret().then(() => {
        if (disposed || Sessions.Routed()?.id !== chat) return
        if (!helperCapture) return refuse("Voice is not ready. Check Voice settings, then try again.")
        live ? toggleLive() : toggle()
      })
      return
    }
    if (!item) return refuse("Voice works in chats on this computer's own server.")
    if (!tab?.id) return refuse("Open the chat in a tab, then try again.")
    if (live && !model) return refuse("Choose a model for this chat, then try again.")
    const token = openingDraft = {live}
    drawMessageBox()
    if (!helperCapture) desktopSecret().then(() => { if (helperCapture) prepare() })
    const deadline = Date.now()+8000
    function check(left) {
      if (disposed || token !== openingDraft) return
      const finish = () => { openingDraft = undefined; drawMessageBox() }
      // The press was heard. Never leave it without an answer.
      if (!left || Date.now() >= deadline || item.failed) {
        finish()
        return refuse("Voice did not get ready in time. Try again, or check Voice settings.")
      }
      if (!routed(item) || entries.get(key(item)) !== item ||
          ownerTab(item)?.id !== tab.id || !Server.IsLive() || !Server.CanWrite() ||
          !Composer.Active() || !Composer.Delivery() || Composer.Composing() ||
          Composer.Directory() !== item.directory || item.handle || item.busy ||
          item.requested || liveOn() || (live && JSON.stringify(selection(item)) !== JSON.stringify(model)))
        return finish()
      const entry = currentCapture()
      if (entry === item && (!live || item.canLive !== undefined)) {
        finish()
        if (["idle","error","live-stopped"].includes(item.phase) && (!live || item.canLive))
          live ? toggleLive() : toggle()
        else if (live && !item.canLive)
          refuse("This OpenCode server does not offer what Live needs. Dictation still works.")
        return
      }
      if (left%5 === 0 && trusted(item))
        post(item,{v:1,control:"ready",probeLive:live && item.canLive === undefined})
      task.delay(0.1,()=>check(left-1))
    }
    check(80)
  }
  function toggle() {
    if (openingDraft || (!liveOn() && !Sessions.Routed())) return activateDraft(false)
    const entry = currentCapture()
    if (!entry) return waitForAudio(false)
    if (entry.live || entry.requested) return refuse("Live has the microphone. End Live first, then dictate.")
    if (entry.phase === "opening" || entry.phase === "finishing")
      return ctx.services.Toast.Info("Voice", entry.phase === "opening" ? "The microphone is still starting." : "Your words are still being written.")
    command(entry, entry.phase === "recording" ? "finish" : "start")
  }
  ctx.AddCommand({ id: "dictate", title: "Toggle dictation", bind: "ctrl+alt+v", run: toggle })
  function endLive() {
    const sounds = soundOn()
    entries.forEach(entry => {
      if (!entry.live && !entry.requested) return
      entry.requested = false
      if (trusted(entry)) command(entry, "end-live", { sounds })
      entry.generation++
      cancel(entry)
      entry.phase = "idle"
    })
    refreshAudio()
  }
  const liveOn = () => Array.from(entries.values()).some(entry => entry.live)
  function toggleLive() {
    if (liveOn() || Array.from(entries.values()).some(item => item.requested)) return endLive()
    if (openingDraft || !Sessions.Routed()) return activateDraft(true)
    const entry = currentCapture()
    if (!entry || entry.canLive === undefined) return waitForAudio(true)
    if (!entry.canLive) return refuse("This OpenCode server does not offer what Live needs. Dictation still works.")
    if (!["idle", "live-stopped", "error"].includes(entry.phase)) return refuse("Finish the dictation first, then start Live.")
    if (entry.busy || entry.handle || ending) return refuse("Voice is still closing the last recording. Try again in a moment.")
    if (!Composer.Delivery()) return refuse("The message box is not ready yet. Try again in a moment.")
    if (!selection(entry)) return refuse("Choose a model for this chat, then try again.")
    liveSound = true
    entry.requested = true
    command(entry, "live", { sounds:soundOn() })
  }
  ctx.AddCommand({ id: "live", title: "Toggle Live conversation", bind: "ctrl+alt+l", run: toggleLive })
  // Toolbar clicks are distinct from shortcuts. A draft can change between
  // painting the waveform and delivery of a click. Never emulate Send.
  function toolbarAction(mic) {
    if (!liveOn() && !Sessions.Routed()) {
      if (!mic && (!draftTab() || composerControls(Composer.Text(), false, false).right !== "live")) return
      return activateDraft(!mic)
    }
    const entry = currentCapture()
    // Not ready is not a reason to ignore a press: wait for it, or say why.
    if (!entry && Composer.Active() && !Composer.Composing()) {
      if (mic) return toggle()
      if (composerControls(Composer.Text(), false, false).right === "live") toggleLive()
      return
    }
    // A second press while Live connects takes it back, as its label says.
    if (entry?.requested) return mic ? undefined : endLive()
    if (!entry || !Composer.Active() || Composer.Composing() || Composer.Directory() !== entry.directory) return
    if (!Composer.Delivery()) return refuse("The message box is not ready yet. Try again in a moment.")
    const state = composerControls(Composer.Text(), entry.live, entry.phase === "recording")
    if (mic) {
      if (state.mic !== "mute") return toggle()
      command(entry, entry.muted ? "unmute" : "mute")
    } else if (state.right === "live") toggleLive()
  }
  ctx.AddCommand({ id: "settings", title: "Voice settings", bind: "ctrl+alt+s", slash: { name: "voices" }, run: settings })
  let refreshTimePending = false
  function liveInfo() {
    const entry = liveOwner()
    if (!entry) return "Off. Final speech goes to the selected model, which may be remote."
    if (!trusted(entry)) return "Voice disconnected. End Live and try again."
    if (!entry.clock) return "Connecting to the microphone…"
    if (!entry.muted && !refreshTimePending) {
      refreshTimePending = true
      task.delay(1, () => {
        refreshTimePending = false
        if (!disposed && liveOwner()?.clock) page.Refresh()
      })
    }
    return "Local speech · " + (entry.muted ? "Mic paused at " : "Mic time ") +
      entry.clock.text() + ". Model usage unavailable."
  }
  const introduced = ctx.services.Store.Value("voiceIntroSeen", false)
  let showGuide = false, browsing = false
  function guideRows() {
    if (liveOn() || (introduced.Get() && !showGuide)) return []
    return [ui.settingsList({ key: "guide", title: "Getting started" }, [
      ...[
        ["Interrupt a reply", "Speak during Live to stop playback. Model work continues."],
        ["Choose a voice", "Preview local voices before starting a conversation."],
        ["Stay in this chat", "Live follows this chat’s instructions. Check important answers."],
        ["Keep audio on this PC", "Calls aren’t recorded. Live sends final text to the selected model, which may be remote."],
      ].map(([title, description], i) => ui.settingsRow({id:"guide-"+i, title, description})),
      ui.settingsRow({id:"guide-done", title:"Ready to try Voice?", description:"Continue without turning on the microphone."},
        ui.button({key:"continue", text:"Continue", variant:"contrast", onPress() {
          introduced.Set(true)
          showGuide = false
          page.Refresh()
        }})),
    ])]
  }
  const languages = {"en-us":"US English","en-gb":"British English","pt-br":"Brazilian Portuguese",
    cmn:"Mandarin",es:"Spanish","fr-fr":"French",hi:"Hindi",it:"Italian",ja:"Japanese"}
  function pickerRows() {
    const options = [...clones, ...release.voices]
    const index = options.findIndex(item => item.value === voice.Get())
    const selected = options[index]
    function move(step) {
      const next = options[index + step]
      if (next && selected && selected.value === voice.Get()) voice.Set(next.value)
    }
    return [
      ui.settingsRow({ id:"voice", title:"Reading voice", description: selected ?
        (cloned() ? "Local clone" : languages[selected.lang] || "Local voice") +
          " · " + (index+1) + " of " + options.length : "Choose an available voice." },
        ui.select({ key:"voice", options:options.map(({value,label})=>({value,label})), value:voice.Get(),
          onChange: e => { if (options.some(v => v.value === e.value)) voice.Set(e.value) } })),
      ui.settingsRow({id:"browse", title:"Browse voices", description:"Your selection saves automatically."},
        ui.row({gap:8}, [
          ui.button({key:"previous",text:"Previous",variant:"neutral",disabled:index<=0,onPress:()=>move(-1)}),
          ui.button({key:"next",text:"Next",variant:"neutral",disabled:index<0 || index>=options.length-1,onPress:()=>move(1)}),
          ui.button({key:"done",text:"Done",variant:"neutral",onPress() {
            if (player?.preview) stopAudio()
            browsing = false
            page.Refresh()
          }}),
        ])),
    ]
  }
  const IDLE_OPTIONS = [
    { value: "5", label: "5 minutes", minutes: 5 },
    { value: "10", label: "10 minutes", minutes: 10 },
    { value: "15", label: "15 minutes", minutes: 15 },
    { value: "30", label: "30 minutes", minutes: 30 },
    { value: "60", label: "60 minutes", minutes: 60 },
    { value: "off", label: "Off (never unload)", minutes: 0 },
  ]
  const idle = ctx.services.Store.Value("idleMinutes", "30")
  const idleOption = () => IDLE_OPTIONS.find(option => option.value === String(idle.Get())) ||
    IDLE_OPTIONS.find(option => option.value === "30")
  let idleSaving = false, idleNote = ""
  function idleDescription() {
    if (idleSaving) return "Updating the idle limit…"
    if (idleNote) return idleNote
    return "Free memory after the local speech models sit unused for this long. They reload on the next use. Off keeps them loaded until you unload them."
  }
  async function setIdle(value) {
    const option = IDLE_OPTIONS.find(item => item.value === value)
    if (!option || idleSaving) return
    if (!Server.IsLocal() || !Server.IsLive() || !Server.CanWrite()) {
      idleNote = "Reconnect to the local server to change when voice models unload."
      ctx.services.Toast.Error(idleNote)
      page.Refresh()
      return
    }
    idleSaving = true
    idleNote = ""
    page.Refresh()
    try {
      const result = await request({ op: "set-idle", minutes: option.minutes })
      if (disposed) return
      if (!result.ok || !result.json || typeof result.json !== "object")
        throw Error("Voice unavailable")
      if (result.json.ok !== true) {
        if (result.json.saved === true) {
          idle.Set(option.value)
          idleNote = "Idle limit saved. Running voice models update on their next start."
          ctx.services.Toast.Info(idleNote)
          return
        }
        throw Error(typeof result.json.error === "string" ? result.json.error : "Could not update")
      }
      idle.Set(option.value)
      idleNote = option.minutes === 0
        ? "Voice models stay loaded until you unload them."
        : `Voice models unload after ${option.minutes} minutes without use.`
      ctx.services.Toast.Success(option.minutes === 0
        ? "Voice models stay loaded."
        : `Voice models unload after ${option.minutes} minutes without use.`)
    } catch {
      if (!disposed) {
        idleNote = "Could not save when voice models unload. Try again."
        ctx.services.Toast.Error(idleNote)
      }
    } finally {
      if (!disposed) {
        idleSaving = false
        page.Refresh()
      }
    }
  }

  let unloading = false, unloadNote = ""
  function captureActive() {
    if (liveOn()) return true
    return Array.from(entries.values()).some(entry => entry.requested ||
      ["opening", "recording", "finishing", "live"].includes(entry.phase) || !!entry.handle)
  }
  function unloadBlocked() {
    return unloading || !!player || captureActive()
  }
  function unloadDescription() {
    if (unloading) return "Unloading voice models…"
    if (player) return "Stop playback before unloading voice models."
    if (captureActive()) return "End Live or finish dictation before unloading voice models."
    if (unloadNote) return unloadNote
    return "Unload the local speech models. They reload the next time you use Voice."
  }
  async function unloadNow() {
    if (unloadBlocked()) return
    if (!Server.IsLocal() || !Server.IsLive() || !Server.CanWrite()) {
      ctx.services.Toast.Error("Reconnect to the local server to unload voice models.")
      return
    }
    unloading = true
    unloadNote = ""
    page.Refresh()
    try {
      const result = await request({ op: "unload" })
      if (disposed) return
      if (!result.ok || !result.json || typeof result.json !== "object")
        throw Error("Voice unavailable")
      if (result.json.ok === true) {
        const unloaded = Array.isArray(result.json.unloaded) ? result.json.unloaded : []
        unloadNote = unloaded.length
          ? "Voice models unloaded. They reload on the next use."
          : "No voice models were loaded."
        ctx.services.Toast.Success(unloadNote)
      } else if (result.json.error === "busy") {
        unloadNote = "End Live or stop playback before unloading voice models."
        ctx.services.Toast.Info(unloadNote)
      } else throw Error("Could not unload")
    } catch {
      if (!disposed) {
        unloadNote = "Could not unload voice models. Try again."
        ctx.services.Toast.Error(unloadNote)
      }
    } finally {
      if (!disposed) {
        unloading = false
        page.Refresh()
      }
    }
  }
  const page = ctx.AddSettingsPage({
    id: "voice", title: "Voice", description: "Dictation adds text to the current chat without sending it.",
    entries: [{ id: "live", title: "Live conversation", keywords: "voice shortcuts" },
      { id: "voice", title: "Reading voice", keywords: "voice library" }],
    render() {
      pageFrame++
      return ui.col({ gap: 16 }, [
      ...guideRows(),
      ui.settingsList({ key: "read-aloud", title: "Read aloud" }, [
      ui.settingsRow({ id: "read", title: "Read replies aloud", description: "Speak new replies locally in this chat window." },
        ui.switch({ key: "read", checked: enabled.Get(), onChange: e => setSound(e.checked) })),
      ...(browsing ? pickerRows() : [ui.settingsRow({id:"voice",title:"Reading voice",
        description: cloned() ? "A local clone. Press to browse every voice." : "Press to browse and preview every local voice."},
        ui.button({key:"browse", text:[...clones,...release.voices].find(v=>v.value===voice.Get())?.label || "Choose a voice",
          variant:"neutral",onPress(){ browsing=true; page.Refresh() }}))]),
      ui.settingsRow({ id: "preview", title: "Local playback", description: playbackError ? "Speech unavailable. Try again." :
        !player ? "Listen to the selected voice." : player.paused ? "Paused" : player.playing ? "Playing" : "Preparing audio…" },
        ui.button({ key: "preview", text: player ? "Stop" : "Preview",
          variant: !liveOn() && (!introduced.Get() || showGuide) ? "neutral" : "contrast", onPress: () => sample(true) })),
      ui.settingsRow({ id: "clones", title: "Local clones",
        description: loadingClones ? "Updating library…" : cloneError ? "Library unavailable. Stop playback and retry." :
          confirmClone ? "Delete the selected clone and its recording?" :
          clones.length ? "Choose a clone under Reading voice." : "No saved clones on this PC. Clones recorded in the terminal Voice settings appear here." },
        ui.row({gap: 8}, [
          ui.button({key:"refresh", text: confirmClone ? "Cancel" : "Refresh", variant:"neutral", disabled:loadingClones,
            onPress() { if (confirmClone) { confirmClone = undefined; page.Refresh() } else library() }}),
          ...(cloned() ? [ui.button({key:"remove", text: confirmClone ? "Delete clone" : "Remove", variant: confirmClone ? "danger" : "neutral",
            disabled:loadingClones || !!player || cloneError, onPress() {
              if (confirmClone) library(confirmClone)
              else { confirmClone = voice.Get(); page.Refresh() }
            }})] : []),
        ])),
      ]),
      ui.settingsList({ key: "models", title: "Speech models" }, [
      ui.settingsRow({ id: "idle", title: "Unload when idle",
        description: idleDescription() },
        ui.select({ key: "idle", label: "Unload voice models when idle", disabled: idleSaving,
          options: IDLE_OPTIONS.map(({ value, label }) => ({ value, label })),
          value: idleOption().value,
          onChange: event => { if (event && typeof event.value === "string") void setIdle(event.value) } })),
      ui.settingsRow({ id: "unload", title: "Free memory now", description: unloadDescription() },
        ui.button({ key: "unload", text: unloading ? "Unloading…" : "Unload now", variant: "neutral",
          disabled: unloadBlocked(), onPress: () => { void unloadNow() } })),
      ]),
      ui.settingsList({ key: "live", title: "Live conversation" }, [
      // End Live shows only while Live is on: a disabled button that can never be pressed here says nothing.
      ui.settingsRow({ id: "live", title: "Status", description: liveInfo() },
        liveOn() ? ui.button({ key: "end-live", text: "End Live", variant: "neutral", onPress: endLive }) : undefined),
      ...(introduced.Get() && !showGuide && !liveOn() ? [ui.settingsRow({id:"guide",title:"Using Voice",
        description:"Tips for Live, voices and keeping audio on this PC."},
        ui.button({key:"help",text:"Show guide",variant:"neutral",onPress(){showGuide=true; page.Refresh()}}))] : []),
      ]),
      ui.settingsList({ key: "shortcuts", title: "Shortcuts" },
        [["dictate","Dictation"],["live","Live conversation"],["sound","Read aloud"],["settings","Voice settings"]]
        .map(([key, name]) => ui.settingsRow({ id: "shortcut-" + key, title: name },
          ui.text(ctx.services.Commands.Keybind("tui-voice." + key) || "Not assigned")))),
      ])
    },
  })
  enabled.Changed.Connect(applySound)
  voice.Changed.Connect(() => { confirmClone = undefined; stopAudio(); page.Refresh() })
  library()
  let session, since, streaming, thinking = false
  const spoken = new Set()
  // Menu callbacks can arrive after a tab switch or a transcript rewrite.
  // The menu payload alone is not authority to copy or speak anything.
  const ratings = ctx.services.Store.Value("localReplyRatings", [])
  function historyFor(id) {
    // A failed read isn't an empty transcript. Leave the stream cursor
    // intact for the next change event or retained-tab refresh.
    try {
      const list = Timeline.Turns(id)
      if (Array.isArray(list)) return list
    } catch {}
  }
  function publicReply(id, context) {
    const chat = Sessions.Routed()
    if (disposed || !chat || chat.serverId !== "local" || !Server.IsLocal() ||
        !id || context?.role !== "assistant" || context.sessionId !== chat.id ||
        context.messageId !== id || typeof context.text !== "string" || !context.text.trim()) return
    if (context.replyState === undefined) {
      const turn = historyFor(chat.id)?.find(item => item?.messageId === id)
      if (turn?.role !== "assistant" || !turn.completed || turn.text !== context.text) return
    } else if (context.replyState !== "settled") return
    return {text:context.text, key:JSON.stringify([chat.serverId,chat.directory,chat.id,id])}
  }
  function replyAction(id, title, action, visible = () => true) {
    ctx.AddMenuItem({id, title, menu:"session.message",
      when(message, context) {
        const reply = publicReply(message, context)
        return !!reply && visible(reply)
      },
      run(message, context) {
        const reply = publicReply(message, context)
        if (!reply || !visible(reply)) return ctx.services.Toast.Error("Reply changed. Open its menu again.")
        action(reply)
      },
    })
  }
  replyAction("copy-reply", "Copy reply for sharing", reply => {
    try { ctx.services.System.CopyText(reply.text) }
    catch { return ctx.services.Toast.Error("Could not copy this reply.") }
    ctx.services.Toast.Success("Reply copied. Nothing was uploaded.")
  })
  replyAction("read-reply", "Read reply aloud", reply => {
    if (liveOn() || player || !Server.IsLive() || !Server.CanWrite())
      return ctx.services.Toast.Info("End Live or stop playback and reconnect before reading.")
    speak(reply.text, false, undefined, reply.key)
  }, () => !liveOn() && !player)
  replyAction("stop-reply", "Stop reading", () => stopAudio(), reply => player?.selected === reply.key && !liveOn())
  const rating = reply => ratings.Get().find(item => item.key === reply.key)?.value
  for (const [value,title] of [["up","Helpful"],["down","Not helpful"],["clear","Remove rating"]]) {
    replyAction("rate-"+value, title+" (private)", reply => {
      const next = ratings.Get().filter(item => item.key !== reply.key)
      if (value !== "clear") next.push({key:reply.key,value})
      ratings.Set(next)
      ctx.services.Toast.Success(value === "clear" ? "Rating removed" : title+" · saved locally")
    }, reply => value === "clear" ? !!rating(reply) : rating(reply) !== value)
  }
  function turns(initial) {
    const owner = liveOwner()
    const chat = owner ? {id:owner.sessionId,serverId:"local"} : Sessions.Routed()
    const wasThinking = thinking
    thinking = false
    if (initial || session !== chat?.id) {
      session = chat?.id
      since = Date.now()
      streaming = undefined
      initial = true
    }
    if (!chat || chat.serverId !== "local" || !Server.IsLocal()) {
      if (wasThinking) redrawVoice()
      return
    }
    const list = historyFor(chat.id)
    if (!list) {
      if (wasThinking) redrawVoice()
      return
    }
    const turn = list[list.length - 1]
    thinking = !!(turn?.role === "assistant" && turn.messageId && !turn.completed && liveOn())
    if (thinking !== wasThinking) redrawVoice()
    if (stream && (stream.owner !== owner || stream.id !== turn?.messageId)) stopAudio()
    if (!turn || turn.role !== "assistant" || !turn.messageId) return
    if (!turn.completed) streaming = turn.messageId
    if (owner && !initial && owner.phase === "live" && !player?.preview &&
        (stream || (soundOn() && !spoken.has(turn.messageId) && turn.text &&
          (!turn.completed || streaming === turn.messageId || turn.timestamp > since)))) {
      if (!stream) {
        stopAudio()
        spoken.add(turn.messageId)
        if (spoken.size > 128) spoken.delete(spoken.values().next().value)
        stream = {id:turn.messageId,key:owner.handle,owner,prefix:""}
      }
      const text = turn.text || ""
      const final = !!turn.completed
      if (stream.final || (stream.last === text && !final)) return
      stream.last = text
      stream.final = final
      stream.next = {text,final}
      drainStream(stream)
      return
    }
    if (!turn.completed) return
    if (!turn.text || spoken.has(turn.messageId)) return
    // History can populate after navigation. Never treat hydration as
    // new speech, including when the host cannot supply a timestamp.
    if (initial || (streaming !== turn.messageId && !(turn.timestamp > since))) return
    spoken.add(turn.messageId)
    if (spoken.size > 128) spoken.delete(spoken.values().next().value)
    // A Live chat's replies belong to Live: one that was muted there is not read by ordinary read-aloud either.
    if (enabled.Get() && !owner && !player?.preview && !player?.selected) speak(turn.text, false, turn.messageId)
  }
  // Desktop updates background transcripts without notifying the routed
  // timeline. Keep one local read pending, even when the mic is muted.
  let pendingTurnRead = false
  function followRetained() {
    const owner = liveOwner()
    if (!owner || !retained(owner) || pendingTurnRead) return
    pendingTurnRead = true
    task.delay(0.3, () => {
      pendingTurnRead = false
      if (disposed) return
      if (liveOwner() === owner && retained(owner)) turns(false)
      followRetained()
    })
  }
  if (Timeline && Timeline.Changed) {
    turns(true)
    Timeline.Changed.Connect(() => turns(false))
    if (Sessions.RoutedChanged) Sessions.RoutedChanged.Connect(() => {
      if (liveOwner()) {
        followRetained()
        return turns(false)
      }
      stopAudio()
      turns(true)
    })
  }
  if (ctx.services.Tabs?.Changed?.Connect) ctx.services.Tabs.Changed.Connect(prepare)
  Sessions.RoutedChanged.Connect(prepare)
  prepare()
  desktopSecret().then(() => { if (helperCapture) prepare() })
  if (Embeds.Available()) Embeds.Message.Connect((embed, data) => {
    // The page cannot record here, so it gets no say in a call.
    // Its first message means it has loaded: show it the current state.
    if (helperCapture) {
      entries.forEach(entry => { if (entry.embed === embed && data?.op === "phase") show(entry) })
      return
    }
    entries.forEach((entry, k) => {
      if (entry.embed === embed) message(k, entry, data).catch(() => cancel(entry))
    })
  })
  if (Embeds.Available()) Embeds.Changed.Connect(embed => {
    if (disposed) return
    entries.forEach(entry => { if (entry.embed === embed) redrawVoice() })
    redraw(embed)
  })
  drawMessageBox()
  ctx.Disposing.Connect(() => {
    disposed = true
    drawMessageBox()
    hideFloat()
    stopAudio()
    pending.clear()
    entries.forEach((_, k) => close(k))
  })
})
