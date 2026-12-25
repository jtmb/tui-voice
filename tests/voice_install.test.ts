import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { runInNewContext } from "node:vm"

const root = new URL("../rust/web/", import.meta.url)
const home = "https://example.test/apps/voice/"
test("manifest stays inside the mounted Voice directory and ships four PNGs", () => {
  const path = "install/voice.webmanifest"
  const manifest = JSON.parse(readFileSync(new URL(path, root), "utf8"))
  for (const key of ["id", "start_url", "scope"])
    assert.equal(new URL(manifest[key], new URL(path, home)).href, home)
  assert.equal(manifest.display, "standalone")
  assert.equal(manifest.icons[2].purpose, "maskable")
  for (const { src, sizes } of [...manifest.icons, { src: "apple.png", sizes: "180x180" }]) {
    const png = readFileSync(new URL(src, new URL(path, root)))
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a")
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, sizes)
  }
})

test("offline fallback handles only exact navigation and never hides a 401", async () => {
  const script = readFileSync(new URL("voice-worker.js", root), "utf8")
  let handle: (event: unknown) => void
  let offline = false
  function install(scope: string) {
    runInNewContext(script, { URL, Response, self: {
      location: { href: scope + "voice-worker.js" }, registration: { scope },
      addEventListener(_: string, fn: typeof handle) { handle = fn },
    }, fetch: async () => {
      if (offline) throw Error("disconnected")
      return new Response(null, { status: 401 })
    } })
  }
  assert.throws(() => install("https://example.test/"), /own directory/)
  install(home)
  function request(url: string, method = "GET", mode = "navigate") {
    let result: Promise<Response> | undefined
    handle({ request: { url, method, mode }, respondWith(p: Promise<Response>) { result = p } })
    return result
  }
  assert.equal((await request(home))?.status, 401)
  offline = true
  for (const path of ["api", "?x=1", "audio", "index.html"]) assert.equal(request(home + path), undefined)
  assert.equal(request(home, "POST"), undefined)
  assert.equal(request(home, "GET", "cors"), undefined)
  const page = await request(home)
  assert.equal(page?.headers.get("cache-control"), "no-store")
  assert.match(await page!.text(), /Live is off/)
})
