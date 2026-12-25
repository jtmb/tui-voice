// Only pass bytes already verified against the pinned release receipt.
export function playbackBoundary(bytes: Uint8Array) {
  let prefix = ""
  const module = new WebAssembly.Module(Uint8Array.from(bytes))
  const { boundary } = new WebAssembly.Instance(module, {
    env: { unit: (i: number) => prefix.charCodeAt(i) },
  }).exports
  if (typeof boundary !== "function") throw Error("Invalid playback module")
  return (text: string): number => {
    prefix = text
    try { return boundary(prefix.length) }
    finally { prefix = "" }
  }
}
