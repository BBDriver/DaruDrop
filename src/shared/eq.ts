// マスターのイコライザ（SETTINGS › AUDIO）。6つの帯域を ±12dB で上げ下げする。
// 帯域の形（棚・山）、プリセット、画面に描く周波数特性の計算。純粋な計算なので単体テストする

export type EqBandType = 'lowshelf' | 'peaking' | 'highshelf'

export interface EqBand {
  freq: number
  type: EqBandType
  /** 山の鋭さ（peaking のみ使う） */
  q: number
  label: string
  /** 棚の曲がり角の周波数（棚だけ。点の周波数でほぼ全部の dB が出るよう、少し内側に置く） */
  corner?: number
}

/** 帯域（60Hz・15kHz は棚、ほかは山）。フィルターの周波数は corner があればそちら */
export const EQ_BANDS: EqBand[] = [
  { freq: 60, type: 'lowshelf', q: 0.7, label: '60Hz', corner: 110 },
  { freq: 150, type: 'peaking', q: 1.0, label: '150Hz' },
  { freq: 400, type: 'peaking', q: 1.0, label: '400Hz' },
  { freq: 1000, type: 'peaking', q: 1.0, label: '1kHz' },
  { freq: 2400, type: 'peaking', q: 1.0, label: '2.4kHz' },
  { freq: 15000, type: 'highshelf', q: 0.7, label: '15kHz', corner: 8000 },
]

export const EQ_MAX_DB = 12

export interface EqPreset {
  id: string
  label: string
  gains: number[]
}

/** 組み込みのプリセット */
export const EQ_PRESETS: EqPreset[] = [
  { id: 'flat', label: 'FLAT', gains: [0, 0, 0, 0, 0, 0] },
  { id: 'bassBoost', label: 'BASS BOOST', gains: [6, 4, 1, 0, 0, 0] },
  { id: 'bassCut', label: 'BASS CUT', gains: [-6, -3, 0, 0, 0, 0] },
  { id: 'trebleBoost', label: 'TREBLE BOOST', gains: [0, 0, 0, 1, 3, 5] },
  { id: 'loudness', label: 'LOUDNESS', gains: [5, 2, -1, -1, 2, 4] },
  { id: 'club', label: 'CLUB', gains: [4, 3, -1, -2, 1, 2] },
  { id: 'vocal', label: 'VOCAL', gains: [-2, -1, 2, 3, 2, 0] },
  { id: 'soft', label: 'SOFT', gains: [1, 1, 0, -1, -2, -3] },
]

export const FLAT_GAINS = [0, 0, 0, 0, 0, 0]

/** 保存された値を、帯域の数・±12dB・0.5dB 刻みにそろえる */
export function sanitizeGains(g: unknown): number[] {
  const arr = Array.isArray(g) ? g : []
  return EQ_BANDS.map((_, i) => {
    const v = Number(arr[i])
    if (!Number.isFinite(v)) return 0
    return Math.round(Math.min(EQ_MAX_DB, Math.max(-EQ_MAX_DB, v)) * 2) / 2
  })
}

/** 今の値がどのプリセットと同じか（無ければ null＝マニュアル） */
export function matchPreset(gains: number[], presets: { id: string; gains: number[] }[]): string | null {
  const p = presets.find((x) => x.gains.length === gains.length && x.gains.every((v, i) => Math.abs(v - gains[i]) < 1e-6))
  return p?.id ?? null
}

/**
 * 1つの帯域の、周波数 f での増幅（dB）。Web Audio の BiquadFilterNode と同じ式（RBJ の Audio EQ Cookbook）。
 * shelf の傾きは Web Audio と同じ S=1
 */
