// トランジション編集（F-13）の計算。点の追加・移動・削除、拍への吸着、編集用の下書きの作り方。
// 画面から切り離した純粋な計算なので単体テストする
import { barAtMs, beatAtMs, msAtBar, msAtBeat, type BeatGrid } from './beatgrid'
import { FALLBACK_BPM, LANES, buildPreset, fitLengthBars, outShiftBeats, type AutomationPoint, type CurveType, type LaneName, type Lanes, type TransitionChoice, type TransitionSpec } from './transition'

/** 吸着の細かさ（拍）。0 は吸着なし。'bar' は 1 小節 */
export type Snap = 'bar' | 1 | 0.5 | 0.25 | 0

export const SNAPS: { id: Snap; label: string }[] = [
  { id: 'bar', label: '1 BAR' },
  { id: 1, label: '1 BEAT' },
  { id: 0.5, label: '1/2' },
  { id: 0.25, label: '1/4' },
  { id: 0, label: 'OFF' },
]

/** 拍位置を吸着させる */
export function snapBeat(beat: number, snap: Snap, beatsPerBar: number): number {
  const step = snap === 'bar' ? beatsPerBar : snap
  if (!step) return Math.round(beat * 1000) / 1000
  return Math.round(beat / step) * step
}

export type Side = 'out' | 'in'

/** 編集中の線（プリセットの線をもとに、編集すると custom になる） */
export interface EditDraft {
  choice: TransitionChoice
  /** 今の線（choice.custom があればそれ、なければプリセットから作ったもの） */
  spec: TransitionSpec
  /**
   * この組の設定を持たず、SETTINGS の既定（AUTO なら曲を見て自動）に任せる。保存するとこの組の設定を消す。
   * 線や長さを編集すると外れる
   */
  useDefault?: boolean
}

/** choice から、画面で編集する線を作る */
export function draftFrom(choice: TransitionChoice, beatsPerBar: number): EditDraft {
  const base = buildPreset(choice.preset, choice.lengthBars, beatsPerBar)
  const spec: TransitionSpec = choice.custom
    ? { ...base, overlapBars: choice.custom.overlapBars, out: choice.custom.out, in: choice.custom.in }
    : base
  return { choice, spec }
}

/** 線を変えた下書き（custom にする） */
function withLanes(d: EditDraft, side: Side, lane: LaneName, points: AutomationPoint[]): EditDraft {
  const lanes: Lanes = { ...d.spec[side], [lane]: points }
  if (points.length === 0) delete lanes[lane]
  const spec: TransitionSpec = { ...d.spec, [side]: lanes }
  return { spec, choice: { ...d.choice, custom: { overlapBars: spec.overlapBars, out: spec.out, in: spec.in } } }
}

const clampValue = (lane: LaneName, v: number): number => Math.max(LANES[lane].min, Math.min(LANES[lane].max, v))
const clampBeat = (d: EditDraft, beat: number, beatsPerBar: number): number =>
  Math.max(0, Math.min(d.spec.overlapBars * beatsPerBar, beat))

/** 点の並び順：拍位置の順。同じ拍位置は元の順を保つ（縦に跳ぶ2点） */
function sorted(points: AutomationPoint[]): AutomationPoint[] {
  return points.map((p, i) => ({ p, i })).sort((a, b) => a.p.beat - b.p.beat || a.i - b.i).map((x) => x.p)
}

/** 点を足す。足した点の番号も返す */
export function addPoint(d: EditDraft, side: Side, lane: LaneName, beat: number, value: number, beatsPerBar: number): { draft: EditDraft; index: number } {
  const pts = d.spec[side][lane] ?? []
  const b = clampBeat(d, beat, beatsPerBar)
  // 前の点のつなぎ方を引き継ぐ（なければ直線）
  const before = [...pts].reverse().find((p) => p.beat <= b)
  const np: AutomationPoint = { beat: b, value: clampValue(lane, value), curve: before?.curve ?? 'linear' }
  // 線が無かったときは、つなぎの頭と終わりに元の値（何もかからない値）の点を置いてから足す
  const end = d.spec.overlapBars * beatsPerBar
  const neutral = LANES[lane].neutral
  const base: AutomationPoint[] = pts.length
    ? pts
    : [
        { beat: 0, value: neutral, curve: 'linear' },
        { beat: end, value: neutral, curve: 'linear' },
      ]
  const next = sorted([...base, np])
  return { draft: withLanes(d, side, lane, next), index: next.indexOf(np) }
}

