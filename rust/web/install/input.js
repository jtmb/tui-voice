class VoiceInput extends AudioWorkletProcessor {
  outstanding = 0
  constructor() {
    super()
    this.port.onmessage = () => { this.outstanding = Math.max(0, this.outstanding - 1) }
  }
  process(inputs) {
    const mono = inputs[0]?.[0]
    if (!mono) return true
    if (this.outstanding >= 64) {
      this.port.postMessage(null)
      return false
    }
    const copy = mono.slice()
    this.port.postMessage(copy, [copy.buffer])
    this.outstanding++
    return true
  }
}
registerProcessor("voice-input", VoiceInput)
