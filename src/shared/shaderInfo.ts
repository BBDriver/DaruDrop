// SHADERS 画面の小物（S-5・S-6・S-7・S-9）の純粋な計算

/** 音・拍に反応する入力（S-5）。iChannel0 は 1 パスでは音（スペクトラム） */
import { isfAudioNames } from './isf'

export const AUDIO_INPUTS = ['u_bass', 'u_mid', 'u_high', 'u_level', 'u_beat', 'u_beatPhase', 'u_energy', 'u_spectrum', 'u_beatTime', 'u_barTime', 'u_keyColor', 'iChannel0'] as const

/** コードが使っている、音・拍の入力（コメントの中は数えない） */
export function usedInputs(code: string): string[] {
  const body = code.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, ' ')
  const used: string[] = AUDIO_INPUTS.filter((n) => new RegExp(`\\b${n}\\b`).test(body))
  // ISF（V-8）の audio・audioFFT の入力は名前が自由。使っていればスペクトラムを使っているのと同じ
  if (!used.includes('u_spectrum') && isfAudioNames(code).some((n) => new RegExp(`\\b${n}\\b`).test(body))) used.push('u_spectrum')
  return used
}

/** エラーの文（"L12: ..." の行）から、行番号と中身を取り出す（S-6）。Common の行は飛べないので null */
export function errorLines(text: string | undefined): { line: number | null; message: string }[] {
  if (!text) return []
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => {
      const m = /^L(\d+):\s*(.*)$/.exec(l)
      return m ? { line: Number(m[1]), message: m[2] } : { line: null, message: l }
    })
}

/** 1080p・60fps で重いとみなす 1 フレームの時間（ms、S-7） */
export const HEAVY_MS = 12

/** 小さく描いて測った時間を、1080p で描いたときの見込みにする（描く画素の数に比例するとみなす） */
export function costAt1080(measuredMs: number, w: number, h: number): number {
  return (measuredMs * (1920 * 1080)) / Math.max(1, w * h)
}

/** よく使った・最近使った（S-9）。シェーダーID → 最後に出した時刻（ms）と回数 */
export type ShaderUsage = Record<string, { last: number; count: number }>

export type ShaderSort = 'name' | 'energy' | 'recent' | 'count'

export function sortShaders<T extends { id: string; name: string; energyRange: [number, number] }>(list: T[], by: ShaderSort, usage: ShaderUsage): T[] {
  const byName = (a: T, b: T): number => a.name.localeCompare(b.name, 'ja')
  const out = [...list]
  if (by === 'name') return out.sort(byName)
  if (by === 'energy') return out.sort((a, b) => a.energyRange[0] - b.energyRange[0] || a.energyRange[1] - b.energyRange[1] || byName(a, b))
  if (by === 'recent') return out.sort((a, b) => (usage[b.id]?.last ?? 0) - (usage[a.id]?.last ?? 0) || byName(a, b))
  return out.sort((a, b) => (usage[b.id]?.count ?? 0) - (usage[a.id]?.count ?? 0) || byName(a, b))
}

/** 出したことを数える（消えたシェーダーの分は、数が多くなりすぎたら古いものから捨てる） */
export function countUse(usage: ShaderUsage, id: string, now: number, max = 300): ShaderUsage {
  const next = { ...usage, [id]: { last: now, count: (usage[id]?.count ?? 0) + 1 } }
  const keys = Object.keys(next)
  if (keys.length <= max) return next
  keys.sort((a, b) => next[a].last - next[b].last)
  for (const k of keys.slice(0, keys.length - max)) delete next[k]
  return next
}

export function sanitizeUsage(v: unknown): ShaderUsage {
  if (!v || typeof v !== 'object') return {}
  const out: ShaderUsage = {}
  for (const [k, r] of Object.entries(v as Record<string, unknown>)) {
    const o = r as { last?: unknown; count?: unknown } | null
    if (!o || typeof o.last !== 'number' || typeof o.count !== 'number') continue
    out[k] = { last: o.last, count: Math.max(0, Math.round(o.count)) }
  }
  return out
}

/** タグを整える（S-4）：前後の空白を取り、空・重なりを捨てる。16 個・24 文字まで */
export function cleanTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return []
  const out: string[] = []
  for (const t of tags) {
    if (typeof t !== 'string') continue
    const s = t.trim().slice(0, 24)
    if (s && !out.includes(s)) out.push(s)
    if (out.length >= 16) break
  }
  return out
}

/** そのパラメータを時間に掛けているか（例：t * u_speed）。音で動かすと映像が飛ぶので注意を出す */
export function multipliesTime(code: string, name: string): boolean {
  const body = code.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, ' ')
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const time = '(?:u_time|iTime|time|t)'
  return new RegExp(`\\b${time}\\s*\\*[^;\\n]*\\b${n}\\b|\\b${n}\\b\\s*\\*[^;\\n]*\\b${time}\\b`).test(body)
}
