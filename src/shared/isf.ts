// ISF 形式（V-8・F-22）。VDMX・Synesthesia・Magic などで使われるシェーダーの書き方。
// ファイルの頭の /*{ ... }*/ に JSON でパラメータ（INPUTS）とパス（PASSES）を書き、本文は gl_FragColor に書く。
// 元のファイルは書き換えず、描くときにこのアプリの形（パラメータ・複数のパス）につなぐ。
//
// つなぎ方：
// - INPUTS：float・bool・event・long・color・point2D はパラメータに（SHADERS のスライダーで動かせる）。
//   image は重ねたレイヤーの画像（u_tex0〜3、出てきた順）、audio は波形、audioFFT はスペクトラム
// - PASSES：最後のパスを Image、それより前を Buffer A〜D にする。TARGET の名前は、その Buffer を読む iChannel につなぐ
//   （自分自身・後のパスを読むと前のフレーム。PERSISTENT と同じ）。WIDTH・HEIGHT・FLOAT は使わない（いつも画面の大きさ）
// - 組み込みの名前：TIME・TIMEDELTA・RENDERSIZE・FRAMEINDEX・DATE・PASSINDEX・isf_FragNormCoord・
//   IMG_PIXEL・IMG_NORM_PIXEL・IMG_THIS_PIXEL・IMG_THIS_NORM_PIXEL・IMG_SIZE
// - 頭の JSON は同じ行数の空行に置き換える（エラーの行番号が元のファイルとそろう）
import type { ShaderParam } from './shader'
import { BUFFER_NAMES, type BufferName, type ChannelMap, type ChannelSrc, type ShaderCode } from './passes'

/** 頭の JSON（使うものだけ） */
export interface IsfHeader {
  DESCRIPTION?: string
  CREDIT?: string
  CATEGORIES?: string[]
  INPUTS?: IsfInput[]
  PASSES?: { TARGET?: string; PERSISTENT?: boolean }[]
}

export interface IsfInput {
  NAME: string
  TYPE: string
  LABEL?: string
  DEFAULT?: unknown
  MIN?: unknown
  MAX?: unknown
  VALUES?: unknown
}

const HEADER_RE = /^﻿?\s*\/\*([\s\S]*?)\*\//

/** ISF の頭（/*{ ... }*\/）があれば読む。無い・JSON でない・ISF らしくなければ null */
export function parseIsf(source: string): { header: IsfHeader; headerEnd: number } | null {
  const m = HEADER_RE.exec(source)
  if (!m) return null
  const text = m[1].trim()
  if (!text.startsWith('{')) return null
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return null
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null
  const h = json as Record<string, unknown>
  if (!('INPUTS' in h || 'ISFVSN' in h || 'PASSES' in h || 'IMPORTED' in h)) return null
  return { header: h as IsfHeader, headerEnd: m.index + m[0].length }
}

export function isIsf(source: string): boolean {
  return parseIsf(source) !== null
}

/** GLSL の名前として使えるか（変な名前は使わない） */
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/

const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d)
const nums = (v: unknown): number[] | null => (Array.isArray(v) && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (v as number[]) : null)

function inputs(h: IsfHeader): IsfInput[] {
  return (Array.isArray(h.INPUTS) ? h.INPUTS : []).filter((i): i is IsfInput => !!i && typeof i.NAME === 'string' && IDENT.test(i.NAME) && typeof i.TYPE === 'string')
}