/** 点を動かす。動かした後の番号を返す（拍位置で並べ直すため） */
export function movePoint(d: EditDraft, side: Side, lane: LaneName, index: number, beat: number, value: number, beatsPerBar: number): { draft: EditDraft; index: number } {
  const pts = d.spec[side][lane] ?? []
  if (!pts[index]) return { draft: d, index }
  const moved: AutomationPoint = { ...pts[index], beat: clampBeat(d, beat, beatsPerBar), value: clampValue(lane, value) }
  const rest = pts.filter((_, i) => i !== index)
  // 同じ拍位置の点がある場合、元の前後関係を保つ（縦に跳ぶ形が入れ替わらないように）
  const next = [...rest]
  let at = next.findIndex((p) => p.beat > moved.beat || (p.beat === moved.beat && pts.indexOf(p) > index))
  if (at < 0) at = next.length
  next.splice(at, 0, moved)
  return { draft: withLanes(d, side, lane, next), index: at }
}

export function removePoint(d: EditDraft, side: Side, lane: LaneName, index: number): EditDraft {
  const pts = d.spec[side][lane] ?? []
  return withLanes(d, side, lane, pts.filter((_, i) => i !== index))
}

/** index の点から次の点までのつなぎ方を変える */
export function setCurve(d: EditDraft, side: Side, lane: LaneName, index: number, curve: CurveType): EditDraft {
  const pts = d.spec[side][lane] ?? []
  if (!pts[index]) return d
  return withLanes(d, side, lane, pts.map((p, i) => (i === index ? { ...p, curve } : p)))
}

/** つなぎの長さ（小節）を変える。編集した線は、長さに合わせて拍位置を伸び縮みさせる */
export function setLength(d: EditDraft, lengthBars: number, beatsPerBar: number): EditDraft {
  if (!d.choice.custom) return draftFrom({ ...d.choice, lengthBars }, beatsPerBar)
  const old = d.spec.overlapBars
  const overlapBars = old > 0 ? lengthBars : 0
  const k = old > 0 ? lengthBars / old : 1
  const scale = (lanes: Lanes): Lanes => {
    const r: Lanes = {}
    for (const [name, pts] of Object.entries(lanes) as [LaneName, AutomationPoint[]][]) {
      r[name] = pts.map((p) => ({ ...p, beat: Math.round(p.beat * k * 1000) / 1000 }))
    }
    return r
  }
  const spec: TransitionSpec = { ...d.spec, lengthBars, overlapBars, out: scale(d.spec.out), in: scale(d.spec.in) }
  return { spec, choice: { ...d.choice, lengthBars, custom: { overlapBars, out: spec.out, in: spec.in } } }
}

/** プリセットを選び直す（編集した線は捨てる） */
export function applyPreset(d: EditDraft, preset: TransitionChoice['preset'], beatsPerBar: number): EditDraft {
  const { custom: _c, ...rest } = d.choice
  return draftFrom({ ...rest, preset }, beatsPerBar)
}

/** 画面の点に一番近い点（距離 maxPx 以内）。toPx は (beat, value) → [x, y] */
export function hitPoint(points: AutomationPoint[], x: number, y: number, toPx: (beat: number, value: number) => [number, number], maxPx: number): number {
  let best = -1
  let bestD = maxPx * maxPx
  points.forEach((p, i) => {
    const [px, py] = toPx(p.beat, p.value)
    const dd = (px - x) ** 2 + (py - y) ** 2
    if (dd <= bestD) {
      bestD = dd
      best = i
    }
  })
  return best
}

// ---- 2曲の並べ方（Player.planMix と同じ決め方。編集画面と試聴で位置がずれないように） ----


