import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync,mkdirSync,writeFileSync,existsSync,rmSync,symlinkSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { speechTemp } from "../src/speech_temp.ts"

test("speech cleanup preserves live, linked, mismatched and unrelated files", {skip:process.platform!=="win32"}, t=>{
  const dir=mkdtempSync(join(tmpdir(),"voice-library-"))
  const saved=process.env.TEMP
  t.after(()=>{
    if(saved===undefined) delete process.env.TEMP
    else process.env.TEMP=saved
    rmSync(dir,{recursive:true,force:true})
  })
  process.env.TEMP=dir
  const lib=join(dir,"Lib","site-packages","espeakng_loader")
  mkdirSync(lib,{recursive:true})
  const dll="espeak-ng.dll"
  writeFileSync(join(lib,dll),"known")
  const python=join(dir,"Scripts","python.exe")
  const first=speechTemp(python)
  const path=first.env.TEMP
  assert.ok(path.startsWith(join(dir,"tui-voice-phonemizer") + "\\"))
  const interrupted=speechTemp(python)
  const partial=interrupted.env.TEMP
  assert.notEqual(partial,path)
  mkdirSync(join(partial,"tmp12340000"))
  mkdirSync(join(partial,"tmp12340001"))
  writeFileSync(join(partial,"tmp12340001",dll),"known")
  interrupted.close()
  assert.ok(!existsSync(partial),"an already-unlinked DLL must not strand its owner or siblings")
  const valid=join(path,"tmp12345678")
  mkdirSync(valid)
  writeFileSync(join(valid,dll),"known")
  const second=speechTemp(python)
  second.close()
  assert.ok(existsSync(join(valid,dll)))
  const wrong=join(path,"tmp87654321")
  mkdirSync(wrong)
  writeFileSync(join(wrong,dll),"other")
  writeFileSync(join(path,"keep.txt"),"private")
  symlinkSync(lib,join(path,"tmp00000000"),"junction")
  first.close()
  assert.ok(!existsSync(valid))
  for(const file of [join(lib,dll),join(wrong,dll),join(path,"keep.txt")]) assert.ok(existsSync(file))
})
