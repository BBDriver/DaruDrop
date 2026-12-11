import { describe, expect, it } from 'vitest'
import {
  bestPhase,
  camelot,
  detectGrid,
  fitBpm,
  keyFromEssentia,
  normalizeKey,
  snapBpm,
  splitTempoRuns,
  type Envelope,
} from '../src/shared/beatDetect'

const HOP = 0.005

/** 指定の時刻に立ち上がりのあるエンベロープ */
function env(durationSec: number, hits: { t: number; v: number }[]): Envelope {
  const values = new Float32Array(Math.ceil(durationSec / HOP))
  for (const h of hits) {
    const i = Math.round(h.t / HOP)
    if (i >= 0 && i < values.length) values[i] += h.v
  }
  return { hopSec: HOP, values }
}

/** offset 秒から period ごとの拍。accentEvery 拍ごとに強くする */
function beats(offset: number, period: number, until: number, accentEvery = 0, accentFrom = 0) {
  const out: { t: number; v: number }[] = []
  let k = 0
  for (let t = offset; t < until; t += period, k++) {
    out.push({ t, v: accentEvery && (k - accentFrom) % accentEvery === 0 ? 2 : 1 })
  }
  return out
}

describe('BPM', () => {
  it('整数に近い BPM はそろえる', () => {
    expect(snapBpm(127.93)).toBe(128)
    expect(snapBpm(123.6)).toBe(123.6)
  })
  it('拍の取りこぼしがあっても BPM が合う', () => {
    const t = beats(0.1, 0.5, 30).map((x) => x.t).filter((_, i) => i % 7 !== 3)
    expect(fitBpm(t)).toBeCloseTo(120, 1)
  })
})

describe('拍の位置', () => {
  it('essentia の拍が裏拍でも、キックの位置に合わせ直す', () => {
    const low = env(30, beats(0.13, 0.5, 30))
    const ph = bestPhase(low, 0.5, 0, 30)
    expect(ph).toBeCloseTo(0.13, 2)
  })
  it('1拍目：小節の頭が強い曲は、その拍を1拍目にする', () => {
    const dur = 60
    const period = 60 / 128
    const offset = 0.3
    // キックは毎拍、全体の立ち上がりは3拍目（k=2）から4拍ごとに強い（クラッシュなど）
    const low = env(dur, beats(offset, period, dur))
    const full = env(dur, beats(offset, period, dur, 4, 2))
    // essentia の拍は裏拍に乗っている
    const ticks = beats(offset + period / 2, period, dur).map((x) => x.t)
    const r = detectGrid({ ticks, bpm: 127.9, low, full, durationSec: dur })
    expect(r.bpm).toBe(128)
    expect(r.beatGrid).toEqual([])
    // 小節の頭 = offset + 2拍。そこから小節単位で曲の頭までさかのぼる
    const downbeat = offset + 2 * period
    const expected = (downbeat - Math.floor(downbeat / (4 * period)) * 4 * period) * 1000
    expect(r.beatOffsetMs).toBeCloseTo(expected, -1)
  })
  it('途中でテンポが変わる曲は区間を分ける', () => {
    const a = beats(0.2, 0.5, 40).map((x) => x.t) // 120BPM を 40秒
    const last = a[a.length - 1]
    const b = beats(last + 60 / 140, 60 / 140, 80).map((x) => x.t) // 140BPM
    const ticks = [...a, ...b]
    const runs = splitTempoRuns(ticks)
    expect(runs).toHaveLength(2)
    expect(snapBpm(runs[0].bpm)).toBe(120)
    expect(snapBpm(runs[1].bpm)).toBe(140)
    const low = env(80, [...a, ...b].map((t) => ({ t, v: 1 })))
    const r = detectGrid({ ticks, bpm: 120, low, full: low, durationSec: 80 })
    expect(r.beatGrid).toHaveLength(2)
    expect(r.beatGrid[1].bpm).toBe(140)
    // 2つ目の区間の頭は、1つ目の区間の小節の頭
    const barMs = 2000
    expect(((r.beatGrid[1].startMs - r.beatGrid[0].startMs) / barMs) % 1).toBeCloseTo(0, 5)
  })
  it('揺れが小さい曲は1区間のまま', () => {
    const ticks = beats(0.1, 0.5, 120).map((x, i) => x.t + (i % 2 ? 0.004 : -0.004))
    expect(splitTempoRuns(ticks)).toHaveLength(1)
  })
})

describe('キー', () => {
  it('いろいろな書き方をそろえる', () => {
    expect(normalizeKey('am')).toBe('Am')
    expect(normalizeKey('Bb minor')).toBe('A#m')
    expect(normalizeKey('F#')).toBe('F#')
    expect(normalizeKey('8A')).toBe('Am')
    expect(normalizeKey('8B')).toBe('C')
    expect(normalizeKey('H')).toBeNull()
  })
  it('カメロット表記', () => {
    expect(camelot('Am')).toBe('8A')
    expect(camelot('C')).toBe('8B')
    expect(camelot('F#m')).toBe('11A')
    expect(camelot(null)).toBeNull()
  })
  it('essentia の結果から', () => {
    expect(keyFromEssentia('A', 'minor')).toBe('Am')
    expect(keyFromEssentia('Eb', 'major')).toBe('D#')
  })
})

describe('1拍目（強弱がない曲）', () => {
  it('どの拍も同じ強さなら、曲の最初の拍を1拍目にする', () => {
    const dur = 40
    const low = env(dur, beats(0.5, 0.5, dur))
    const ticks = beats(0.5, 0.5, dur).map((x) => x.t)
    const r = detectGrid({ ticks, bpm: 120, low, full: low, durationSec: dur })
    expect(r.beatOffsetMs).toBeCloseTo(500, -1)
  })
})
