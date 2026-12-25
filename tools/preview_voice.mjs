// Isolated, synthetic, loopback-only release preview. No real speech devices.
import { createServer } from "node:http"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { voiceMount } from "../src/voice_mount.ts"
import { nativeDraft } from "../src/native_draft.ts"

const dir = process.argv[2]
const port = Number(process.argv[3])
const origin = "https://fixture.invalid"
const receipt = JSON.parse(readFileSync(join(dir, "release.json"), "utf8"))
const assets = new Map()
for (const [file, sha256] of Object.entries(receipt.sha256)) {
  if (!file.startsWith("web/") || file.includes("..") || file.includes("\\")) continue
  assets.set(file.slice(4), { bytes: readFileSync(join(dir, file)), sha256 })
}
const mount = voiceMount(origin, assets, nativeDraft(origin, () => {
  throw Error("No microphone in preview")
}))
const server = createServer(async (req, res) => {
  if (req.headers.host !== `127.0.0.1:${port}` || !["GET", "HEAD"].includes(req.method)) {
    res.writeHead(403).end()
    return
  }
  if (req.url === "/shutdown-preview") {
    res.end("Closing")
    server.close()
    return
  }
  const result = await mount.handle(new Request(origin + req.url, { method: req.method }),
    () => ({ origin, principal: "fixture" }))
  res.writeHead(result.status, Object.fromEntries(result.headers))
  res.end(Buffer.from(await result.arrayBuffer()))
})
server.once("close", () => void mount.dispose())
server.listen(port, "127.0.0.1")
setTimeout(() => server.close(), 300000).unref()
