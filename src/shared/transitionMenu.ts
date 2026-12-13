// TRANSITION のカスタマイズメニュー（VOLUME・EQ・FILTER・EFFECT）。
// 欄ごとに受け持つ線があり、選んだ種類で A・B 両方のその線を作り直す。線を手で動かした後は CUSTOM と表示する。
// 画面から切り離した純粋な計算なので単体テストする
import { buildPreset, type AutomationPoint, type CurveType, type LaneName, type Lanes } from './transition'
import type { EditDraft } from './transitionEdit'

export type MenuGroup = 'volume' | 'eq' | 'filter' | 'effect'

/** 欄が受け持つ線 */
export const GROUP_LANES: Record<MenuGroup, LaneName[]> = {
  volume: ['volume'],
  eq: ['eqLow', 'eqMid', 'eqHigh'],
  filter: ['filter'],
  effect: ['echo', 'reverb'],
}

export function groupOf(lane: LaneName): MenuGroup {
  return (Object.keys(GROUP_LANES) as MenuGroup[]).find((g) => GROUP_LANES[g].includes(lane)) ?? 'volume'
}

interface Ctx {
  /** つなぎの長さ（拍） */
  B: number
  bpb: number
}
type Build = (c: Ctx) => { out: Lanes; in: Lanes }

export interface MenuOption {
  id: string
  label: string
  note: string
  build: Build
}

const p = (beat: number, value: number, curve: CurveType = 'linear'): AutomationPoint => ({ beat, value, curve })
/** 拍を小節の頭にそろえる */
const bar = (c: Ctx, b: number): number => Math.round(b / c.bpb) * c.bpb
const half = (c: Ctx): number => Math.max(c.bpb, bar(c, c.B / 2))
const quarter = (c: Ctx): number => Math.max(c.bpb, bar(c, c.B / 4))
const threeQ = (c: Ctx): number => Math.min(c.B, Math.max(half(c), bar(c, (c.B * 3) / 4)))

export const MENU: Record<MenuGroup, MenuOption[]> = {
  volume: [
    {
      id: 'equal',
      label: 'EQUAL POWER',
      note: '2曲を足した大きさがほぼ一定のまま入れ替える',
      build: (c) => ({ out: { volume: [p(0, 1, 'curve'), p(c.B, 0)] }, in: { volume: [p(0, 0, 'curve'), p(c.B, 1)] } }),
    },
    {
      id: 'linear',
      label: 'LINEAR',
      note: 'まっすぐ入れ替える',
      build: (c) => ({ out: { volume: [p(0, 1), p(c.B, 0)] }, in: { volume: [p(0, 0), p(c.B, 1)] } }),
    },
    {
      id: 'early',
      label: 'EARLY IN',
      note: 'B は最初の 1/4 で上げきり、A は最後の 1/4 で下げる（2曲が長く重なる）',
      build: (c) => ({
        out: { volume: [p(0, 1), p(threeQ(c), 1, 'curve'), p(c.B, 0)] },
        in: { volume: [p(0, 0, 'curve'), p(quarter(c), 1)] },
      }),
    },
  ],
  eq: [
    { id: 'none', label: 'NONE', note: 'EQ を動かさない', build: () => ({ out: {}, in: {} }) },
    {
      id: 'lowSwap',
      label: 'LOW SWAP',
      note: 'B は低音を消して入り、真ん中の小節頭で低音だけ入れ替える',
      build: (c) => ({
        out: { eqLow: [p(0, 1, 'step'), p(half(c), 0)] },
        in: { eqLow: [p(0, 0, 'step'), p(half(c), 1)] },
      }),
    },
    {
      id: 'lowMidSwap',
      label: 'LOW+MID SWAP',
      note: '低音と中音を、真ん中の小節頭で入れ替える',
      build: (c) => ({
        out: { eqLow: [p(0, 1, 'step'), p(half(c), 0)], eqMid: [p(0, 1, 'step'), p(half(c), 0)] },
        in: { eqLow: [p(0, 0, 'step'), p(half(c), 1)], eqMid: [p(0, 0, 'step'), p(half(c), 1)] },
      }),
    },
  ],
  filter: [
    { id: 'none', label: 'NONE', note: 'フィルターをかけない', build: () => ({ out: {}, in: {} }) },
    {
      id: 'hpf',
      label: 'HPF',
      note: 'A の低い方を削りながら軽くしていく',
      build: (c) => ({ out: { filter: [p(0, 0, 'curve'), p(c.B, 0.85)] }, in: {} }),
    },
    {
      id: 'lpf',
      label: 'LPF',
      note: 'B をこもった音から開いていく',
      build: (c) => ({ out: {}, in: { filter: [p(0, -0.75, 'curve'), p(threeQ(c), 0)] } }),
    },
    {
      id: 'both',
      label: 'HPF + LPF',
      note: 'A は軽く、B はこもった音から開く（フィルターライズと同じ）',
      build: (c) => ({
        out: { filter: [p(0, 0, 'curve'), p(c.B, 0.85)] },
        in: { filter: [p(0, -0.75, 'curve'), p(threeQ(c), 0)] },
      }),
    },
  ],
  effect: [
    { id: 'none', label: 'NONE', note: 'エフェクトをかけない', build: () => ({ out: {}, in: {} }) },
    {
      id: 'echo',
      label: 'ECHO OUT',
      note: 'A の最後の小節でエコーを送り、響きだけ残す',
      build: (c) => ({ out: { echo: [p(0, 0, 'step'), p(Math.max(0, c.B - c.bpb), 0.9)] }, in: {} }),
    },
    {
      id: 'reverb',
      label: 'REVERB OUT',
      note: 'A の後半でリバーブを上げていく',
      build: (c) => ({ out: { reverb: [p(0, 0), p(half(c), 0), p(c.B, 0.8)] }, in: {} }),
    },
  ],
}

