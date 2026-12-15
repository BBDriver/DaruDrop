// MIX の録音（F-1）：マスターの音を受け取り、約 0.25 秒ずつまとめて画面のスレッドへ送る。
// 音を出す処理とは別のノードなので、録音しても音は途切れない（出力にはつながない）。
class DaruRecorder extends AudioWorkletProcessor {
  constructor() {
    super()
    this.size = Math.round(sampleRate / 4)
    this.l = new Float32Array(this.size)
    this.r = new Float32Array(this.size)
    this.n = 0
    this.on = true
    this.port.onmessage = (e) => {
      if (e.data === 'stop') {
        this.flush()
        this.on = false
        this.port.postMessage({ done: true })
      }
    }
  }
  flush() {
    if (this.n === 0) return
    const l = this.l.slice(0, this.n)
    const r = this.r.slice(0, this.n)
    this.port.postMessage({ l, r }, [l.buffer, r.buffer])
    this.n = 0
  }
  process(inputs) {
    if (!this.on) return false
    const input = inputs[0]
    const frames = input && input[0] ? input[0].length : 128
    const L = input && input[0]
    const R = input && (input[1] || input[0])
    for (let i = 0; i < frames; i++) {
      this.l[this.n] = L ? L[i] : 0
      this.r[this.n] = R ? R[i] : 0
      this.n++
      if (this.n === this.size) this.flush()
    }
    return true
  }
}
registerProcessor('daru-recorder', DaruRecorder)
