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
export type LaneName = 'volume' | 'eqLow' | 'eqMid' | 'eqHigh' | 'filter' | 'echo' | 'reverb'

export const LANES: Record<LaneName, { label: string; min: number; max: number; neutral: number }> = {
  /** 音量 0〜1 */
  volume: { label: 'VOL', min: 0, max: 1, neutral: 1 },
  /** EQ 0〜1（1 で そのまま、0 で ほぼ消す） */
  eqLow: { label: 'LOW', min: 0, max: 1, neutral: 1 },
  eqMid: { label: 'MID', min: 0, max: 1, neutral: 1 },
  eqHigh: { label: 'HIGH', min: 0, max: 1, neutral: 1 },
  /** フィルター -1〜1（0 でかからない、負でローパス、正でハイパス） */
  filter: { label: 'FILTER', min: -1, max: 1, neutral: 0 },
  /** エコー・リバーブ（F-14）の送りの量 0〜1。音量の手前から送るので、音量を下げても響きは残る */
  echo: { label: 'ECHO', min: 0, max: 1, neutral: 0 },
  reverb: { label: 'REVERB', min: 0, max: 1, neutral: 0 },
}

export type Lanes = Partial<Record<LaneName, AutomationPoint[]>>

/** プリセット。MVP はフェード・ベース入れ替え・カット（なし＝曲間を空けずにつなぐ） */
export type PresetId = 'fade' | 'bassSwap' | 'filterRise' | 'echoOut' | 'cut' | 'loopOut' | 'none'

export const PRESETS: { id: PresetId; label: string; note: string }[] = [
  { id: 'fade', label: 'FADE', note: '2曲の音量を入れ替える' },
  { id: 'bassSwap', label: 'BASS SWAP', note: '中間で低音を入れ替える' },
  { id: 'filterRise', label: 'FILTER RISE', note: '抜ける曲の低い方を削りながら上げ、入る曲はこもった音から開く' },
  { id: 'echoOut', label: 'ECHO OUT', note: '最後の小節でエコーをかけて抜ける曲を切り、響きだけ残す' },
  { id: 'cut', label: 'CUT', note: 'つなぎの位置で一瞬で切り替える' },
  { id: 'loopOut', label: 'LOOP OUT', note: '抜ける曲の頭の小節をくり返しながらフェードする' },
  { id: 'none', label: 'NONE', note: '曲の終わりで次の曲を始める（重ねない）' },
]

export const LENGTH_BARS = [4, 8, 16, 32] as const

export function presetLabel(id: PresetId): string {
  return PRESETS.find((p) => p.id === id)?.label ?? id
}

/** 画面に出す種類の名前。線を編集していれば CUSTOM */
export function choiceLabel(c: Pick<TransitionChoice, 'preset' | 'custom'>): string {
  return c.custom ? 'CUSTOM' : presetLabel(c.preset)
}

/** つなぎの開始を既定から何拍ずらすか（小節の分と拍の分の合計） */
export function outShiftBeats(c: Pick<TransitionChoice, 'shiftBars' | 'shiftBeats'>, beatsPerBar: number): number {
  return (c.shiftBars ?? 0) * beatsPerBar + (c.shiftBeats ?? 0)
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
  /** 抜ける曲を、つなぎの開始から何小節ぶんくり返すか（F-14、0 はしない） */
  loopBars: number
}

export const LOOP_BARS = [0, 1, 2, 4] as const

/** transitions.json の1件（曲の組ごとの設定）。保存していない組は既定のつなぎ方を使う */
export interface TransitionChoice {
  preset: PresetId
  lengthBars: number
  /** ビートマッチング（F-12）。省略は ON。テンポ差が上限を超える・拍子が違うときは ON でも自動で OFF */
  beatMatch?: boolean
  /** つなぎの開始位置を、既定（抜ける曲の終わり − 長さ）から何小節ずらすか（負で早める）。オートトランジションが使う */
  shiftBars?: number
  /** さらに何拍ずらすか（端数あり＝拍に吸着しない位置）。編集画面はこちらに書く。合計は outShiftBeats */
  shiftBeats?: number
  /** 入る曲をどこから鳴らすか：最初の1拍目から何拍あと（負で1拍目より前から。端数あり） */
  inOffsetBeats?: number
  /** ループの小節数（省略はプリセットの値） */
  loopBars?: number
  /** 編集した線（F-13）。あればプリセットの線の代わりに使う */
  custom?: { overlapBars: number; out: Lanes; in: Lanes }
}

export interface TransitionRecord extends TransitionChoice {
  fromId: string
  toId: string
  updatedAt: string
}

