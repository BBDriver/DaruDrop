// 取り込み時の拍の検出（F-05）の後半：essentia.js が出した拍の候補（ticks）と、
// 音の立ち上がりの強さ（オンセット）から、拍グリッド（BPM・1拍目・区間）を決める。
// essentia.js に依存しない純粋な計算なので、単体テストできる。
import type { BeatGridSection } from './types'

/** 一定の間隔（hopSec）で並べた、音の立ち上がりの強さ */
export interface Envelope {
  hopSec: number
  values: Float32Array
}

export interface GridDetectInput {
  /** essentia.js の拍の候補（秒） */
  ticks: number[]
  /** essentia.js の BPM */
  bpm: number
  /** 低音（キック）の立ち上がり。拍の位置を合わせ直すのに使う */
  low: Envelope
  /** 全体の立ち上がり。小節の頭（1拍目）を選ぶのに使う */
  full: Envelope
  durationSec: number
}

export interface GridDetectResult {
  /** 基本の BPM（最初の区間） */
  bpm: number
  /** 最初の小節の頭（ms、0 以上） */
  beatOffsetMs: number
  /** テンポが変わる曲だけ区間を並べる。1区間なら空 */
  beatGrid: BeatGridSection[]
}

/** 区間を分ける目安：局所的な BPM の窓（拍数）と、別のテンポとみなす差 */
const WINDOW_BEATS = 16
const TEMPO_TOLERANCE = 0.02

/** 整数に近い BPM は整数にそろえる（打ち込みの曲は整数が多く、長い曲でずれにくくなる） */
export function snapBpm(bpm: number): number {
  const r = Math.round(bpm)
  if (Math.abs(bpm - r) < 0.15) return r
  return Math.round(bpm * 100) / 100
}

/** エンベロープの、時刻 t（秒）での値（線形補間） */
function sampleEnv(env: Envelope, t: number): number {
  const x = t / env.hopSec
  const i = Math.floor(x)
  if (i < 0 || i + 1 >= env.values.length) return 0
  const f = x - i
  return env.values[i] * (1 - f) + env.values[i + 1] * f
}

/** 拍の位置の周り（±窓）の最大値。拍の候補が数 ms ずれていても拾えるように */
function peakNear(env: Envelope, t: number, win = 0.012): number {
  let m = 0
  for (let d = -win; d <= win + 1e-9; d += env.hopSec) m = Math.max(m, sampleEnv(env, t + d))
  return m
}

/** 拍の候補を、テンポがそろっているまとまりに分ける（拍番号の範囲） */
export function splitTempoRuns(ticks: number[]): { from: number; to: number; bpm: number }[] {
  if (ticks.length < WINDOW_BEATS * 2) {
    return [{ from: 0, to: ticks.length - 1, bpm: fitBpm(ticks) }]
  }
  // WINDOW_BEATS 拍ごとの局所的な BPM
  const wins: { from: number; to: number; bpm: number }[] = []
  for (let i = 0; i + WINDOW_BEATS < ticks.length; i += WINDOW_BEATS) {
    const seg = ticks.slice(i, i + WINDOW_BEATS + 1)
    wins.push({ from: i, to: i + WINDOW_BEATS, bpm: fitBpm(seg) })
  }
  // 前のまとまりとテンポが近ければつなげる
  const runs: { from: number; to: number; bpms: number[] }[] = []
  for (const w of wins) {
    const last = runs[runs.length - 1]
    const ref = last ? median(last.bpms) : 0
    if (last && Math.abs(w.bpm - ref) / ref <= TEMPO_TOLERANCE) {
      last.to = w.to
      last.bpms.push(w.bpm)
    } else {
      runs.push({ from: w.from, to: w.to, bpms: [w.bpm] })
    }
  }
  runs[runs.length - 1].to = ticks.length - 1
  // 短すぎるまとまり（2窓未満）は前後の長い方へ吸収する（拍の取りこぼしによる誤差）
  const merged: typeof runs = []
  for (const r of runs) {
    if (r.bpms.length < 2 && merged.length > 0) {
      merged[merged.length - 1].to = r.to
    } else if (r.bpms.length < 2 && merged.length === 0) {
      merged.push(r)
    } else if (merged.length > 0 && merged[merged.length - 1].bpms.length < 2) {
      const short = merged.pop()!
      merged.push({ from: short.from, to: r.to, bpms: r.bpms })
    } else {
      merged.push(r)
    }
  }
  return merged.map((r) => ({ from: r.from, to: r.to, bpm: fitBpm(ticks.slice(r.from, r.to + 1)) }))
}

