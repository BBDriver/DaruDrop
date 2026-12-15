// パラメータを拍で動かす（G-6）。コードを書かずに、値を「段」で進めたり「波」で揺らしたりする。
// 位置はすべて拍で数えるので、BPM が変わっても拍に合ったまま動く。

/** 段：values を every 拍ごとに順に進める。smooth なら、次の段へ最後の 1/4 で滑らかに移る */
export interface StepMod {
  kind: 'step'
  values: number[]
  every: number
  smooth: boolean
}

/** 波：period 拍で一周する波で、パラメータの範囲（min〜max）を行き来する */
export interface WaveMod {
  kind: 'wave'
  wave: 'sin' | 'saw' | 'square'
  period: number
}

/** 音（V-4）：低音・中音・高音・音量・盛り上がり・拍で、初期値から上へ範囲の amount 分まで動かす。smooth は秒（なめらかさ） */
export interface AudioMod {
  kind: 'audio'
  source: AudioSource
  amount: number
  smooth: number
}
export type AudioSource = 'bass' | 'mid' | 'high' | 'level' | 'energy' | 'beat'
export const AUDIO_SOURCES: AudioSource[] = ['bass', 'mid', 'high', 'level', 'energy', 'beat']

export type ParamMod = StepMod | WaveMod | AudioMod

/** 音で動かすときの、今の音の値（どれも 0〜1） */
export type AudioValues = Record<AudioSource, number>

export const MOD_EVERY = [0.5, 1, 2, 4, 8, 16] as const
export const MOD_PERIOD = [1, 2, 4, 8, 16, 32] as const
export const MAX_STEPS = 16

/** 拍の位置 beatTime での値。動かさないなら base のまま */
export function modValue(mod: ParamMod | undefined, base: number, beatTime: number, min = 0, max = 1, audio?: AudioValues): number {
  if (!mod) return base
  if (mod.kind === 'audio') {
    const src = Math.min(1, Math.max(0, audio?.[mod.source] ?? 0))
    const v = base + (max - min) * mod.amount * src
    return Math.min(Math.max(v, Math.min(min, base)), Math.max(max, base))
  }
  if (mod.kind === 'step') {
    const n = mod.values.length
    if (n === 0 || !(mod.every > 0)) return base
    const pos = beatTime / mod.every
    const whole = Math.floor(pos)
    const i = ((whole % n) + n) % n
    const cur = mod.values[i]
    if (!mod.smooth) return cur
    const fr = pos - whole
    if (fr < 0.75) return cur
    const e = (fr - 0.75) / 0.25
    const next = mod.values[(i + 1) % n]
    return cur + (next - cur) * e * e * (3 - 2 * e)
  }
  if (!(mod.period > 0)) return base
  const ph = beatTime / mod.period
  const fr = ph - Math.floor(ph)
  const t = mod.wave === 'sin' ? 0.5 - 0.5 * Math.cos(fr * Math.PI * 2) : mod.wave === 'saw' ? fr : fr < 0.5 ? 1 : 0
  return min + (max - min) * t
}

/** JSON から読む（おかしなものは捨てる） */
export function sanitizeMod(v: unknown): ParamMod | undefined {
  if (!v || typeof v !== 'object') return undefined
  const m = v as Record<string, unknown>
  if (m.kind === 'step') {
    const values = Array.isArray(m.values) ? m.values.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)).slice(0, MAX_STEPS) : []
    if (values.length === 0) return undefined
    const every = typeof m.every === 'number' && m.every > 0 && m.every <= 64 ? m.every : 1
    return { kind: 'step', values, every, smooth: m.smooth === true }
  }
  if (m.kind === 'audio') {
    const source = AUDIO_SOURCES.includes(m.source as AudioSource) ? (m.source as AudioSource) : 'bass'
    const amount = typeof m.amount === 'number' && Number.isFinite(m.amount) ? Math.min(1, Math.max(-1, m.amount)) : 0.5
    const smooth = typeof m.smooth === 'number' && Number.isFinite(m.smooth) ? Math.min(2, Math.max(0, m.smooth)) : 0.1
    return { kind: 'audio', source, amount, smooth }
  }
  if (m.kind === 'wave') {
    const wave = m.wave === 'saw' || m.wave === 'square' ? m.wave : 'sin'
    const period = typeof m.period === 'number' && m.period > 0 && m.period <= 256 ? m.period : 4
    return { kind: 'wave', wave, period }
  }
  return undefined
}
