// シェーダーに渡すスペクトラムと波形（V-1）。横 512 × 縦 2 の画像（1行目：スペクトラム、2行目：波形）。
// Shadertoy の音の入力（iChannel0）と同じ並び。純粋な計算なので単体テストする

export const SPECTRUM_BINS = 512
/** 低い方の端と高い方の端（Hz）。間は対数で分ける（低音が細かく分かれる） */
export const SPECTRUM_MIN_HZ = 20
export const SPECTRUM_MAX_HZ = 16000
/** dB をこの範囲で 0〜1 にする（Web Audio の getByteFrequencyData の既定と同じ） */
const MIN_DB = -100
const MAX_DB = -30

/** i 本目の帯の下の端（Hz） */
export function bandEdgeHz(i: number, n = SPECTRUM_BINS): number {
  return SPECTRUM_MIN_HZ * Math.pow(SPECTRUM_MAX_HZ / SPECTRUM_MIN_HZ, i / n)
}

function dbToUnit(db: number): number {
  if (!Number.isFinite(db)) return 0
  return Math.min(1, Math.max(0, (db - MIN_DB) / (MAX_DB - MIN_DB)))
}

/**
 * FFT の dB（AnalyserNode.getFloatFrequencyData）から、512 本の強さ（0〜1）を作って state をならす。
 * 帯が FFT の1本より細い低音はとなりの値で補い、太い帯はその中の一番大きい値を使う。
 * ならし方は、上がるときは速く、下がるときはゆっくり（棒がちらつかないように）
 */
export function updateSpectrum(freqDb: Float32Array, binHz: number, state: Float32Array, dt: number): void {
  const n = state.length
  const up = 1 - Math.exp(-dt / 0.02)
  const down = 1 - Math.exp(-dt / 0.12)
  const last = freqDb.length - 1
  for (let i = 0; i < n; i++) {
    const lo = bandEdgeHz(i, n) / binHz
    const hi = bandEdgeHz(i + 1, n) / binHz
    let v: number
    if (hi - lo < 1) {
      const x = Math.min(last, Math.max(0, (lo + hi) / 2))
      const a = Math.floor(x)
      const b = Math.min(last, a + 1)
      const t = x - a
      v = dbToUnit(freqDb[a]) * (1 - t) + dbToUnit(freqDb[b]) * t
    } else {
      v = 0
      const end = Math.min(last, Math.ceil(hi))
      for (let k = Math.max(0, Math.floor(lo)); k <= end; k++) v = Math.max(v, dbToUnit(freqDb[k]))
    }
    const prev = Number.isFinite(state[i]) ? state[i] : 0
    state[i] = prev + (v - prev) * (v > prev ? up : down)
  }
}

/** 一時停止中など：ゆっくり 0 へ落とす */
export function decaySpectrum(state: Float32Array, dt: number): void {
  const k = Math.exp(-dt / 0.12)
  for (let i = 0; i < state.length; i++) state[i] *= k
}

/**
 * 512×2 の画像のバイト列にする。1行目はスペクトラム（0〜255）、2行目は波形（128 が無音）。
 * 波形は最新の 512 サンプル
 */
export function packSpectrum(state: Float32Array, time: Float32Array | null, out: Uint8Array): void {
  const n = state.length
  for (let i = 0; i < n; i++) out[i] = Math.round(Math.min(1, Math.max(0, state[i])) * 255)
  const off = time ? Math.max(0, time.length - n) : 0
  for (let i = 0; i < n; i++) {
    const s = time && Number.isFinite(time[off + i]) ? time[off + i] : 0
    out[n + i] = Math.round(Math.min(1, Math.max(0, 0.5 + s * 0.5)) * 255)
  }
}
