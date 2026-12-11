// トランジション（F-09, F-10）の定義。位置は秒ではなく拍で持つ（BPMを直しても線が拍からずれない）

/** 点から次の点までのつなぎ方 */
export type CurveType = 'linear' | 'curve' | 'step'

/** 線（オートメーション）の1点。value は線ごとの単位（下の LANES を参照） */
export interface AutomationPoint {
  /** つなぎの開始からの拍位置 */
  beat: number
  value: number
  /** この点から次の点までのつなぎ方 */
  curve: CurveType
}

/** 動かせる線 */
export type LaneName = 'volume' | 'eqLow' | 'eqMid' | 'eqHigh' | 'filter'

export const LANES: Record<LaneName, { label: string; min: number; max: number; neutral: number }> = {
  /** 音量 0〜1 */
  volume: { label: 'VOL', min: 0, max: 1, neutral: 1 },
  /** EQ 0〜1（1 で そのまま、0 で ほぼ消す） */
  eqLow: { label: 'LOW', min: 0, max: 1, neutral: 1 },
  eqMid: { label: 'MID', min: 0, max: 1, neutral: 1 },
  eqHigh: { label: 'HIGH', min: 0, max: 1, neutral: 1 },
  /** フィルター -1〜1（0 でかからない、負でローパス、正でハイパス） */
  filter: { label: 'FILTER', min: -1, max: 1, neutral: 0 },
}

export type Lanes = Partial<Record<LaneName, AutomationPoint[]>>

/** プリセット。MVP はフェード・ベース入れ替え・カット（なし＝曲間を空けずにつなぐ） */
export type PresetId = 'fade' | 'bassSwap' | 'cut' | 'none'

export const PRESETS: { id: PresetId; label: string; note: string }[] = [
  { id: 'fade', label: 'FADE', note: '2曲の音量を入れ替える' },
  { id: 'bassSwap', label: 'BASS SWAP', note: '中間で低音を入れ替える' },
  { id: 'cut', label: 'CUT', note: 'つなぎの位置で一瞬で切り替える' },
  { id: 'none', label: 'NONE', note: '曲の終わりで次の曲を始める（重ねない）' },
]

export const LENGTH_BARS = [4, 8, 16, 32] as const

export function presetLabel(id: PresetId): string {
  return PRESETS.find((p) => p.id === id)?.label ?? id
}

/** つなぎの中身。2曲それぞれの線と、つなぎの長さ */
export interface TransitionSpec {
  preset: PresetId
  /** 抜けていく曲の終わりから何小節前でつなぎ始めるか */
  lengthBars: number
  /** 2曲が重なる長さ（小節）。カット・なしは 0 */
  overlapBars: number
  out: Lanes
  in: Lanes
}

/** transitions.json の1件（曲の組ごとの設定）。保存していない組は既定のつなぎ方を使う */
export interface TransitionRecord {
  fromId: string
  toId: string
  preset: PresetId
  lengthBars: number
  updatedAt: string
}

export const transitionKey = (fromId: string, toId: string): string => `${fromId}>${toId}`

/** プリセットから線を作る。beatsPerBar は拍子（ステップ4以降で曲の拍グリッドから入る） */
export function buildPreset(preset: PresetId, lengthBars: number, beatsPerBar = 4): TransitionSpec {
  const B = lengthBars * beatsPerBar
  const bar = (b: number): number => Math.round(b / beatsPerBar) * beatsPerBar
  switch (preset) {
    case 'fade':
      return {
        preset,
        lengthBars,
        overlapBars: lengthBars,
        out: { volume: [p(0, 1, 'curve'), p(B, 0)] },
        in: { volume: [p(0, 0, 'curve'), p(B, 1)] },
      }
    case 'bassSwap': {
      // 入ってくる曲は低音を消して上げていき、真ん中の小節頭で低音だけ入れ替える
      const half = Math.max(beatsPerBar, bar(B / 2))
      const rise = Math.max(beatsPerBar, bar(B / 4))
      const fall = Math.min(B, Math.max(half, bar((B * 3) / 4)))
      return {
        preset,
        lengthBars,
        overlapBars: lengthBars,
        out: {
          volume: [p(0, 1, 'linear'), p(fall, 1, 'curve'), p(B, 0)],
          eqLow: [p(0, 1, 'step'), p(half, 0)],
        },
        in: {
          volume: [p(0, 0, 'curve'), p(rise, 1)],
          eqLow: [p(0, 0, 'step'), p(half, 1)],
        },
      }
    }
    case 'cut':
      return { preset, lengthBars, overlapBars: 0, out: {}, in: {} }
    case 'none':
      return { preset, lengthBars: 0, overlapBars: 0, out: {}, in: {} }
  }
}