/**
 * 拍の候補に直線を当てはめて BPM を出す。取りこぼし・二重拾いに強いよう、間隔の中央値で拍番号を振る。
 * 直線から大きく外れた候補（拍のないイントロなどで拾った音）は除いて当てはめ直す。
 */
export function fitBpm(ticks: number[]): number {
  if (ticks.length < 2) return 120
  const iv: number[] = []
  for (let i = 1; i < ticks.length; i++) iv.push(ticks[i] - ticks[i - 1])
  const p0 = median(iv)
  const idx: number[] = [0]
  for (let i = 1; i < ticks.length; i++) idx.push(idx[i - 1] + Math.max(1, Math.round((ticks[i] - ticks[i - 1]) / p0)))
  let use = ticks.map((_, i) => i)
  let period = p0
  let icpt = ticks[0]
  for (let round = 0; round < 4; round++) {
    const n = use.length
    if (n < 2) break
    const mx = use.reduce((a, i) => a + idx[i], 0) / n
    const my = use.reduce((a, i) => a + ticks[i], 0) / n
    let num = 0
    let den = 0
    for (const i of use) {
      num += (idx[i] - mx) * (ticks[i] - my)
      den += (idx[i] - mx) ** 2
    }
    if (den <= 0) break
    period = num / den
    icpt = my - period * mx
    const keep = use.filter((i) => Math.abs(ticks[i] - (icpt + period * idx[i])) < period * 0.12)
    if (keep.length === use.length || keep.length < Math.max(8, ticks.length * 0.3)) break
    use = keep
  }
  return 60 / period
}

function median(a: number[]): number {
  const s = [...a].sort((x, y) => x - y)
  return s[Math.floor(s.length / 2)]
}

/**
 * 1拍の長さ period で、区間 [t0, t1) の中で低音の立ち上がりが一番そろう位置（0〜period 秒）を探す。
 * essentia.js の拍が裏拍（ハイハット）に乗っていても、キックの位置に直る。
 */
export function bestPhase(env: Envelope, period: number, t0: number, t1: number, stepSec = 0.002): number {
  let best = 0
  let bestScore = -1
  for (let ph = 0; ph < period; ph += stepSec) {
    let score = 0
    const k0 = Math.ceil((t0 - ph) / period)
    for (let t = ph + k0 * period; t < t1; t += period) score += sampleEnv(env, t)
    if (score > bestScore) {
      bestScore = score
      best = ph
    }
  }
  return best
}

/** 4拍のうち、どれが小節の頭か。全体の立ち上がり（拍ごとの最大値）を小節ごとに足して一番強い拍 */
export function bestDownbeat(full: Envelope, low: Envelope, firstBeat: number, period: number, t1: number, beatsPerBar = 4): number {
  const scores = new Array(beatsPerBar).fill(0)
  let k = 0
  for (let t = firstBeat; t < t1; t += period, k++) {
    scores[k % beatsPerBar] += peakNear(full, t) + 0.5 * peakNear(low, t)
  }
  let best = 0
  for (let i = 1; i < beatsPerBar; i++) if (scores[i] > scores[best]) best = i
  // 強弱がはっきりしない曲（差が 5% 未満）は、曲の最初の拍を1拍目にする（曲は小節の頭から始まることが多い）
  const min = Math.min(...scores)
  if (scores[best] < min * 1.05) return 0
  return best
}