/** ISF の INPUTS から、このアプリのパラメータを作る（スライダーなどに出る） */
export function isfParams(h: IsfHeader): ShaderParam[] {
  const out: ShaderParam[] = []
  for (const i of inputs(h)) {
    switch (i.TYPE) {
      case 'float': {
        const min = num(i.MIN, 0)
        const max = num(i.MAX, min + 1) > min ? num(i.MAX, min + 1) : min + 1
        out.push({ name: i.NAME, type: 'float', min, max, default: Math.min(max, Math.max(min, num(i.DEFAULT, min))) })
        break
      }
      case 'bool':
      case 'event':
        out.push({ name: i.NAME, type: 'bool', default: i.DEFAULT === true || i.DEFAULT === 1 })
        break
      case 'long': {
        // 選択肢（VALUES）の番号をスライダーで選ぶ
        const vs = nums(i.VALUES)
        const min = vs ? Math.min(...vs) : num(i.MIN, 0)
        const max = vs ? Math.max(...vs) : num(i.MAX, min + 1)
        out.push({ name: i.NAME, type: 'float', min, max: max > min ? max : min + 1, default: Math.min(max, Math.max(min, num(i.DEFAULT, min))) })
        break
      }
      case 'color': {
        const d = nums(i.DEFAULT)
        out.push({ name: i.NAME, type: 'color', default: d && d.length >= 3 ? d.slice(0, 3).map((x) => Math.min(1, Math.max(0, x))) : [1, 1, 1] })
        break
      }
      case 'point2D': {
        // x・y の2本のスライダーにする
        const d = nums(i.DEFAULT) ?? [0.5, 0.5]
        const lo = nums(i.MIN) ?? [0, 0]
        const hi = nums(i.MAX) ?? [Math.max(1, Math.abs(d[0]) * 2), Math.max(1, Math.abs(d[1]) * 2)]
        for (const [k, axis] of [[0, 'x'], [1, 'y']] as const) {
          const min = lo[k] ?? 0
          const max = (hi[k] ?? 1) > min ? hi[k] : min + 1
          out.push({ name: `${i.NAME}_${axis}`, type: 'float', min, max, default: Math.min(max, Math.max(min, d[k] ?? 0)) })
        }
        break
      }
    }
  }
  return out
}

/** パスの並び：最後が Image、それより前が Buffer A〜D（4 つまで） */
function passKeys(h: IsfHeader): { buffers: BufferName[]; targets: Map<string, BufferName> } {
  const passes = Array.isArray(h.PASSES) ? h.PASSES.slice(0, BUFFER_NAMES.length + 1) : []
  const buffers: BufferName[] = []
  const targets = new Map<string, BufferName>()
  passes.slice(0, -1).forEach((p, k) => {
    const b = BUFFER_NAMES[k]
    buffers.push(b)
    if (p && typeof p.TARGET === 'string' && IDENT.test(p.TARGET)) targets.set(p.TARGET, b)
  })
  return { buffers, targets }
}

/**
 * 描く前に付ける宣言（Common に入れる）。パラメータの uniform・組み込みの名前・画像を読む関数。
 * 型の違う ISF の入力（color は vec4、long は int、point2D は vec2）は、同じ名前のマクロでつなぐ
 * （自分の名前を中で使うマクロは、もう一度は展開されない）
 */
function prelude(h: IsfHeader, targets: Map<string, BufferName>): string {
  const L: string[] = [
    '#define TIME u_time',
    '#define TIMEDELTA u_timeDelta',
    '#define RENDERSIZE u_resolution',
    '#define FRAMEINDEX u_frame',
    '#define DATE u_date',
    '#define isf_FragNormCoord (gl_FragCoord.xy / u_resolution)',
  ]
  const image = (name: string, sampler: string, size: string, coord = 'c'): void => {
    L.push(`#define ${name} ${sampler}`)
    L.push(`vec4 _isfN_${name}(vec2 c) { return texture(${sampler}, ${coord}); }`)
    L.push(`vec2 _isfS_${name}() { return ${size}; }`)
    L.push(`vec4 _isfP_${name}(vec2 c) { return _isfN_${name}(c / _isfS_${name}()); }`)
  }
  let tex = 0
  for (const i of inputs(h)) {
    switch (i.TYPE) {
      case 'float':
        L.push(`uniform float ${i.NAME};`)
        break
      case 'bool':
      case 'event':
        L.push(`uniform bool ${i.NAME};`)
        break
      case 'long':
        L.push(`uniform float ${i.NAME};`, `#define ${i.NAME} int(${i.NAME} + 0.5)`)
        break
      case 'color':
        L.push(`uniform vec3 ${i.NAME};`, `#define ${i.NAME} vec4(${i.NAME}, 1.0)`)
        break
      case 'point2D':
        L.push(`uniform float ${i.NAME}_x;`, `uniform float ${i.NAME}_y;`, `#define ${i.NAME} vec2(${i.NAME}_x, ${i.NAME}_y)`)
        break
      case 'image':
        if (tex < 4) {
          const s = `u_tex${tex++}`
          image(i.NAME, s, `vec2(textureSize(${s}, 0))`)
        } else image(i.NAME, 'u_tex3', 'vec2(textureSize(u_tex3, 0))')
        break
      case 'audio':
        // 波形：スペクトラムの絵の下の段（0.5 が無音）
        image(i.NAME, 'u_spectrum', 'vec2(512.0, 1.0)', 'vec2(c.x, 0.75)')
        break
      case 'audioFFT':
        image(i.NAME, 'u_spectrum', 'vec2(512.0, 1.0)', 'vec2(c.x, 0.25)')
        break
    }
  }
  // パスの TARGET：つないだ iChannel を読む（大きさはいつも画面と同じ）
  let ch = 0
  for (const name of targets.keys()) image(name, `iChannel${ch++}`, 'u_resolution')
  return L.join('\n') + '\n'
}

