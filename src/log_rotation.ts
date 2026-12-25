import { appendFileSync, existsSync, renameSync, rmSync, statSync } from "node:fs"

/**
 * Size-based rotation for the plugin's own logs. The rotation shape is the one proven in
 * `plugins/opencode-goal-enhancements/src/rotation.ts`: rename the active file to `.1`, shift older
 * backups down, remove only the oldest whole file, never truncate a line. This is copied,
 * not imported: the voice plugin must work without any other plugin installed, and its
 * Python writers use the matching `log_rotation.py` helper.
 */

/** Matches the existing `voice_helper.py` LOG_LIMIT: 1 MB active + one backup. */
export const VOICE_LOG_MAX_BYTES = 1_000_000
/** Long installer output gets a larger cap, still with one backup. */
export const SETUP_LOG_MAX_BYTES = 2_000_000

export interface LogRotation {
  readonly maxBytes: number
  readonly backups: number
}

/** Accept only a sane cap and backup count; anything else keeps a safe default. */
export function normalizeLogRotation(maxBytes: unknown, backups: unknown): LogRotation {
  return {
    maxBytes: typeof maxBytes === "number" && Number.isFinite(maxBytes) && maxBytes >= 1024
      ? Math.floor(maxBytes)
      : VOICE_LOG_MAX_BYTES,
    backups: typeof backups === "number" && Number.isFinite(backups) && backups >= 1 && backups <= 10
      ? Math.floor(backups)
      : 1,
  }
}

function sizeOf(file: string) {
  try {
    return statSync(file).size
  } catch {
    return 0
  }
}

/** Shift `file` to `.1` and the existing backups down, dropping only the oldest whole file. */
export function rotateLog(file: string, backups: number) {
  rmSync(`${file}.${backups}`, { force: true })
  for (let index = backups - 1; index >= 1; index--) {
    const from = `${file}.${index}`
    if (!existsSync(from)) continue
    const to = `${file}.${index + 1}`
    // Windows refuses to rename onto an existing file, so clear the slot first.
    rmSync(to, { force: true })
    renameSync(from, to)
  }
  if (existsSync(file)) renameSync(file, `${file}.1`)
}

/** Rotate when the active file has already passed its cap. Returns whether it rotated. */
export function rotateIfOversized(file: string, maxBytes: number, backups = 1): boolean {
  if (sizeOf(file) <= maxBytes) return false
  rotateLog(file, backups)
  return true
}

/** Append one line after the cap check. A single long line can put the file just over the cap. */
export function appendBoundedLine(file: string, line: string, maxBytes: number, backups = 1): boolean {
  const rotated = rotateIfOversized(file, maxBytes, backups)
  appendFileSync(file, line)
  return rotated
}
