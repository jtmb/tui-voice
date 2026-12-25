import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { voiceMount, voicePath } from "../src/voice_mount.ts"
import { nativeDraft } from "../src/native_draft.ts"
import { draftChannel } from "../rust/web/install/channel.mjs"
import { voicePairing } from "../src/voice_pairing.ts"
import { nativeVoiceFactory, nativeVoiceRequest } from "../src/native_request.ts"
import { registerVoice, bindVoiceHost } from "../src/register_voice.ts"

const origin = "https://voice.example"
const base = new URL(voicePath, origin)
const root = new URL("../rust/web/", import.meta.url)
const paired = () => ({ principal: "phone", origin })
const asset = bytes => ({ bytes, sha256: createHash("sha256").update(bytes).digest("hex") })
const wasm = "tui-voice-web-abcd_bg.wasm"

test("native server lifetime binds redemption and assets to one configured authority", async () => {
  const make = nativeVoiceFactory(origin, install(), {})
  const host = make(async () => undefined)
  const other = make(async () => undefined)
  try {
    const headers = { host: base.host, accept: "application/json", "sec-fetch-site": "same-origin" }
    const request = { method: "GET", url: "/auth/connect/fixture", headers }
    assert.equal(host.paired({ ...request, headers: { ...headers, host: "other.invalid" } }), undefined)
    const cookie = host.paired(request).split(";")[0]
    const input = { ...request, url: voicePath, headers: { ...headers, cookie }, body: () => assert.fail() }
    assert.equal((await host.handle(input)).status, 200)
    assert.equal((await other.handle(input)).status, 403)
    assert.equal((await host.handle({ ...input, headers: { ...input.headers, host: "other.invalid" } })).status, 403)
  } finally {
    await Promise.all([host.dispose(), other.dispose()])
  }
})

test("native request boundary preserves raw routing and bounds chunked input", async t => {
  const registration = registerVoice(origin, install(), {}, async () => assert.fail(), async () => undefined)
  t.after(() => registration.dispose())
  const route = nativeVoiceRequest(origin, registration)
  const headers = new Headers()
  registration.onPaired(new Request(origin + "/auth/connect/fixture", {
    headers: { accept: "application/json", "sec-fetch-site": "same-origin" },
  }), headers)
  const input = { url: voicePath, method: "GET", headers: {
    cookie: headers.get("set-cookie").split(";")[0], origin,
  }, body: () => assert.fail() }
  assert.equal((await route(input)).status, 200)
  assert.equal(await route({ ...input, url: "/api/info" }), undefined)
  for (const path of ["../info", "%2e%2e/info", "/install/apple.png", "index.html?x=1"])
    assert.equal((await route({ ...input, url: voicePath + path })).status, 404)
  let consumed = 0
  const result = await route({ ...input, method: "POST", url: voicePath + "channel/frame",
    async *body() {
      for (let i = 0; i < 10; i++) { consumed++; yield new Uint8Array(2048) }
    },
  })
  assert.equal(result.status, 413)
  assert.equal(consumed, 2)
})

test("registration keeps native pairing distinct from plain successful responses", async () => {
  const registration = registerVoice(origin, install(), {}, async () => Response.json({}), async () => undefined)
  const request = new Request(origin + "/auth/connect/fixture", {
    headers: { accept: "application/json", "sec-fetch-site": "same-origin" },
  })
  assert.equal((await registration.handle(request)).headers.has("set-cookie"), false)
  assert.equal((await registration.handle(new Request(base))).status, 403)
  const headers = new Headers()
  assert.equal(registration.onPaired(new Request(base), headers), false)
  assert.equal(registration.onPaired(request, headers), true)
  const cookie = headers.get("set-cookie").split(";")[0]
  const home = new Request(base, { headers: { cookie } })
  assert.equal((await registration.handle(home)).status, 200)
  await registration.dispose()
  assert.equal((await registration.handle(home)).status, 403)
})

test("native remote-access denial or policy failure revokes Voice without intercepting other APIs", async t => {
  let policy = "allow"
  let cancelled = 0
  const mount = voiceMount(origin, install(), nativeDraft(origin, () => ({
    async write() {}, async finish() { assert.fail("unexpected drain") }, async cancel() { cancelled++ },
  })))
  const registration = bindVoiceHost(origin, mount, async () => new Response("native"), async () => {
    if (policy === "error") throw Error("unavailable")
    return policy === "deny" ? "managed denial" : undefined
  })
  t.after(() => registration.dispose())
  for (const reason of ["deny", "error"]) {
    const headers = new Headers()
    assert.ok(registration.onPaired(new Request(origin + "/auth/connect/fixture", {
      headers: { accept: "application/json", "sec-fetch-site": "same-origin" },
    }), headers))
    const home = new Request(base, { headers: { cookie: headers.get("set-cookie").split(";")[0] } })
    assert.equal((await registration.handle(home)).status, 200)
    const start = await registration.handle(new Request(new URL("channel/start", base), {
      method: "POST", headers: { cookie: home.headers.get("cookie"), origin,
        "content-type": "application/octet-stream", "content-length": "0", "x-voice-run": crypto.randomUUID() },
    }))
    assert.equal(start.status, 200)
    const before = cancelled
    policy = reason
    assert.equal((await registration.handle(home)).status, 403)
    assert.equal(cancelled, before + 1)
    assert.deepEqual(registration.active(), [])
    assert.equal(await (await registration.handle(new Request(origin + "/api/info"))).text(), "native")
    policy = "allow"
    assert.equal((await registration.handle(home)).status, 403)
  }
})