export interface MixLayout {
  /** 抜ける曲の、つなぎの開始位置（秒） */
  startSec: number
  /** 抜ける曲の終わりの区間の拍の長さ・拍子 */
  secPerBeat: number
  beatsPerBar: number
  /** つなぎの開始位置の、抜ける曲の拍番号（グリッドが無ければ null） */
  outBeat0: number | null
  /** 入る曲の鳴らし始め（秒、最初の1拍目）と、その拍番号 */
  inStartSec: number
  inBeat0: number | null
  /** 実際に使う種類と長さ（短い曲では縮む） */
  preset: TransitionChoice['preset']
  lengthBars: number
}

export function mixLayout(
  choice: TransitionChoice,
  outGrid: BeatGrid | null,
  outDurSec: number,
  inGrid: BeatGrid | null,
  inDurSec: number,
): MixLayout {
  let secPerBeat = 60 / FALLBACK_BPM
  let beatsPerBar = 4
  if (outGrid) {
    const tail = barAtMs(outGrid, Math.max(0, outDurSec * 1000 - 1))
    secPerBeat = 60 / tail.bpm
    beatsPerBar = tail.beatsPerBar
  }
  const secPerBar = secPerBeat * beatsPerBar
  const { preset, lengthBars } = fitLengthBars(choice.preset, choice.lengthBars, secPerBar, outDurSec, inDurSec)
  const startSec = outStartSec(outGrid, outDurSec, preset, lengthBars, secPerBeat, beatsPerBar, outShiftBeats(choice, beatsPerBar))
  // なし（曲の終わりで次の曲）は、ずらしていなければ曲の頭から
  const inStartSec = preset === 'none' && !choice.inOffsetBeats ? 0 : inStartSecOf(inGrid, inDurSec, choice.inOffsetBeats ?? 0, secPerBeat)
  return {
    startSec,
    secPerBeat,
    beatsPerBar,
    outBeat0: outGrid ? beatAtMs(outGrid, startSec * 1000) : null,
    inStartSec,
    inBeat0: inGrid ? beatAtMs(inGrid, inStartSec * 1000) : null,
    preset,
    lengthBars,
  }
}

/**
 * 抜ける曲の、つなぎを始める位置（秒）。既定は「曲の終わり − 長さ」を含む小節の頭。
 * そこから shiftBeats 拍ずらす（端数なら拍の途中から）。なしは曲の終わり
 */
export function outStartSec(
  grid: BeatGrid | null,
  durSec: number,
  preset: TransitionChoice['preset'],
  lengthBars: number,
  secPerBeat: number,
  beatsPerBar: number,
  shiftBeats: number,
): number {
  if (preset === 'none') return durSec
  const anchor = durSec - lengthBars * secPerBeat * beatsPerBar
  let sec: number
  if (grid) {
    const barHead = msAtBar(grid, barAtMs(grid, Math.max(0, anchor) * 1000).bar)
    sec = msAtBeat(grid, beatAtMs(grid, barHead) + shiftBeats) / 1000
  } else sec = anchor + shiftBeats * secPerBeat
  return Math.max(0, Math.min(durSec, sec))
}

/**
 * 入る曲を鳴らし始める位置（秒）。最初の1拍目から offsetBeats 拍あと（負なら前）。
 * 拍グリッドが無ければ曲の頭から、抜ける曲の拍の長さで数える。曲の終わり近くにはしない
 */
export function inStartSecOf(grid: BeatGrid | null, durSec: number, offsetBeats: number, secPerBeat: number): number {
  let sec: number
  if (grid) {
    const first = Math.max(0, msAtBar(grid, 0))
    sec = msAtBeat(grid, beatAtMs(grid, first) + offsetBeats) / 1000
  } else sec = offsetBeats * secPerBeat
  return Math.max(0, Math.min(Math.max(0, durSec - 1), sec))
}

/** つなぎの拍位置 → 曲の中の秒（拍グリッドに沿う。無ければ一定の速さ） */
export function secAtMixBeat(grid: BeatGrid | null, beat0: number | null, startSec: number, secPerBeat: number, beat: number): number {
  if (grid && beat0 !== null) return msAtBeat(grid, beat0 + beat) / 1000
  return startSec + beat * secPerBeat
}
