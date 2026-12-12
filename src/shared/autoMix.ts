// オートトランジション（F-11）：2曲の BPM・キー・曲尾と曲頭の盛り上がりから、つなぎの種類・長さ・位置を選ぶ。
// 編集（保存）していない曲の組で、SETTINGS の既定が AUTO のときに使う。純粋な計算なので単体テストする
import { camelot } from './beatDetect'
import type { PresetId, TransitionChoice } from './transition'

export interface AutoMixInput {
  outBpm: number | null
  inBpm: number | null
  outKey: string | null
  inKey: string | null
  /** 抜ける曲の終わりの小節ごとの音の大きさ（曲全体の平均を 1 とした値、古い順）。分からなければ null */
  outTail: number[] | null
  /** 入る曲の頭（最初の1拍目から）の小節ごとの音の大きさ */
  inHead: number[] | null
  /** ビートマッチングできるテンポ差の上限（%） */
  maxPct: number
}

export interface AutoMixResult extends TransitionChoice {
  /** なぜそう選んだか（画面に出す） */
  reason: string
}

/** 静かとみなす大きさ（曲全体の平均との比） */
const QUIET = 0.85
/** 無音とみなす大きさ */
const SILENT = 0.2

/** カメロット表記で相性がよいか（同じ・となり・同じ番号の長短）。分からなければ true */
export function keysCompatible(a: string | null, b: string | null): boolean {
  const ca = camelot(a)
  const cb = camelot(b)
  if (!ca || !cb) return true
  const na = Number(ca.slice(0, -1))
  const nb = Number(cb.slice(0, -1))
  const la = ca.slice(-1)
  const lb = cb.slice(-1)
  if (na === nb) return true
  const d = Math.min((na - nb + 12) % 12, (nb - na + 12) % 12)
  return la === lb && d === 1
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 1)

export function chooseAutoMix(x: AutoMixInput): AutoMixResult {
  // 抜ける曲の終わりが無音（フェードアウト・無音の尻尾）なら、その手前でつなぐ
  let shiftBars = 0
  if (x.outTail?.length) {
    let silent = 0
    for (let i = x.outTail.length - 1; i >= 0 && x.outTail[i] < SILENT; i--) silent++
    if (silent >= 2) shiftBars = -Math.min(16, silent)
  }
  const pick = (preset: PresetId, lengthBars: number, reason: string): AutoMixResult => ({
    preset,
    lengthBars,
    ...(shiftBars ? { shiftBars } : {}),
    reason: shiftBars ? `${reason}（曲尾の無音 ${-shiftBars} 小節の手前で）` : reason,
  })

  if (x.outBpm && x.inBpm) {
    const pct = Math.abs(x.outBpm / x.inBpm - 1) * 100
    if (pct > x.maxPct) return pick('echoOut', 4, `テンポ差 ${pct.toFixed(1)}% が大きいので、エコーで切る`)
  }
  if (!keysCompatible(x.outKey, x.inKey)) return pick('filterRise', 8, 'キーが合わないので、フィルターで重なりを薄くする')
  const outroQuiet = x.outTail ? mean(x.outTail.slice(-8)) < QUIET : false
  const introQuiet = x.inHead ? mean(x.inHead.slice(0, 8)) < QUIET : false
  if (outroQuiet && introQuiet) return pick('bassSwap', 16, '曲尾も曲頭も静かなので、長く重ねる')
  if (introQuiet) return pick('bassSwap', 8, '曲頭が静かなので、低音を入れ替えて重ねる')
  if (outroQuiet) return pick('fade', 8, '曲尾が静かなので、フェードで重ねる')
  return pick('bassSwap', 4, 'どちらも盛り上がっているので、短く重ねる')
}

/**
 * 小節ごとの音の大きさ（RMS）を、曲全体の RMS との比で返す。barTimes は小節の頭の時刻（秒、昇順）。
 * 音は間引いて数える（表示・判断用なので十分）
 */
export function barLoudness(samples: Float32Array, sampleRate: number, barTimes: number[], overallRms: number): number[] {
  const out: number[] = []
  const STEP = 16
  for (let i = 0; i + 1 < barTimes.length; i++) {
    const a = Math.max(0, Math.floor(barTimes[i] * sampleRate))
    const b = Math.min(samples.length, Math.floor(barTimes[i + 1] * sampleRate))
    let sum = 0
    let n = 0
    for (let j = a; j < b; j += STEP) {
      sum += samples[j] * samples[j]
      n++
    }
    out.push(n && overallRms > 0 ? Math.sqrt(sum / n) / overallRms : 0)
  }
  return out
}

export function overallRms(samples: Float32Array): number {
  let sum = 0
  let n = 0
  for (let j = 0; j < samples.length; j += 64) {
    sum += samples[j] * samples[j]
    n++
  }
  return n ? Math.sqrt(sum / n) : 0
}
