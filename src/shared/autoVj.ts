// オートVJ（F-19）の判定。小節の頭ごとに「切り替えるか・何を選ぶか・パラメータだけ変えるか」を決める。
// 要件定義「オートVJの切り替えルール」の表どおり。純粋な計算なので単体テストする
import type { ShaderInfo } from './shader'

export interface AutoVjSettings {
  /** 安定しているときの切り替え間隔（小節） */
  intervalBars: number
  /** 盛り上がりの変化とみなす割合（0.3 = 30%） */
  changeRatio: number
  /** 静かな区間とみなす energy */
  quietEnergy: number
  /** 静かな区間で切り替えを延ばす上限（小節） */
  quietMaxBars: number
  /** 同じシェーダーを避ける回数（直近 n 回） */
  avoidRecent: number
}

export const DEFAULT_AUTO_VJ: AutoVjSettings = {
  intervalBars: 16,
  changeRatio: 0.3,
  quietEnergy: 0.3,
  quietMaxBars: 32,
  avoidRecent: 3,
}

/** 静かな区間でパラメータだけ変える間隔（小節） */
export const QUIET_PARAM_BARS = 8

/** rule は、曲の指定（A-5）に合わないシェーダーが出ていたので切り替えた */
export type SwitchReason = 'mix' | 'rise' | 'fall' | 'interval' | 'quiet' | 'rule' | 'timeline'

export interface VjState {
  /** 前に切り替えてからの小節数 */
  barsSince: number
  /** 前にパラメータだけ変えてからの小節数 */
  barsSinceParam: number
  /** 直近の小節ごとの energy（古い順、最大 8） */
  barEnergies: number[]
  /** 使ったシェーダー（新しい順） */
  recent: string[]
}

export const initialVjState = (currentId: string | null): VjState => ({
  barsSince: 0,
  barsSinceParam: 0,
  barEnergies: [],
  recent: currentId ? [currentId] : [],
})

export interface BarInput {
  /** 終わった小節の energy（その小節の平均） */
  barEnergy: number
  /** 今の energy（数十秒単位の盛り上がり、u_energy と同じ） */
  energy: number
  /** この小節の間に次の曲へのつなぎが始まった */
  mixStarted: boolean
  /**
   * 次の小節（切り替えるならその頭）の、曲の中での小節番号（最初の1拍目が 0）。
   * 渡すと、間隔・静かな区間での切り替えをフレーズの頭（PHRASE_BARS の倍数）にそろえる
   */
  nextBar?: number
}

/** 間隔・静かな区間での切り替えをそろえる区切り（小節）。曲の1拍目から数える */
export const PHRASE_BARS = 8

/**
 * 間隔での切り替えまで、あと何回の小節の判定か（表示用）。
 * barsSince は今の判定のあとの値、nextBar は今の判定で見た次の小節の番号
 */
export function barsUntilInterval(barsSince: number, intervalBars: number, nextBar: number | undefined): number {
  let j = Math.max(0, intervalBars - barsSince)
  if (nextBar === undefined) return j
  if (j === 0) j = 1
  while (!isPhraseHead(nextBar + j) && j < intervalBars + PHRASE_BARS) j++
  return j
}

/** n 小節目がフレーズの頭か（nextBar が無ければいつも true） */
export function isPhraseHead(nextBar: number | undefined, unit = PHRASE_BARS): boolean {
  if (nextBar === undefined) return true
  return ((Math.round(nextBar) % unit) + unit) % unit === 0
}

export interface BarDecision {
  state: VjState
  /** 切り替える（理由）。null は切り替えない */
  switchReason: SwitchReason | null
  /** 落ち着いたシェーダー（calm タグ）を選ぶ */
  preferCalm: boolean
  /** パラメータだけ変える */
  paramShift: boolean
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0)

