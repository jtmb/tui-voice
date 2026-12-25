import { execFile } from "node:child_process"
import { speechTemp } from "./speech_temp.ts"
import { isAbsolute } from "node:path"
import type { CaptureLaunch } from "./browser_pipe.ts"
import type { Peer } from "./voice_grants.ts"

// Only a short, fixed sample. Long replies need the pull-based Live sink.
export function voicePreview(config: Pick<CaptureLaunch, "python" | "helper">, desktop = false) {
  const cloneId = /^[a-z0-9][a-z0-9-]{0,38}$/
  let changing = false
  async function library(remove?: string) {
    if (!desktop || changing || ![config.python, config.helper].every(isAbsolute) ||
        (remove !== undefined && (!cloneId.test(remove) || active))) throw Error("Unavailable")
    changing = true
    try {
      const args = remove === undefined ? ["list"] : ["remove", "--id", remove]
      const raw = await new Promise<string>((resolve, reject) => {
        execFile(config.python, ["-B", "-u", config.helper, "clone", ...args], {
          windowsHide: true, shell: false, timeout: 15000, maxBuffer: 262144,
          encoding: "utf8", env: { ...process.env, PYTHONUTF8: "1" },
        }, (error, stdout) => error ? reject(Error("Unavailable")) : resolve(stdout))
      })
      const result = JSON.parse(raw.trim())
      if (result.ok !== true) throw Error("Unavailable")
      if (remove !== undefined) {
        if (result.id !== remove) throw Error("Removal failed")
        return { removed: remove }
      }
      if (!Array.isArray(result.clones)) throw Error("Unavailable")
      return { clones: result.clones.map(({id, name}: {id:string; name:string}) => {
        if (typeof id !== "string" || !cloneId.test(id) || typeof name !== "string") throw Error("Invalid clone")
        return { value: "clone:" + id, label: name.replace(/[\x00-\x1f\x7f]/g, " ").slice(0,60) }
      }) }
    } finally { changing = false }
  }
  let active: { principal: string; controller: AbortController; done: Promise<void> } | undefined
  async function revoke(principal?: string) {
    if (active && (!principal || active.principal === principal)) {
      active.controller.abort()
      await active.done
    }
  }
  return {
    library,
    revoke,
    async sample(voice: string, peer: Peer, verified: () => Peer | undefined,
      phrase?: string) {
      const reject = (status: number) => new Response(null, { status, headers: { "Cache-Control": "no-store" } })
      if (!/^[a-z][a-z0-9_-]{0,47}$/.test(voice) &&
          !(desktop && voice.startsWith("clone:") && cloneId.test(voice.slice(6)))) return reject(400)
      if (active) return reject(409)
      if (![config.python, config.helper].every(isAbsolute)) return reject(503)
      const controller = new AbortController()
      let output = ""
      const done = new Promise<void>((resolve, fail) => {
        const temp = speechTemp(config.python)
        const child = execFile(config.python, ["-B", "-u", config.helper, "say", "--voice", voice,
          "--browser-audio", "--stdin"], {
          windowsHide: true, shell: false, timeout: 60000, maxBuffer: 1024 * 1024,
          signal: controller.signal, encoding: "utf8", env: temp.env,
        }, (error, stdout) => {
          if (error) return fail(Error("Preview unavailable"))
          output = stdout
          resolve()
        })
        child.once("close",temp.close)
        child.stdin?.on("error", () => controller.abort())
        child.stdin?.end(phrase ?? "The quick brown fox jumps over the lazy dog.")
      })
      active = { principal: peer.principal, controller, done: done.catch(() => {}) }
      try {
        await done
        if (controller.signal.aborted || verified()?.principal !== peer.principal) return reject(403)
        const events = output.trim().split("\n").map(line => JSON.parse(line))
        if (events.pop()?.ok !== true || !events.length || events.length > 32 ||
            events.some(event => event.event !== "audio" ||
              (phrase === undefined && event.chunk !== 0))) return reject(502)
        return Response.json(events, { headers: { "Cache-Control": "private, no-store" } })
      } catch { return reject(503) }
      finally { active = undefined }
    },
  }
}
