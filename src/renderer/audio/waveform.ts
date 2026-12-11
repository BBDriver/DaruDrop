/**
 * 波形表示用のデータ。中心線から上下対称に塗る3層（外＝全体/高音、中＝中音以下、芯＝低音）。
 * 値は 0〜1（曲全体の最大で正規化）。
 */
export interface WaveformData {
  bins: number
  /** 外側の層（全帯域） */
  outer: Float32Array
  /** 中の層（約2kHz以下） */
  mid: Float32Array
  /** 芯の層（約200Hz以下） */
  core: Float32Array
}

/** AudioBuffer からピークを求める。1次のローパスで帯域を分ける簡易版（表示用） */
export function computeWaveform(buffer: AudioBuffer, bins = 2000): WaveformData {
  const len = buffer.length
  const chs = buffer.numberOfChannels
  const data: Float32Array[] = []
  for (let c = 0; c < chs; c++) data.push(buffer.getChannelData(c))

  const sr = buffer.sampleRate
  const aLow = 1 - Math.exp((-2 * Math.PI * 200) / sr)
  const aMid = 1 - Math.exp((-2 * Math.PI * 2000) / sr)

  const outer = new Float32Array(bins)
  const mid = new Float32Array(bins)
  const core = new Float32Array(bins)
  const per = len / bins

  let low = 0
  let midLp = 0
  let max = 1e-9
  for (let b = 0; b < bins; b++) {
    const s = Math.floor(b * per)
    const e = Math.min(len, Math.floor((b + 1) * per))
    let pO = 0
    let pM = 0
    let pC = 0
    for (let i = s; i < e; i++) {
      let x = 0
      for (let c = 0; c < chs; c++) x += data[c][i]
      x /= chs
      low += aLow * (x - low)
      midLp += aMid * (x - midLp)
      const ax = Math.abs(x)
      if (ax > pO) pO = ax
      const am = Math.abs(midLp)
      if (am > pM) pM = am
      const al = Math.abs(low)
      if (al > pC) pC = al
    }
    outer[b] = pO
    mid[b] = pM
    core[b] = pC
    if (pO > max) max = pO
  }
  for (let b = 0; b < bins; b++) {
    outer[b] /= max
    // 内側の層が外にはみ出さないようにする
    mid[b] = Math.min(outer[b], mid[b] / max)
    core[b] = Math.min(mid[b], (core[b] / max) * 1.6)
  }
  return { bins, outer, mid, core }
}