/** 線の組を比べる（点の数・拍・値・つなぎ方） */
function sameLanes(a: Lanes, b: Lanes, lanes: LaneName[]): boolean {
  for (const name of lanes) {
    const x = a[name] ?? []
    const y = b[name] ?? []
    if (x.length !== y.length) return false
    for (let i = 0; i < x.length; i++) {
      if (Math.abs(x[i].beat - y[i].beat) > 1e-6 || Math.abs(x[i].value - y[i].value) > 1e-6 || x[i].curve !== y[i].curve) return false
    }
  }
  return true
}

/** 'preset'：もとにしたプリセットの線のまま（どの欄でも選べる） */
export const PRESET_OPTION = 'preset'

/** その欄の、もとにしたプリセットの線 */
function presetLanes(d: EditDraft, group: MenuGroup, bpb: number): { out: Lanes; in: Lanes } {
  const base = buildPreset(d.choice.preset, d.choice.lengthBars, bpb)
  const pick = (l: Lanes): Lanes => Object.fromEntries(GROUP_LANES[group].filter((n) => l[n]?.length).map((n) => [n, l[n]]))
  // 長さを変えて線を伸び縮みさせた後でも比べられるよう、今の重なりの長さで作り直す
  if (base.overlapBars !== d.spec.overlapBars) return { out: {}, in: {} }
  return { out: pick(base.out), in: pick(base.in) }
}

/**
 * 今の線がどの種類にあたるか。プリセットのままなら 'preset'、どれにも合わなければ 'custom'。
 * 重ねないつなぎでは null
 */
export function detectOption(d: EditDraft, group: MenuGroup, bpb: number): string | null {
  if (d.spec.overlapBars <= 0) return null
  const c: Ctx = { B: d.spec.overlapBars * bpb, bpb }
  const lanes = GROUP_LANES[group]
  const pr = presetLanes(d, group, bpb)
  if (d.choice.custom === undefined || (sameLanes(d.spec.out, pr.out, lanes) && sameLanes(d.spec.in, pr.in, lanes))) return PRESET_OPTION
  for (const o of MENU[group]) {
    const r = o.build(c)
    if (sameLanes(d.spec.out, r.out, lanes) && sameLanes(d.spec.in, r.in, lanes)) return o.id
  }
  return 'custom'
}

/**
 * 欄の種類を選ぶ：その欄の線を A・B とも作り直す。
 * 結果がもとのプリセットの線とまったく同じなら、CUSTOM をやめてプリセットに戻す
 */
export function applyOption(d: EditDraft, group: MenuGroup, id: string, bpb: number): EditDraft {
  if (d.spec.overlapBars <= 0) return d
  const o = MENU[group].find((x) => x.id === id)
  if (!o && id !== PRESET_OPTION) return d
  const r = o ? o.build({ B: d.spec.overlapBars * bpb, bpb }) : presetLanes(d, group, bpb)
  const put = (cur: Lanes, add: Lanes): Lanes => {
    const next: Lanes = { ...cur }
    for (const name of GROUP_LANES[group]) {
      if (add[name]?.length) next[name] = add[name]
      else delete next[name]
    }
    return next
  }
  const spec = { ...d.spec, out: put(d.spec.out, r.out), in: put(d.spec.in, r.in) }
  const base = buildPreset(d.choice.preset, d.choice.lengthBars, bpb)
  const all = Object.values(GROUP_LANES).flat()
  const { custom: _c, ...rest } = d.choice
  if (base.overlapBars === spec.overlapBars && sameLanes(spec.out, base.out, all) && sameLanes(spec.in, base.in, all)) {
    return { spec: base, choice: rest }
  }
  return { spec, choice: { ...rest, custom: { overlapBars: spec.overlapBars, out: spec.out, in: spec.in } } }
}