/** 保存された値を確かめて、使ってよいものだけ残す（壊れた transitions.json や画面からの値に備える） */
export function sanitizeChoice(c: unknown): TransitionChoice | null {
  if (!c || typeof c !== 'object') return null
  const o = c as Record<string, unknown>
  const preset = PRESETS.find((p) => p.id === o.preset)?.id
  if (!preset) return null
  const out: TransitionChoice = { preset, lengthBars: Math.max(0, Math.min(64, Math.round(Number(o.lengthBars) || 0))) }
  if (typeof o.beatMatch === 'boolean') out.beatMatch = o.beatMatch
  if (typeof o.loopBars === 'number' && (LOOP_BARS as readonly number[]).includes(o.loopBars)) out.loopBars = o.loopBars
  if (typeof o.shiftBars === 'number' && Number.isFinite(o.shiftBars)) out.shiftBars = Math.max(-64, Math.min(64, Math.round(o.shiftBars)))
  const beats = (v: unknown, lo: number, hi: number): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) && v !== 0 ? Math.max(lo, Math.min(hi, Math.round(v * 1000) / 1000)) : undefined
  const sb = beats(o.shiftBeats, -256, 256)
  if (sb !== undefined) out.shiftBeats = sb
  const ib = beats(o.inOffsetBeats, -64, 2048)
  if (ib !== undefined) out.inOffsetBeats = ib
  const cu = o.custom as Record<string, unknown> | undefined
  if (cu && typeof cu === 'object' && typeof cu.overlapBars === 'number') {
    const lanes = (v: unknown): Lanes => {
      const r: Lanes = {}
      if (!v || typeof v !== 'object') return r
      for (const name of Object.keys(LANES) as LaneName[]) {
        const pts = (v as Record<string, unknown>)[name]
        if (!Array.isArray(pts)) continue
        const lane = LANES[name]
        const clean = pts
          .slice(0, 1024)
          .filter((p) => p && Number.isFinite(p.beat) && Number.isFinite(p.value))
          .map((p) => ({
            beat: Math.max(0, Math.min(4096, Number(p.beat))),
            value: Math.max(lane.min, Math.min(lane.max, Number(p.value))),
            curve: (['linear', 'curve', 'step'] as const).includes(p.curve) ? (p.curve as CurveType) : 'linear',
          }))
          .sort((a, b) => a.beat - b.beat)
        if (clean.length) r[name] = clean
      }
      return r
    }
    out.custom = { overlapBars: Math.max(0, Math.min(64, cu.overlapBars)), out: lanes(cu.out), in: lanes(cu.in) }
  }
  return out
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
        loopBars: 0,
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
        loopBars: 0,
      }
    }
    case 'filterRise': {
      // 抜ける曲はハイパスを上げて軽くしていき、最後の 1/4 で消える。入る曲はローパスで籠った音から半分までに開く
      const half = Math.max(beatsPerBar, bar(B / 2))
      const fall = Math.min(B, Math.max(half, bar((B * 3) / 4)))
      return {
        preset,
        lengthBars,
        overlapBars: lengthBars,
        out: {
          volume: [p(0, 1, 'linear'), p(fall, 1, 'curve'), p(B, 0)],
          filter: [p(0, 0, 'curve'), p(B, 0.85)],
        },
        in: {
          volume: [p(0, 0, 'curve'), p(half, 1)],
          filter: [p(0, -0.75, 'curve'), p(fall, 0)],
        },
        loopBars: 0,
      }
    }
    case 'echoOut': {
      // 最後の 1 小節でエコーを送り始め、抜ける曲の音量を落とす（響きだけ残る）。入る曲は最後の小節までに上がる
      const last = Math.max(0, B - beatsPerBar)
      return {
        preset,
        lengthBars,
        overlapBars: lengthBars,
        out: {
          volume: [p(0, 1, 'linear'), p(last, 1, 'linear'), p(B, 0)],
          echo: [p(0, 0, 'step'), p(last, 0.9)],
        },
        in: { volume: [p(0, 0, 'curve'), p(last || B, 1)] },
        loopBars: 0,
      }
    }
    case 'loopOut':
      // 抜ける曲はつなぎの頭の 1 小節をくり返しながらフェードする（曲の終わりに入っていかない）
      return {
        preset,
        lengthBars,
        overlapBars: lengthBars,
        out: { volume: [p(0, 1, 'curve'), p(B, 0)] },
        in: { volume: [p(0, 0, 'curve'), p(B, 1)] },
        loopBars: 1,
      }
    case 'cut':
      return { preset, lengthBars, overlapBars: 0, out: {}, in: {}, loopBars: 0 }
    case 'none':
      return { preset, lengthBars: 0, overlapBars: 0, out: {}, in: {}, loopBars: 0 }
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
