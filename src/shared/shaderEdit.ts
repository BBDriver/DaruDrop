// GLSL エディタ（E-1〜E-5）の、メインと画面で共有する決まりごと。純粋な関数は単体テストする
import type { ShaderParam } from './shader'
import { sanitizeMod } from './paramMod'
import type { PassFile } from './passes'

/** 前の版の1件 */
export interface ShaderVersion {
  /** 残した時刻（ファイル名にも使う。例 20261214-153012-123） */
  stamp: string
  /** 残した時刻（ISO） */
  savedAt: string
  bytes: number
}

/** 1つのシェーダーにつき残す前の版の数（古いものから消す） */
export const MAX_SHADER_VERSIONS = 50

/** 版のファイル名に使う時刻 */
export function versionStamp(d: Date): string {
  const p = (n: number, w = 2): string => String(n).padStart(w, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`
}

export function parseStamp(stamp: string): Date | null {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d{3})$/.exec(stamp)
  if (!m) return null
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7])
}

/** 新しいシェーダーのファイル名（拡張子なし）にしてよい形か。英小文字・数字・- _ だけ、64 文字まで */
export function isValidShaderName(name: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(name)
}

/** 入力された名前を、ファイル名にしてよい形に寄せる（空になったら null） */
export function toShaderName(input: string): string | null {
  const s = input
    .trim()
    .toLowerCase()
    .replace(/[\s.]+/g, '-')
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/^[-_]+/, '')
    .slice(0, 64)
  return isValidShaderName(s) ? s : null
}

/** uniform の名前にしてよい形か（GLSL の識別子。gl_ で始まるものは使えない） */
export function isValidUniformName(name: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) && !/^gl_/.test(name)
}

/**
 * パラメータを足すときに、コードへ uniform の宣言を書き足す（E-3）。
 * もう宣言があれば何もしない。void main / void mainImage の前に入れる（無ければ先頭）
 */
export function addUniformDecl(source: string, p: Pick<ShaderParam, 'name' | 'type'>): string {
  const glslType = p.type === 'color' ? 'vec3' : 'float'
  if (new RegExp(`\\buniform\\s+\\w+\\s+${p.name}\\b`).test(source)) return source
  const line = `uniform ${glslType} ${p.name};\n`
  const m = /^[ \t]*void\s+main(Image)?\s*\(/m.exec(source)
  if (!m) return line + source
  return source.slice(0, m.index) + line + (m.index > 0 && source[m.index - 1] !== '\n' ? '\n' : '') + source.slice(m.index)
}

/** パラメータの値を確かめて、JSON に書ける形にする（おかしなものは捨てる） */
export function sanitizeParams(v: unknown): ShaderParam[] | null {
  if (!Array.isArray(v)) return null
  const out: ShaderParam[] = []
  const seen = new Set<string>()
  for (const raw of v) {
    if (!raw || typeof raw !== 'object') continue
    const p = raw as Record<string, unknown>
    const name = typeof p.name === 'string' ? p.name : ''
    if (!isValidUniformName(name) || seen.has(name)) continue
    seen.add(name)
    if (p.type === 'float') {
      const min = typeof p.min === 'number' && Number.isFinite(p.min) ? p.min : 0
      const max = typeof p.max === 'number' && Number.isFinite(p.max) && p.max > min ? p.max : min + 1
      const d = typeof p.default === 'number' && Number.isFinite(p.default) ? Math.min(max, Math.max(min, p.default)) : min
      const mod = sanitizeMod(p.mod)
      out.push(mod ? { name, type: 'float', min, max, default: d, mod } : { name, type: 'float', min, max, default: d })
    } else if (p.type === 'color') {
      const d = Array.isArray(p.default) && p.default.length === 3 && p.default.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (p.default as number[]).map((x) => Math.min(1, Math.max(0, x))) : [1, 1, 1]
      out.push({ name, type: 'color', default: d })
    } else if (p.type === 'bool') {
      out.push({ name, type: 'bool', default: p.default === true })
    }
  }
  return out
}

/** 描画の部品が返すエラーの文字（"L12: 'x' : undeclared identifier"）を、行とメッセージに分け直す */
export function parseFormattedErrors(text: string): { line: number | null; message: string; pass: PassFile }[] {
  return text
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((l) => {
      const m = /^(?:(Common|Buffer [A-D]) )?L(\d+):\s*(.*)$/.exec(l.trim())
      if (!m) return { line: null, message: l.trim(), pass: 'image' as PassFile }
      const pass: PassFile = !m[1] ? 'image' : m[1] === 'Common' ? 'common' : (('buffer' + m[1].slice(-1)) as PassFile)
      return { line: Number(m[2]), message: m[3], pass }
    })
}
