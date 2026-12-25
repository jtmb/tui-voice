import { lstatSync, mkdirSync, mkdtempSync, opendirSync, readFileSync, rmdirSync, unlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

function directories(path: string, limit: number) {
  const dir = opendirSync(path)
  const names: string[] = []
  try {
    for (let i = 0; i < limit; i++) {
      const item = dir.readSync()
      if (!item) break
      if (item.isDirectory() && !item.isSymbolicLink()) names.push(item.name)
    }
  } finally { dir.closeSync() }
  return names
}

// Never recurse or remove an unknown file. A locked DLL can be retried by
// the next backend after the owning process has exited.
function clean(path: string, library: string, retry = 0) {
  const root = dirname(path)
  let transient = false
  function failed(error: unknown) {
    const code = (error as NodeJS.ErrnoException).code
    if (code && ["EBUSY","EPERM","EACCES","ENOTEMPTY"].includes(code)) transient = true
  }
  try {
    if (!lstatSync(root).isDirectory() || !lstatSync(path).isDirectory()) return
    for (const name of directories(path, 32)) {
      if (!/^tmp[a-z0-9_]{8}$/.test(name)) continue
      const folder = join(path,name)
      try {
        if (!lstatSync(folder).isDirectory()) continue
        const copy = join(folder,"espeak-ng.dll")
        // A previous attempt may have unlinked the DLL before Windows
        // released the directory. Missing copies must not abort the sweep.
        const info = lstatSync(copy, {throwIfNoEntry:false})
        if (info) {
          if (!info.isFile() || info.nlink !== 1 || info.size > 16*1024*1024 ||
              info.size !== lstatSync(library).size || !readFileSync(copy).equals(readFileSync(library))) continue
          unlinkSync(copy)
        }
        rmdirSync(folder)
      } catch (error) { failed(error) }
    }
    if (!directories(path, 1).length) rmdirSync(path)
  } catch (error) {
    failed(error)
  }
  try {
    if (lstatSync(root).isDirectory() && !directories(root, 1).length) rmdirSync(root)
  } catch (error) { failed(error) }
  if (transient && retry < 5) setTimeout(()=>clean(path,library,retry+1),100*(retry+1))
}

export function speechTemp(python: string) {
  const env = { ...process.env, PYTHONUTF8:"1" }
  const fallback = {env, close() {}}
  if (process.platform !== "win32") return fallback
  const library = join(dirname(dirname(python)),"Lib","site-packages","espeakng_loader","espeak-ng.dll")
  const root = join(tmpdir(),"tui-voice-phonemizer")
  try {
    if (!lstatSync(library).isFile()) return fallback
    mkdirSync(root,{recursive:true})
    if (!lstatSync(root).isDirectory()) return fallback
    const path = mkdtempSync(join(root,`${process.pid}-`))
    for (const name of directories(root,128)) {
      const match = /^([1-9]\d{0,9})-[a-zA-Z0-9]{6}$/.exec(name)
      if (!match) continue
      try { process.kill(Number(match[1]),0) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") clean(join(root,name),library)
      }
    }
    return {env:{...env,TEMP:path,TMP:path,TMPDIR:path},close() {
      clean(path,library)
    }}
  } catch { return fallback }
}
