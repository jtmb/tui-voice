export type VoiceUnloadOutcome =
  | { kind: "refused"; message: string }
  | { kind: "unloaded"; unloaded: string[]; message: string }
  | { kind: "none"; unloaded: []; message: string }
  | { kind: "error"; message: string }

// Shared by the TUI unload row. Every active speech path refuses before
// touching the warm workers; an idle stop reports whether anything was loaded.
export async function unloadVoiceModels(input: {
  live: boolean
  dictating: boolean
  speaking: boolean
  stop: () => Promise<any>
}): Promise<VoiceUnloadOutcome> {
  if (input.live) {
    return { kind: "refused", message: "End Live conversation before unloading voice models." }
  }
  if (input.dictating) {
    return { kind: "refused", message: "Stop dictation before unloading voice models." }
  }
  if (input.speaking) {
    return { kind: "refused", message: "Stop read-aloud before unloading voice models." }
  }
  try {
    const result = await input.stop()
    if (result && result.ok === false) {
      throw Error(typeof result.error === "string" && result.error.trim()
        ? result.error
        : "Voice helper failed")
    }
    const stopped = result && typeof result === "object" ? result.stopped ?? {} : {}
    const unloaded = ["asr", "tts"].filter(kind => stopped[kind]?.stopping === true)
    if (unloaded.length) {
      return {
        kind: "unloaded",
        unloaded,
        message: "Voice models unloaded. They reload on the next use.",
      }
    }
    return { kind: "none", unloaded: [], message: "No voice models were loaded." }
  } catch (error: any) {
    return {
      kind: "error",
      message: `Could not unload voice models: ${error?.message || error}`,
    }
  }
}