/** 小節の頭で呼ぶ。終わった小節の energy を足し、切り替えるかを決める */
export function onBar(prev: VjState, x: BarInput, s: AutoVjSettings): BarDecision {
  const history = prev.barEnergies
  const avg8 = mean(history)
  const state: VjState = {
    ...prev,
    barsSince: prev.barsSince + 1,
    barsSinceParam: prev.barsSinceParam + 1,
    barEnergies: [...history, x.barEnergy].slice(-8),
  }
  const done = (switchReason: SwitchReason | null, preferCalm = false, paramShift = false): BarDecision => {
    if (switchReason) {
      state.barsSince = 0
      state.barsSinceParam = 0
    } else if (paramShift) state.barsSinceParam = 0
    return { state, switchReason, preferCalm, paramShift }
  }
  // 曲が変わった：すぐ切り替える
  if (x.mixStarted) return done('mix')
  // 直近8小節がたまってから、盛り上がりの急な変化を見る
  if (history.length >= 4 && avg8 > 0.02) {
    if (x.barEnergy >= avg8 * (1 + s.changeRatio) && state.barsSince >= 4) return done('rise')
    if (x.barEnergy <= avg8 * (1 - s.changeRatio) && state.barsSince >= 8) return done('fall', true)
  }
  // 間隔・静かな区間での切り替えは、フレーズの頭まで待つ（盛り上がり・落ち込みとつなぎはすぐ）
  const head = isPhraseHead(x.nextBar)
  // 静かな区間：切り替えを延ばし、パラメータだけ変える
  if (x.energy < s.quietEnergy) {
    if (state.barsSince >= s.quietMaxBars && head) return done('quiet', true)
    if (state.barsSinceParam >= QUIET_PARAM_BARS) return done(null, false, true)
    return done(null)
  }
  if (state.barsSince >= s.intervalBars && head) return done('interval')
  return done(null)
}

/**
 * 次のシェーダーを選ぶ。energy が energyRange に入るもの、直近 avoidRecent 回に使っていないもの、
 * preferCalm なら calm タグのものを優先する。合うものが無ければ条件をゆるめる。お気に入りは2倍選ばれやすい
 */
export function pickShader(
  list: Pick<ShaderInfo, 'id' | 'tags' | 'energyRange' | 'favorite' | 'excluded'>[],
  opts: CandidateOptions & { rnd: () => number },
): string | null {
  const c = shaderCandidates(list, opts)
  if (c.length === 0) return null
  const weights = c.map((s) => (s.favorite ? 2 : 1))
  let r = opts.rnd() * weights.reduce((a, b) => a + b, 0)
  for (let i = 0; i < c.length; i++) {
    r -= weights[i]
    if (r < 0) return c[i].id
  }
  return c[c.length - 1].id
}

export interface CandidateOptions {
  energy: number
  recent: string[]
  avoidRecent: number
  preferCalm: boolean
  broken: Set<string>
}

/**
 * 今オートVJが選ぶ候補（pickShader はこの中から選ぶ）。条件を強い順に試し、最初に1本以上残った段の全部を返す。
 * SHADERS の「候補」の印と LIVE の候補の数もこれで出す（表示と実際の選び方をそろえる）
 */
export function shaderCandidates<T extends Pick<ShaderInfo, 'id' | 'tags' | 'energyRange' | 'excluded'>>(list: T[], opts: CandidateOptions): T[] {
  const usable = list.filter((s) => !s.excluded && !opts.broken.has(s.id))
  if (usable.length === 0) return []
  const recent = new Set(opts.recent.slice(0, Math.max(0, opts.avoidRecent)))
  const inRange = (s: (typeof usable)[number]): boolean => opts.energy >= s.energyRange[0] - 1e-9 && opts.energy <= s.energyRange[1] + 1e-9
  const isCalm = (s: (typeof usable)[number]): boolean => s.tags.includes('calm')
  const notRecent = (s: (typeof usable)[number]): boolean => !recent.has(s.id)
  const notLast = (s: (typeof usable)[number]): boolean => s.id !== opts.recent[0]
  // 条件を強い順に試す
  // ブレイク（preferCalm）では、盛り上がりの範囲より calm タグを優先する（盛り上がりは数十秒でならした値なので、ブレイクの直後はまだ高い）
  const tiers = [
    (s: (typeof usable)[number]) => inRange(s) && notRecent(s) && (!opts.preferCalm || isCalm(s)),
    (s: (typeof usable)[number]) => opts.preferCalm && isCalm(s) && notRecent(s),
    (s: (typeof usable)[number]) => inRange(s) && notRecent(s),
    (s: (typeof usable)[number]) => notRecent(s),
    (s: (typeof usable)[number]) => notLast(s),
    () => true,
  ]
  for (const ok of tiers) {
    const c = usable.filter(ok)
    if (c.length > 0) return c
  }
  return []
}