/** 拍グリッドを決める */
export function detectGrid(input: GridDetectInput): GridDetectResult {
  const ticks = input.ticks.filter((t) => t >= 0 && t <= input.durationSec)
  if (ticks.length < 8) {
    // 拍がほとんど取れない曲：essentia の BPM と、最初の強い低音だけで決める
    const bpm = snapBpm(input.bpm > 0 ? input.bpm : 120)
    const period = 60 / bpm
    const ph = bestPhase(input.low, period, 0, input.durationSec)
    return { bpm, beatOffsetMs: Math.round(ph * 1000), beatGrid: [] }
  }

  const runs = splitTempoRuns(ticks)
  const sections: BeatGridSection[] = []
  runs.forEach((r, i) => {
    const bpm = snapBpm(r.bpm)
    const period = 60 / bpm
    const t0 = i === 0 ? 0 : ticks[r.from]
    const t1 = i === runs.length - 1 ? input.durationSec : ticks[runs[i + 1].from]
    const ph = bestPhase(input.low, period, t0, t1)
    // 区間の中で最初の拍
    let first = ph + Math.ceil((t0 - ph) / period - 1e-9) * period
    if (i === 0) {
      const db = bestDownbeat(input.full, input.low, first, period, t1)
      first += db * period
      // 曲の頭まで小節単位でさかのぼる（0 以上で最初の小節の頭）
      first -= Math.floor(first / (period * 4)) * period * 4
    }
    sections.push({ startMs: Math.round(first * 1000 * 10) / 10, bpm, beatsPerBar: 4 })
  })

  // 2つ目以降の区間の頭を、前の区間の小節の頭にそろえる（区間の頭は小節の頭）
  for (let i = 1; i < sections.length; i++) {
    const prev = sections[i - 1]
    const barMs = (60000 / prev.bpm) * prev.beatsPerBar
    const bars = Math.max(1, Math.round((sections[i].startMs - prev.startMs) / barMs))
    sections[i].startMs = Math.round((prev.startMs + bars * barMs) * 10) / 10
  }
  // 同じテンポで続く区間はまとめる
  const merged = sections.filter((s, i) => i === 0 || Math.abs(s.bpm - sections[i - 1].bpm) / s.bpm > TEMPO_TOLERANCE / 2)

  return {
    bpm: merged[0].bpm,
    beatOffsetMs: merged[0].startMs,
    beatGrid: merged.length > 1 ? merged : [],
  }
}

// ---- 音から立ち上がりの強さを作る（ワーカーで使う。純粋な計算） ----

/**
 * モノラルの音から、低音（〜150Hz）と全体の立ち上がりの強さを作る。
 * 低音は2次のローパス、立ち上がりはフレームごとの音量の増え分（負は0）。
 */
