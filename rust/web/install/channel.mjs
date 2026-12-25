// Same-origin native mount only. Pairing is handled by the host before
// opening this channel. No credential is stored in the URL or in storage.
export function draftChannel(base, request = fetch) {
  const endpoint = new URL("./channel/", base)
  if (endpoint.protocol !== "https:" || endpoint.pathname === "/channel/")
    throw Error("Missing private Voice mount")
  return async signal => {
    const key = crypto.randomUUID()
    async function send(op, body = new Uint8Array(), timeout = 10000) {
      const deadline = AbortSignal.timeout(timeout)
      const response = await request(new URL(op, endpoint), {
        method: "POST", mode: "same-origin", credentials: "same-origin",
        redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/octet-stream", "X-Voice-Run": key },
        body, signal: op === "cancel" ? deadline : AbortSignal.any([signal, deadline]),
        keepalive: op === "cancel",
      })
      if (!response.ok) throw Error("Voice connection unavailable")
      return response
    }
    let closing
    function cancel() {
      signal.removeEventListener("abort", lost)
      return closing ??= send("cancel").then(() => {})
    }
    function lost() { void cancel().catch(() => {}) }
    signal.throwIfAborted()
    signal.addEventListener("abort", lost, { once: true })
    try {
      const { run, turn } = await (await send("start")).json()
      if (!/^\d{1,20}$/.test(run) || turn !== "1") throw Error("Invalid Voice channel")
      return {
        run, turn, cancel,
        async push(packet) { await send("frame", packet) },
        async finish() {
          const { text } = await (await send("finish", undefined, 170000)).json()
          if (typeof text !== "string") throw Error("Invalid Voice reply")
          signal.removeEventListener("abort", lost)
          return text
        },
      }
    } catch (error) { lost(); throw error }
  }
}