function p(beat: number, value: number, curve: CurveType = 'linear'): AutomationPoint {
  return { beat, value, curve }
}

/** 点の間の値。t は 0〜1 */
function interp(a: number, b: number, t: number, curve: CurveType): number {
  if (curve === 'step') return a
  if (curve === 'linear') return a + (b - a) * t
  // 曲線：上がるときは sin、下がるときは cos（2曲を足したときの大きさがほぼ一定になる）
  const k = b >= a ? Math.sin((t * Math.PI) / 2) : 1 - Math.cos((t * Math.PI) / 2)
  return a + (b - a) * k
}

function sorted(points: AutomationPoint[]): AutomationPoint[] {
  // 同じ拍の点は並びを保つ（同じ拍に2点で垂直に跳ぶ）
  return points.map((pt, i) => ({ pt, i })).sort((x, y) => x.pt.beat - y.pt.beat || x.i - y.i).map((x) => x.pt)
}

/** 線の、ある拍での値。点が無ければ neutral */
export function laneValueAt(points: AutomationPoint[] | undefined, beat: number, neutral: number): number {
  if (!points || points.length === 0) return neutral
  const pts = sorted(points)
  if (beat < pts[0].beat) return pts[0].value
  for (let i = pts.length - 1; i >= 0; i--) {
    const a = pts[i]
    if (beat >= a.beat) {
      const b = pts[i + 1]
      if (!b) return a.value
      if (b.beat === a.beat) return b.value
      return interp(a.value, b.value, (beat - a.beat) / (b.beat - a.beat), a.curve)
    }
  }
  return pts[pts.length - 1].value
}

export interface LaneSample {
  beat: number
  value: number
  /** この時刻で値が跳ぶ（直前から線でつながない） */
  jump: boolean
}

/**
 * AudioParam に予約するための点列にする。曲線の区間は stepsPerBeat ごとに細かく刻む。
 * 最初の点より前・最後の点より後は、それぞれの値のまま。
 */
export function sampleLane(points: AutomationPoint[], stepsPerBeat = 8): LaneSample[] {
  if (points.length === 0) return []
  const pts = sorted(points)
  const out: LaneSample[] = [{ beat: pts[0].beat, value: pts[0].value, jump: true }]
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]
    const b = pts[i + 1]
    if (b.beat === a.beat) {
      out.push({ beat: b.beat, value: b.value, jump: true })
      continue
    }
    if (a.curve === 'step') {
      out.push({ beat: b.beat, value: b.value, jump: true })
      continue
    }
    if (a.curve === 'curve') {
      const n = Math.max(2, Math.ceil((b.beat - a.beat) * stepsPerBeat))
      for (let k = 1; k < n; k++) {
        const t = k / n
        out.push({ beat: a.beat + (b.beat - a.beat) * t, value: interp(a.value, b.value, t, 'curve'), jump: false })
      }
    }
    out.push({ beat: b.beat, value: b.value, jump: false })
  }
  return out
}

/**
 * 曲が短いときにつなぎを縮める。抜ける曲・入る曲それぞれの半分を超えないよう小節数を半分にしていく。
 * 1小節も入らなければ 'none' にする。
 */
export function fitLengthBars(
  preset: PresetId,
  lengthBars: number,
  secPerBar: number,
  outDurationSec: number,
  inDurationSec: number,
): { preset: PresetId; lengthBars: number } {
  if (preset === 'none') return { preset, lengthBars: 0 }
  let bars = lengthBars
  const fits = (b: number): boolean => b * secPerBar <= outDurationSec * 0.5 && b * secPerBar <= inDurationSec * 0.5
  while (bars > 1 && !fits(bars)) bars = Math.floor(bars / 2)
  if (!fits(bars)) return { preset: 'none', lengthBars: 0 }
  return { preset, lengthBars: bars }
}

/** BPM が分からない曲は、この値で小節の長さを決める（ステップ4で検出値が入る） */
export const FALLBACK_BPM = 120
