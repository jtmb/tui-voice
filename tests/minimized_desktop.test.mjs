import test from "node:test"
import assert from "node:assert/strict"
import {readFileSync} from "node:fs"

const source = path => readFileSync(new URL("../"+path, import.meta.url),"utf8")

test("Desktop test drivers fail closed before launching or restoring windows", () => {
  const runner = source("tools/native_check.py")
  assert.match(runner, /def main\(\):\s+if os\.environ\.get\("VOICE_TEST_DESKTOP"\).*package-test.*\s+raise SystemExit\(\s*"Desktop launch disabled/)
  for (const file of ["native/voice-host.test.ts","native/installed.test.ts"]) {
    const code = source(file)
    const guard = code.indexOf('throw Error("Desktop launch disabled')
    assert.ok(guard >= 0 && guard < code.indexOf("const child = execFile("),file)
  }
  assert.match(source("tools/desktop_capture.ps1"), /^param\([^\n]*\)\s+\$ErrorActionPreference = "Stop"\s+throw "Visible capture driver retired/)
})

test("minimized capture checks ownership and state around window-only capture", () => {
  const code = source("tools/capture_minimized.ps1")
  assert.match(code,/pid!=target/)
  assert.match(code,/!IsIconic\(h\)/)
  assert.match(code,/GetWindowPlacement/)
  assert.match(code,/::Check\(\$handle,\$Target\)\s+if \(!\[VoiceMinimized\]::PrintWindow[\s\S]*::Check\(\$handle,\$Target\)/)
  assert.doesNotMatch(code,/ShowWindow|SetWindowPos|ForegroundWindow|CopyFromScreen|SendKeys|Start-Process|SetFocus|AppActivate/i)
})
