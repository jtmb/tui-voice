// Test-only suffix for a disposable copy of the panel. Never access a device.
const testTrack = Object.assign(new EventTarget(), { readyState: "live", stop() {} })
let cueVerified = false
Object.defineProperty(navigator, "mediaDevices", { value: {
  getUserMedia: async () => {
    if (verifyCue && !cueVerified) throw Error("No rendered rising cue before capture")
    return { getTracks: () => [testTrack], getAudioTracks: () => [testTrack] }
  },
} })
window.AudioContext = class extends EventTarget {
  // Use the real Web Audio renderer without opening an output device.
  createOscillator() {
    const offline = this.offline = new OfflineAudioContext(1, 3600, 24000)
    this.destination = offline.destination
    this.currentTime = 0
    const osc = offline.createOscillator()
    return {
      frequency:osc.frequency, connect:node=>osc.connect(node),
      start:t=>osc.start(t),
      stop:t=>{
        osc.stop(t)
        this.rendered = offline.startRendering()
        this.rendered.then(()=>osc.onended?.())
      },
      set onended(fn) { osc.onended=fn },
    }
  }
  createGain() {
    const gain = this.offline.createGain()
    const disconnect = gain.disconnect.bind(gain)
    gain.disconnect = () => { disconnect(); this.detached = true }
    return gain
  }
  state = "running"
  sampleRate = 24000
  audioWorklet = { addModule: async () => {} }
  async resume() {}
  async close() {
    if (!this.rendered) return
    const samples = (await this.rendered).getChannelData(0)
    const cycles = (a,b) => samples.slice(a,b).filter((x,i,s)=>i && x>0 && s[i-1]<=0).length
    cueVerified = this.detached === true && Math.max(...samples) > .03 && Math.max(...samples) < .05 &&
      cycles(1440,2400) > cycles(240,1200) && samples.slice(3100).every(x=>x===0)
  }
  createMediaStreamSource() { return { connect(node) { node.feed() } } }
}
const control = name => Array.from(document.querySelectorAll("button")).find(b => b.textContent === name)
window.AudioWorkletNode = class {
  port = { close() {}, postMessage() {} }
  disconnect() { this.done = true }
  async feed() {
    const pcm = Uint8Array.from(atob("VOICE_SYNTHETIC_PCM"), c => c.charCodeAt(0))
    const audio = Float32Array.from(new Int16Array(pcm.buffer), v => v / 32768)
    for (let i = 0; i < audio.length && !this.done; i += 480) {
      this.port.onmessage({ data: audio.slice(i, i + 480) })
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    if (this.done) return
    if (control("End Live")) {
      // Start the interruption against actual playback, not an assumed
      // synthesis duration. Keep the audio clock running during preflight.
      for (let i = 0; i < (multiTurn ? 350 : 600) && !this.done; i++) {
        if (!multiTurn && document.documentElement.dataset.speaking === "true") break
        this.port.onmessage({ data: new Float32Array(480) })
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      for (let i = 0; i < audio.length && !this.done; i += 480) {
        if (!multiTurn && i >= 24000 && document.documentElement.dataset.speaking === "false") break
        this.port.onmessage({ data: audio.slice(i, i + 480) })
        await new Promise(resolve => setTimeout(resolve, 20))
      }
      if (multiTurn) {
        for (let i = 0; i < 750 && !this.done; i++) {
          this.port.onmessage({ data: new Float32Array(480) })
          await new Promise(resolve => setTimeout(resolve, 20))
        }
      } else control("End Live")?.click()
    } else control("Finish dictation")?.click()
  }
}
setTimeout(() => {
  control("Continue")?.click()
  setTimeout(() => control("Dictate")?.click(), 500)
}, 1000)
