// Isolated Chromium headless shell only. No installed browser or Desktop profile.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { basename, extname, join } from "node:path"

const [, , release, shell] = process.argv
assert.match(basename(shell), /^chrome-headless-shell(?:\.exe)?$/)
const receipt = JSON.parse(readFileSync(join(release, "release.json")))
const assets = new Map()
for (const [name, digest] of Object.entries(receipt.sha256)) {
  if (!name.startsWith("web/")) continue
  const data = readFileSync(join(release, name))
  assert.equal(createHash("sha256").update(data).digest("hex"), digest)
  assets.set(name.slice(3), data)
}
const types = { ".html": "text/html", ".js": "text/javascript", ".wasm": "application/wasm",
  ".css": "text/css", ".webmanifest": "application/manifest+json", ".png": "image/png" }
const server = createServer((req, res) => {
  const data = assets.get(req.url)
  if (!data || req.method !== "GET") return res.writeHead(404).end()
  res.writeHead(200, { "Content-Type": types[extname(req.url)] || "application/octet-stream" }).end(data)
})
const profile = mkdtempSync(join(tmpdir(), "voice-rust-"))
let child, closed
try {
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  child = spawn(shell, ["--headless", "--remote-debugging-pipe", `--user-data-dir=${profile}`,
    "--disable-background-networking", "--disable-gpu", "--mute-audio", "about:blank"],
    { windowsHide: true, stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] })
  closed = once(child, "close")
  let id = 0, buffer = "", sessionId
  const pending = new Map(), errors = []
  child.stdio[4].setEncoding("utf8").on("data", chunk => {
    const messages = (buffer + chunk).split("\0")
    buffer = messages.pop()
    for (const message of messages) {
      const event = JSON.parse(message)
      if (event.method === "Runtime.exceptionThrown") errors.push(event.params.exceptionDetails.text)
      pending.get(event.id)?.(event)
    }
  })
  function send(method, params = {}) {
    const key = ++id
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error(`Timeout: ${method}`)), 10000)
      pending.set(key, event => {
        clearTimeout(timer)
        pending.delete(key)
        if (event.error) reject(Error(event.error.message))
        else resolve(event.result)
      })
      child.stdio[3].write(JSON.stringify({ id: key, sessionId, method, params }) + "\0")
    })
  }
  console.log(receipt.revision, assets.size, "verified web assets", (await send("Browser.getVersion")).product)
  const { targetId } = await send("Target.createTarget", { url: "about:blank" })
  sessionId = (await send("Target.attachToTarget", { targetId, flatten: true })).sessionId
  await send("Runtime.enable")
  await send("Network.enable")
  await send("Network.setBypassServiceWorker", { bypass: true })
  await send("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/index.html` })
  async function evaluate(expression) {
    const value = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })
    assert.equal(value.exceptionDetails, undefined, value.exceptionDetails?.exception?.description)
    return value.result.value
  }
  const state = await evaluate(`(async () => {
    const visible = s => [...document.querySelectorAll(s)].filter(el => el.getClientRects().length)
    for (let i=0; i<100 && !visible("h1").length; i++) await new Promise(r => setTimeout(r,50))
    const steps = []
    for (const label of ["Continue","How it works","Continue",null]) {
      await new Promise(requestAnimationFrame)
      steps.push([visible("h1").map(el => el.innerText),localStorage.getItem("tui-voice.intro.v1")])
      if (label) visible("button").find(el => el.innerText === label).click()
    }
    return {steps, wasm:performance.getEntriesByType("resource").filter(e => e.name.endsWith(".wasm")).map(e=>[new URL(e.name).pathname,e.decodedBodySize])}
  })()`)
  console.log(JSON.stringify(state))
  assert.deepEqual(state.steps, [[["Talk with your chat"], null], [["Live is off"], "1"],
    [["Talk with your chat"], "1"], [["Live is off"], "1"]])
  assert.deepEqual(state.wasm, [...assets].filter(([k]) => k.endsWith(".wasm")).map(([k,v]) => [k,v.length]))
  assert.equal(state.wasm.length, 1)
  assert.deepEqual(errors, [])
  sessionId = undefined
  await send("Browser.close")
} finally {
  server.close()
  server.closeAllConnections()
  if (child) {
    const timer = setTimeout(() => child.kill(), 3000)
    try { await closed } finally { clearTimeout(timer) }
  }
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
  console.log("Private browser profile removed; loopback server closed")
}