export function bandResponseDb(band: EqBand, gainDb: number, f: number, sampleRate = 48000): number {
  if (gainDb === 0) return 0
  const A = Math.pow(10, gainDb / 40)
  const w0 = (2 * Math.PI * (band.corner ?? band.freq)) / sampleRate
  const cos = Math.cos(w0)
  const sin = Math.sin(w0)
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number
  if (band.type === 'peaking') {
    const alpha = sin / (2 * band.q)
    b0 = 1 + alpha * A
    b1 = -2 * cos
    b2 = 1 - alpha * A
    a0 = 1 + alpha / A
    a1 = -2 * cos
    a2 = 1 - alpha / A
  } else {
    const alpha = (sin / 2) * Math.sqrt(2) // S=1
    const sq = 2 * Math.sqrt(A) * alpha
    if (band.type === 'lowshelf') {
      b0 = A * (A + 1 - (A - 1) * cos + sq)
      b1 = 2 * A * (A - 1 - (A + 1) * cos)
      b2 = A * (A + 1 - (A - 1) * cos - sq)
      a0 = A + 1 + (A - 1) * cos + sq
      a1 = -2 * (A - 1 + (A + 1) * cos)
      a2 = A + 1 + (A - 1) * cos - sq
    } else {
      b0 = A * (A + 1 + (A - 1) * cos + sq)
      b1 = -2 * A * (A - 1 + (A + 1) * cos)
      b2 = A * (A + 1 + (A - 1) * cos - sq)
      a0 = A + 1 - (A - 1) * cos + sq
      a1 = 2 * (A - 1 - (A + 1) * cos)
      a2 = A + 1 - (A - 1) * cos - sq
    }
  }
  // |H(e^jw)|
  const w = (2 * Math.PI * f) / sampleRate
  const c1 = Math.cos(w)
  const s1 = Math.sin(w)
  const c2 = Math.cos(2 * w)
  const s2 = Math.sin(2 * w)
  const nr = b0 + b1 * c1 + b2 * c2
  const ni = -(b1 * s1 + b2 * s2)
  const dr = a0 + a1 * c1 + a2 * c2
  const di = -(a1 * s1 + a2 * s2)
  const mag = Math.sqrt((nr * nr + ni * ni) / (dr * dr + di * di))
  return 20 * Math.log10(mag)
}

/** 全帯域を合わせた増幅（dB）。filterGains はフィルターに入れる値（点の値なら solveFilterGains を通す） */
export function responseDb(filterGains: number[], f: number, sampleRate = 48000): number {
  return responseAt(filterGains, f, sampleRate)
}

/**
 * 画面の点（各帯域の周波数で欲しい dB）から、実際のフィルターに入れる dB を求める。
 * となりの帯域どうしが重なるので、点の値をそのまま入れると曲線が点を通らない。
 * 「点の周波数での合計の特性」が点の値になるよう、ずれを少しずつ直す（数回で 0.1dB 以内に収まる）
 */
export function solveFilterGains(targets: number[], sampleRate = 48000): number[] {
  const g = EQ_BANDS.map((_, i) => targets[i] ?? 0)
  if (g.every((v) => v === 0)) return g
  for (let iter = 0; iter < 12; iter++) {
    let worst = 0
    const err = EQ_BANDS.map((b, i) => {
      const e = (targets[i] ?? 0) - responseAt(g, b.freq, sampleRate)
      worst = Math.max(worst, Math.abs(e))
      return e
    })
    if (worst < 0.05) break
    for (let i = 0; i < g.length; i++) g[i] = Math.max(-FILTER_LIMIT_DB, Math.min(FILTER_LIMIT_DB, g[i] + err[i] * 0.8))
  }
  return g
}

/** フィルターに入れてよい dB の上限（点は ±12dB だが、重なりの補正で少し超えることがある） */
const FILTER_LIMIT_DB = 18

function responseAt(filterGains: number[], f: number, sampleRate: number): number {
  let sum = 0
  EQ_BANDS.forEach((b, i) => (sum += bandResponseDb(b, filterGains[i] ?? 0, f, sampleRate)))
  return sum
}

/**
 * 音割れを防ぐための全体の下げ幅（dB、0 以下）。20Hz〜20kHz で一番持ち上がるところの分だけ下げる。
 * 下げるだけなら 0（音量は変えない）
 */
export function headroomDb(filterGains: number[], sampleRate = 48000): number {
  let max = 0
  for (let i = 0; i <= 120; i++) {
    const f = 20 * Math.pow(1000, i / 120)
    max = Math.max(max, responseDb(filterGains, f, sampleRate))
  }
  return -max
}

/** 周波数の目盛り（対数）：20Hz〜20kHz を 0〜1 に */
export function freqToX(f: number): number {
  return Math.log(f / 20) / Math.log(1000)
}

export function xToFreq(x: number): number {
  return 20 * Math.pow(1000, x)
}