/** つなぎの種類に合わせた映像の切り替えの長さ（小節）。カットは一瞬、フェードはゆっくり */
export function fadeBarsFor(reason: SwitchReason, mixPreset: string | null): number {
  if (reason !== 'mix') return 1
  switch (mixPreset) {
    case 'cut':
    case 'none':
      return 0
    case 'fade':
    case 'loopOut':
      return 2
    default:
      return 1
  }
}

/** 静かな区間などで、パラメータを少し動かした値を作る（float は範囲の中で、色は色相を回す） */
export function shiftParams(
  params: { name: string; type: 'float' | 'color' | 'bool'; min?: number; max?: number; default: number | number[] | boolean }[],
  current: Record<string, number | number[] | boolean>,
  rnd: () => number,
): Record<string, number | number[] | boolean> {
  const out: Record<string, number | number[] | boolean> = { ...current }
  for (const p of params) {
    const v = current[p.name] ?? p.default
    if (p.type === 'float' && typeof v === 'number') {
      const lo = p.min ?? 0
      const hi = p.max ?? 1
      const span = hi - lo
      out[p.name] = Math.min(hi, Math.max(lo, v + (rnd() * 2 - 1) * span * 0.35))
    } else if (p.type === 'color' && Array.isArray(v)) {
      out[p.name] = rotateHue(v, 0.15 + rnd() * 0.3)
    }
  }
  return out
}

/** RGB（0〜1）の色相を turn（0〜1 周）だけ回す */
export function rotateHue(rgb: number[], turn: number): number[] {
  const [r, g, b] = rgb
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const d = max - min
  if (d < 1e-6) return [r, g, b]
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  h = (h / 6 + turn) % 1
  const hue2rgb = (p: number, q: number, t: number): number => {
    if (t < 0) t += 1
    if (t > 1) t -= 1
    if (t < 1 / 6) return p + (q - p) * 6 * t
    if (t < 1 / 2) return q
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
    return p
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return [hue2rgb(p, q, h + 1 / 3), hue2rgb(p, q, h), hue2rgb(p, q, h - 1 / 3)]
}

/** 映像の切り替え方（V-7）。SETTINGS の vjTransition：auto は理由に合わせて選ぶ */
export type VjTransitionStyle = 'fade' | 'zoom' | 'glitch' | 'flash'
export type VjTransitionSetting = 'auto' | VjTransitionStyle

/**
 * 切り替え方と秒数。auto のとき：ドロップ（盛り上がりで energy が高い）は白飛び 1 拍、
 * それ以外の盛り上がりはズーム 1 拍、つなぎのカット・エコーはグリッチ半拍、ほかはクロスフェード（今までの長さ）
 */
export function transitionFor(
  reason: SwitchReason,
  mixPreset: string | null,
  setting: VjTransitionSetting,
  energy: number,
  secPerBeat: number,
  beatsPerBar: number,
): { style: VjTransitionStyle; sec: number } {
  const fadeSec = fadeBarsFor(reason, mixPreset) * secPerBeat * Math.max(1, beatsPerBar)
  if (setting === 'fade') return { style: 'fade', sec: fadeSec }
  if (setting !== 'auto') return { style: setting, sec: setting === 'glitch' ? secPerBeat / 2 : secPerBeat }
  if (reason === 'rise') return energy >= 0.7 ? { style: 'flash', sec: secPerBeat } : { style: 'zoom', sec: secPerBeat }
  if (reason === 'mix' && (mixPreset === 'cut' || mixPreset === 'none' || mixPreset === 'echoOut')) return { style: 'glitch', sec: secPerBeat / 2 }
  return { style: 'fade', sec: fadeSec }
}
