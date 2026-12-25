// Standalone process: use an isolated working directory for numeric bridge scripts.
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, isAbsolute } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { desktopChannel } from "../src/desktop_channel.ts"
import { nativeDraft } from "../src/native_draft.ts"
import { openBrowserPipe } from "../src/browser_pipe.ts"
import { voicePreview } from "../src/voice_preview.ts"
import { fork } from "node:child_process"
import { once } from "node:events"
import { rm } from "node:fs/promises"

const python = process.argv[2]
assert.ok(python && isAbsolute(python), "Pass the absolute path of the Python interpreter")
const original = process.cwd()
if (process.argv[3] === "backend") {
  assert.ok(process.send && process.env.VOICE_CRASH_DIRECTORY === original)
  assert.deepEqual(readdirSync(original),[])
}
const scratch = tmpdir()
const origin = "https://fixture.invalid"
const worker = `import os, sys, time
role = sys.argv[1] if sys.argv[1] in ("say","dictate") else "bridge"
with open(role+".pid","x") as out:
    out.write(str(os.getpid()))
if role == "bridge":
    sys.stdin.buffer.read()
elif os.getenv("VOICE_CRASH_ENGINES") == "1":
    import base64, re
    sys.path.insert(0,os.environ["TUI_VOICE_SERVICE"])
    from web_voice import WebVoice
    engine = WebVoice()
    text = "The quick brown fox jumps over the lazy dog."
    def synth():
        audio = engine.speak(text,"heart")["wav"]
        assert base64.b64decode(audio).startswith(b"RIFF")
        return audio
    audio = synth()
    def recognize():
        result = engine.transcribe(audio)
        assert " ".join(re.findall("[a-z]+",result["text"].lower())) == text.lower()[:-1]
    work = recognize if role == "dictate" else synth
    work()
    with open(role+".ready","x") as ready:
        ready.write("ok")
    limit = time.monotonic()+35
    while time.monotonic()<limit:
        work()
else:
    time.sleep(50)
`
async function until(check, ms) {
  const end = Date.now() + ms
  while (!check()) {
    assert.ok(Date.now() < end, "worker deadline exceeded")
    await delay(50)
  }
}
function alive(pid) {
  try { process.kill(pid, 0); return true }
  catch (e) { if (e.code === "ESRCH") return false; throw e }
}
async function crash(previous) {
  const recover = !!previous
  const engines = process.argv[5] === "engines"
  const dir = mkdtempSync(join(scratch,"voice-parent-"))
  const backend = fork(new URL(import.meta.url),[python,"backend"],{
    execPath:process.argv[4] || process.execPath,serialization:"json",
    cwd:dir,windowsHide:true,silent:true,env:{...process.env,VOICE_CRASH_DIRECTORY:dir,
      VOICE_CRASH_TEMP:previous || dir,VOICE_CRASH_ENGINES:engines?"1":"0",
      VOICE_RELOAD:!recover && process.argv[3]==="reload-crash"?"1":"0",
      HF_HUB_OFFLINE:"1",TRANSFORMERS_OFFLINE:"1"},
  })
  const exited = once(backend,"exit")
  let ready = false
  backend.stderr.pipe(process.stderr)
  backend.once("message",message => { ready = message })
  const pids = []
  try {
    await until(() => {
      if (!ready) return false
      for (const name of ["bridge","dictate","say"]) {
        try {
          const pid = Number(readFileSync(join(dir,name+".pid"),"utf8"))
          if (pid > 1 && !pids.includes(pid)) pids.push(pid)
        } catch {}
      }
      return ready && pids.length === 3
    },8000)
    if (engines) {
      await until(()=>["say","dictate"].every(role=>readdirSync(dir).includes(role+".ready")),24000)
      console.log("Kokoro WAV generated; Whisper matched all nine words; repeating offline inference")
    }
    await delay(500)
    assert.ok(pids.every(alive))
    assert.equal(ready.pid,backend.pid)
    if (!recover && process.argv[3]==="reload-crash") {
      assert.equal(ready.retired.length,3)
      assert.ok(!ready.retired.some(alive))
      console.log("same backend reloaded: 3 retired workers gone, old handles rejected, fresh capture and playback active")
    }
    if (process.argv[4]) assert.ok(ready.bun)
    console.log(process.platform,ready.bun ? `Bun ${ready.bun}` : ready.node,"both reservations held, three workers alive")
    const start = Date.now()
    if (recover) backend.send("close")
    else assert.ok(backend.kill("SIGKILL"))
    const [code,signal] = await exited
    if (recover) assert.equal(code,0)
    else assert.ok(signal === "SIGKILL" || (process.platform === "win32" && code !== null && code !== 0))
    assert.ok(!alive(backend.pid))
    try { await until(() => !pids.some(alive),4000) }
    finally {
      console.log(recover?"restart closed":"backend killed",code,signal,"survivors before fixture cleanup:",pids.filter(alive).length,"after",Date.now()-start,"ms")
    }
    // Forced exit skips phonemizer's destructor. Inventory before cleanup;
    // never classify an unknown file as a library merely by its name.
    if (!recover && (engines || readdirSync(dir).includes("tui-voice-phonemizer"))) {
      const root = join(dir,"tui-voice-phonemizer")
      const copies = readdirSync(root)
      assert.equal(copies.length,2)
      let bytes = 0
      for (const item of copies) {
        assert.ok(item.startsWith(`${backend.pid}-`))
        const folders = readdirSync(join(root,item))
        if (!engines) {
          assert.deepEqual(folders,[])
          continue
        }
        assert.equal(folders.length,1)
        const path = join(root,item,folders[0])
        assert.deepEqual(readdirSync(path),["espeak-ng.dll"])
        const data = readFileSync(join(path,"espeak-ng.dll"))
        assert.ok(data.equals(readFileSync(process.env.VOICE_TEST_ESPEAK)))
        bytes += data.length
      }
      console.log("verified crash residue:",copies.length,"bytes:",bytes)
      await crash(dir)
      if (readdirSync(dir).includes("tui-voice-phonemizer"))
        console.log("remaining isolated paths",readdirSync(root,{recursive:true}))
      assert.ok(!readdirSync(dir).includes("tui-voice-phonemizer"))
      console.log("production restart and worker close removed all library copies before observer cleanup")
    } else if (!recover) await crash(dir)
    const files = readdirSync(dir).filter(name=>!engines || !["say.ready","dictate.ready"].includes(name))
    assert.equal(files.length,5)
    assert.ok(files.every(name=>/^(?:\d+|helper\.py|(?:bridge|dictate|say)\.pid)$/.test(name)))
    console.log("no temporary audio or extra files before observer cleanup")
  } finally {
    if (backend.exitCode === null && backend.signalCode === null) backend.kill("SIGKILL")
    await exited
    for (const pid of pids) if (alive(pid)) process.kill(pid,"SIGKILL")
    await until(()=>!pids.some(alive),3000)
    await rm(dir,{recursive:true,force:true,maxRetries:10})
  }
}
const backendMode = process.argv[3] === "backend"
let retired
if (["crash","reload-crash"].includes(process.argv[3])) {
  await crash()
}
else for (const scenario of backendMode ? (process.env.VOICE_RELOAD==="1" ? ["reload","backend"] : ["backend"]) : ["disconnect", "worker-crash", "client-silence"]) {
  const dir = backendMode ? original : mkdtempSync(join(scratch, "voice-teardown-"))
  process.chdir(dir)
  process.env.TMPDIR = process.env.TEMP = process.env.TMP = scenario === "backend" ? process.env.VOICE_CRASH_TEMP : dir
  const helper = join(dir,"helper.py")
  const scripts = ["helper.py","bridge.pid","dictate.pid","say.pid"]
  const drafts = nativeDraft(origin, (run,turn,emit,fail,mode) => {
    scripts.push(String(run))
    writeFileSync(String(run), worker)
    return openBrowserPipe({bridge:python,python,helper,run,turn},mode,emit,fail)
  })
  const channel = desktopChannel(origin,drafts,voicePreview({python,helper},true))
  const call = (op,key) => channel.handle([Buffer.from(JSON.stringify({op,key,voice:"heart",text:"fixture"}))])
  const acquire = async op => {
    const response = await call(op)
    assert.equal(response.status,200)
    return (await response.json()).key
  }
  try {
    writeFileSync(helper,worker)
    const capture = await acquire("start"), reader = await acquire("claim")
    const speech = call("speak",reader)
    const pids = []
    for (const role of ["bridge","dictate","say"]) {
      await until(() => {
        try { return Number(readFileSync(role+".pid","utf8")) > 0 } catch { return false }
      },5000)
      pids.push(Number(readFileSync(role+".pid","utf8")))
    }
    assert.equal(new Set(pids).size,3)
    assert.ok(pids.every(alive))
    assert.equal((await call("start")).status,409)
    assert.equal((await call("claim")).status,409)
    if (scenario === "reload") {
      await channel.close()
      await drafts.dispose()
      assert.equal((await speech).status,503)
      assert.equal((await call("renew",reader)).status,400)
      assert.equal((await call("cancel",capture)).status,400)
      await until(()=>!pids.some(alive) && !readdirSync(dir).includes("tui-voice-phonemizer"),3000)
      assert.deepEqual(readdirSync(dir).sort(),scripts.sort())
      retired = {pids,reader,capture}
      for (const file of scripts) rmSync(join(dir,file))
      continue
    }
    if (scenario === "backend") {
      if (retired) {
        assert.equal((await call("renew",retired.reader)).status,403)
        assert.equal((await call("cancel",retired.capture)).status,403)
        assert.equal((await call("renew",reader)).status,200)
      }
      const close = once(process,"message")
      const renewal = setInterval(()=>void call("renew",reader),1000)
      process.send({pid:process.pid,bun:process.versions.bun,node:process.version,retired:retired?.pids})
      assert.equal((await close)[0],"close")
      clearInterval(renewal)
      assert.equal((await call("release",reader)).status,200)
      assert.equal((await call("cancel",capture)).status,200)
      assert.equal((await call("renew",reader)).status,403)
      assert.equal((await call("cancel",capture)).status,403)
      process.disconnect()
      continue
    }
    if (scenario === "worker-crash") {
      process.kill(pids[1],"SIGKILL")
      process.kill(pids[2],"SIGKILL")
      await until(() => !pids.some(alive),3000)
    }
    if (scenario !== "client-silence") {
      await Promise.all([call("cancel",capture),call("release",reader)])
    }
    const budget = scenario === "client-silence" ? 35000 : 3000
    const deadline = Date.now() + budget
    await until(() => !pids.some(alive),budget)
    const exited = Date.now()
    assert.equal((await speech).status,503)
    assert.equal((await call("renew",reader)).status,403)
    assert.equal((await call("cancel",capture)).status,403)
    // The OS can report exit before Node delivers the pipe close callbacks.
    // Wait for the owned directory only, within the original worker deadline.
    const residue = () => readdirSync(dir).includes("tui-voice-phonemizer")
    const pendingCleanup = residue()
    await until(() => !residue(), deadline - Date.now())
    console.log(scenario, "cleanup pending at exit:", pendingCleanup, "settled ms:", Date.now()-exited)
    assert.deepEqual(readdirSync(dir).sort(),scripts.sort())
    assert.equal((await call("release",await acquire("claim"))).status,200)
    assert.equal((await call("cancel",await acquire("start"))).status,200)
    assert.deepEqual(readdirSync(dir).sort(),scripts.sort())
    console.log(scenario, "3 workers exited; no extra working or temp files; both leases reacquired and released")
  } finally {
    await channel.close()
    await drafts.dispose()
    process.chdir(original)
    if (!backendMode) rmSync(dir,{recursive:true,force:true})
  }
}