/**
 * 画像を読む書き方（IMG_NORM_PIXEL(名前, 座標) など）を、名前ごとの関数の呼び出しにする。
 * WebGL ではマクロで名前をつなげられない（##）ので、本文を書き換える。行の数は変えない
 */
export function rewriteImgCalls(body: string): string {
  return body
    .replace(/\bIMG_NORM_PIXEL\s*\(\s*([A-Za-z_]\w*)\s*,/g, '_isfN_$1(')
    .replace(/\bIMG_PIXEL\s*\(\s*([A-Za-z_]\w*)\s*,/g, '_isfP_$1(')
    .replace(/\bIMG_THIS_(?:NORM_)?PIXEL\s*\(\s*([A-Za-z_]\w*)\s*\)/g, '_isfN_$1(isf_FragNormCoord)')
    .replace(/\bIMG_SIZE\s*\(\s*([A-Za-z_]\w*)\s*\)/g, '_isfS_$1()')
}

/** 頭の JSON を同じ行数の空行にし、1 行目に PASSINDEX を置く（行番号を変えない） */
function bodyFor(source: string, headerEnd: number, passIndex: number): string {
  const head = source.slice(0, headerEnd)
  const lines = head.split('\n').length
  const first = `#define PASSINDEX ${passIndex}`
  // 頭の JSON が1行だけなら、続きと同じ行にならないよう改行を足す（その場合だけ行番号が1つずれる）
  return first + '\n'.repeat(Math.max(1, lines - 1)) + rewriteImgCalls(source.slice(headerEnd))
}

/** ISF のファイルを、このアプリの描く形（パスとつなぎ方）にする。ISF でなければ null */
export function isfCode(source: string): ShaderCode | null {
  const p = parseIsf(source)
  if (!p) return null
  const { buffers, targets } = passKeys(p.header)
  const common = prelude(p.header, targets)
  if (buffers.length === 0) return { image: bodyFor(source, p.headerEnd, 0), common }
  // どのパスも同じ並び：iChannel0〜 に TARGET の Buffer（自分・後のものは前のフレームになる）
  const chs: ChannelSrc[] = [...targets.values()]
  while (chs.length < 4) chs.push('none')
  const channels: ChannelMap = { image: chs }
  const out: ShaderCode = { image: bodyFor(source, p.headerEnd, buffers.length), common, buffers: {}, channels }
  buffers.forEach((b, k) => {
    out.buffers![b] = bodyFor(source, p.headerEnd, k)
    channels[b] = chs
  })
  return out
}

/** 一覧に出す名前・タグ（JSON に書いていなければ ISF の頭から） */
export function isfMeta(h: IsfHeader): { tags: string[]; description?: string } {
  const tags = (Array.isArray(h.CATEGORIES) ? h.CATEGORIES : []).filter((c): c is string => typeof c === 'string').map((c) => c.trim().slice(0, 24)).filter(Boolean).slice(0, 8)
  return { tags, ...(typeof h.DESCRIPTION === 'string' && h.DESCRIPTION.trim() ? { description: h.DESCRIPTION.trim() } : {}) }
}

/** 音の入力（audio・audioFFT）の名前 */
export function isfAudioNames(source: string): string[] {
  const p = parseIsf(source)
  return p ? inputs(p.header).filter((i) => i.TYPE === 'audio' || i.TYPE === 'audioFFT').map((i) => i.NAME) : []
}
