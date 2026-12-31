// Reply sound and the window's connection to Voice's server half. No drawing and no chat state.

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

// `adopt` receives the server half's first status.
function voiceTransport({ Server, Sessions, http }, adopt) {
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
        const Http = http()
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
  return { desktopSecret, request }
}
module.exports = { decodeClip, envelope, voiceTransport }