export function onsetEnvelopes(samples: Float32Array, sampleRate: number, hopSec = 0.005): { low: Envelope; full: Envelope } {
  const hop = Math.max(1, Math.round(sampleRate * hopSec))
  const frames = Math.floor(samples.length / hop)
  const lowE = new Float32Array(frames)
  const fullE = new Float32Array(frames)
  // RBJ ローパス 150Hz
  const w0 = (2 * Math.PI * 150) / sampleRate
  const alpha = Math.sin(w0) / (2 * Math.SQRT1_2)
  const cosw = Math.cos(w0)
  const a0 = 1 + alpha
  const b0 = (1 - cosw) / 2 / a0
  const b1 = (1 - cosw) / a0
  const b2 = b0
  const a1 = (-2 * cosw) / a0
  const a2 = (1 - alpha) / a0
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0
  let prevFull = 0
  let prevHigh = 0
  for (let f = 0; f < frames; f++) {
    let sl = 0
    let sf = 0
    let sh = 0
    let px = f > 0 ? samples[f * hop - 1] : 0
    for (let i = f * hop; i < (f + 1) * hop; i++) {
      const x = samples[i]
      const y = b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
      x2 = x1; x1 = x; y2 = y1; y1 = y
      sl += y * y
      sf += x * x
      // 高い音の目安：差分（1次のハイパス）
      const d = x - px
      sh += d * d
      px = x
    }
    lowE[f] = Math.sqrt(sl / hop)
    const full = Math.sqrt(sf / hop)
    const high = Math.sqrt(sh / hop)
    fullE[f] = Math.max(0, full - prevFull) + Math.max(0, high - prevHigh)
    prevFull = full
    prevHigh = high
  }
  // 低音は音量の増え分にする
  const lowOn = new Float32Array(frames)
  for (let f = 1; f < frames; f++) lowOn[f] = Math.max(0, lowE[f] - lowE[f - 1])
  return { low: { hopSec: hop / sampleRate, values: lowOn }, full: { hopSec: hop / sampleRate, values: fullE } }
}

// ---- キー ----

const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']
const FLAT_TO_SHARP: Record<string, string> = { Db: 'C#', Eb: 'D#', Gb: 'F#', Ab: 'G#', Bb: 'A#' }
/** カメロット：メジャー（B）とマイナー（A）の番号 */
const CAMELOT_MAJOR: Record<string, number> = { B: 1, 'F#': 2, 'C#': 3, 'G#': 4, 'D#': 5, 'A#': 6, F: 7, C: 8, G: 9, D: 10, A: 11, E: 12 }
const CAMELOT_MINOR: Record<string, number> = { 'G#': 1, 'D#': 2, 'A#': 3, F: 4, C: 5, G: 6, D: 7, A: 8, E: 9, B: 10, 'F#': 11, 'C#': 12 }

/** 「Am」「F#」「Bbm」「8A」などを、表示用のキー（C / C#m の形）にそろえる。読めなければ null */
export function normalizeKey(input: string): string | null {
  const s = input.trim()
  if (!s) return null
  const cam = /^(\d{1,2})\s*([ABab])$/.exec(s)
  if (cam) {
    const n = Number(cam[1])
    const minor = cam[2].toUpperCase() === 'A'
    const table = minor ? CAMELOT_MINOR : CAMELOT_MAJOR
    const root = Object.keys(table).find((k) => table[k] === n)
    return root ? `${root}${minor ? 'm' : ''}` : null
  }
  const m = /^([A-Ga-g])([#b♯♭]?)\s*(m|min|minor|maj|major)?$/i.exec(s)
  if (!m) return null
  let root = m[1].toUpperCase() + (m[2] === '♯' ? '#' : m[2] === '♭' ? 'b' : m[2])
  root = FLAT_TO_SHARP[root] ?? root
  if (root === 'Cb') root = 'B'
  if (root === 'Fb') root = 'E'
  if (root === 'E#') root = 'F'
  if (root === 'B#') root = 'C'
  if (!SHARP.includes(root)) return null
  const minor = !!m[3] && /^m(in(or)?)?$/i.test(m[3])
  return `${root}${minor ? 'm' : ''}`
}

/** 表示用のキー → カメロット表記（例：Am → 8A） */
export function camelot(key: string | null): string | null {
  if (!key) return null
  const k = normalizeKey(key)
  if (!k) return null
  const minor = k.endsWith('m')
  const root = minor ? k.slice(0, -1) : k
  const n = (minor ? CAMELOT_MINOR : CAMELOT_MAJOR)[root]
  return n ? `${n}${minor ? 'A' : 'B'}` : null
}

/** essentia.js の KeyExtractor の結果（key: 'A', scale: 'minor'）を表示用のキーにする */
export function keyFromEssentia(key: string, scale: string): string | null {
  return normalizeKey(`${key}${scale === 'minor' ? 'm' : ''}`)
}