test("pairing success hook scopes grants; revocation stops only its owner; native routes unchanged", async t => {
  let clock = 0, cancels = 0
  const mount = voiceMount(origin, install(), nativeDraft(origin, () => ({
    async write() {}, async finish() {}, async cancel() { cancels++ },
  })))
  const pairing = voicePairing(origin, mount, () => clock)
  t.after(() => pairing.dispose())
  const original = new Response("unchanged", { headers: { "content-security-policy": "sandbox allow-scripts" } })
  const handle = pairing.wrap(async () => original)
  assert.equal(await handle(new Request(origin + "/api/artifact")), original)
  const redeem = (accept = "application/json") => {
    const headers = new Headers()
    pairing.paired(new Request(origin + "/auth/connect/fixture", {
      headers: { accept, "sec-fetch-site": "same-origin" },
    }), headers)
    const value = headers.get("set-cookie")
    assert.match(value, /Secure; HttpOnly; SameSite=Strict; Path=\/api\/voice\/; Max-Age=900/)
    return value.split(";")[0]
  }
  assert.throws(() => redeem("text/html"))
  const first = redeem(), second = redeem()
  const [a, b] = pairing.active()
  assert.notEqual(a, b)
  const read = cookie => handle(new Request(base, { headers: { cookie } }))
  assert.equal((await read("")).status, 403)
  assert.equal((await read(first + "; " + second)).status, 403)
  assert.equal((await read(first)).status, 200)
  const start = await handle(new Request(new URL("channel/start", base), {
    method: "POST", headers: { cookie: first, origin, "content-type": "application/octet-stream",
      "content-length": "0", "x-voice-run": crypto.randomUUID() },
  }))
  assert.equal(start.status, 200)
  await pairing.revoke(b)
  assert.equal(cancels, 0)
  await pairing.revoke(a)
  assert.equal(cancels, 1)
  assert.equal((await read(first)).status, 403)
  const third = redeem()
  clock = 900000
  assert.equal((await read(third)).status, 403)
  assert.deepEqual(pairing.active(), [])
})
function install() {
  const files = new Map()
  for (const path of ["index.html", "voice-worker.js", "voice.css",
    ...readdirSync(new URL("install/", root)).map(name => `install/${name}`)])
    files.set(path, asset(readFileSync(new URL(path, root))))
  files.set(wasm, asset(Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)))
  files.set("tui-voice-web-abcd.js", asset(Buffer.from("export {}")))
  return files
}

test("only intact registered files are mounted; paired binary GET and HEAD match", async t => {
  const registry = nativeDraft(origin, () => assert.fail())
  const files = install()
  const mount = voiceMount(origin, files, registry)
  t.after(() => mount.dispose())
  const get = (path, init, verify = paired) => mount.handle(new Request(new URL(path, base), init), verify)
  for (const path of ["", wasm, "install/voice.webmanifest", "voice-worker.js"]) {
    assert.equal((await get(path, {}, () => undefined)).status, 403)
    assert.equal((await get(path, { headers: { "sec-fetch-site": "cross-site" } })).status, 403)
  }
  for (const path of ["unknown.js", "/api/info", "../artifact", "install/", wasm + "?v=1"])
    assert.equal((await get(path)).status, 404)
  assert.equal((await get("", { method: "POST" })).status, 405)
  assert.match(await (await get("")).text(), /name="voice-channel" content="native-v1"/)
  assert.equal((await get("voice-worker.js")).headers.get("service-worker-allowed"), voicePath)
  assert.equal((await get("install/voice.webmanifest")).headers.get("content-type"), "application/manifest+json")
  const head = await get(wasm, { method: "HEAD" })
  assert.equal(head.body, null)
  assert.equal(head.headers.get("content-length"), "8")
  files.get(wasm).bytes.fill(0)
  const response = await get(wasm)
  assert.equal(response.headers.get("content-type"), "application/wasm")
  await WebAssembly.compileStreaming(response)
  assert.throws(() => voiceMount(origin, files, registry), /integrity/)
  files.delete(wasm)
  assert.throws(() => voiceMount(origin, files, registry), /Incomplete/)
  files.set("extra.js", asset(Buffer.from("secret")))
  assert.throws(() => voiceMount(origin, files, registry), /Invalid Voice asset/)
})

test("private mount routes paired drafts only and releases capture on shutdown", async () => {
  let cancelled = 0
  const mount = voiceMount(origin, install(), nativeDraft(origin, (_, __, emit) => ({
    async write() {}, async finish() { emit({ ok: true, text: "draft only" }) },
    async cancel() { cancelled++ },
  })))
  let verify = () => undefined
  const connect = draftChannel(base, (url, init) => {
    const req = new Request(url, init)
    req.headers.set("origin", origin)
    req.headers.set("content-length", String(init.body.length))
    return mount.handle(req, verify)
  })
  const signal = new AbortController().signal
  await assert.rejects(connect(signal))
  verify = paired
  const link = await connect(signal)
  await link.push(new Uint8Array(29))
  assert.equal(await link.finish(), "draft only")
  await connect(signal)
  await mount.dispose()
  assert.equal(cancelled, 1)
  assert.equal((await mount.handle(new Request(base), paired)).status, 404)
})
