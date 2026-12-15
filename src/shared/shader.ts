import type { ParamMod } from './paramMod'
import type { ChannelMap, ExtraPasses, ShaderCode } from './passes'

/** シェーダーのパラメータ（F-18、スライダーはステップ6） */
export interface ShaderParam {
  name: string
  type: 'float' | 'color' | 'bool'
  min?: number
  max?: number
  default: number | number[] | boolean
  /** 拍で動かす（G-6。float だけ） */
  mod?: ParamMod
}

/** シェーダーと同名の JSON に書く内容（すべて任意） */
export interface ShaderMeta {
  name?: string
  tags?: string[]
  energyRange?: [number, number]
  params?: ShaderParam[]
  favorite?: boolean
  excluded?: boolean
  /** 描く解像度の倍率（G-1。0.25〜1。全体の設定と小さい方を使う） */
  renderScale?: number
  /** 引き伸ばし方（G-1。nearest はドットのまま） */
  upscale?: 'linear' | 'nearest'
  /** 各パスの iChannel0〜3（G-2。JSON の "passes"） */
  passes?: ChannelMap
}

/** シェーダー定義（要件定義「データ設計」） */
export interface ShaderInfo {
  /** ファイル名（拡張子なし）から作るID */
  id: string
  fileName: string
  filePath: string
  name: string
  tags: string[]
  energyRange: [number, number]
  params: ShaderParam[]
  favorite: boolean
  excluded: boolean
  /** GLSL本文（そのままの内容） */
  source: string
  /** 同名 JSON が読めなかったときの理由 */
  metaError: string | null
  mtimeMs: number
  /** Image 以外のパス（Buffer A〜D・Common、G-2） */
  passes?: ExtraPasses
  /** 各パスの iChannel0〜3 */
  channels?: ChannelMap
  renderScale?: number
  upscale?: 'linear' | 'nearest'
}

/** 描くのに要るコード（複数のパスならバッファ・Common・つなぎ方も） */
export function shaderCode(s: Pick<ShaderInfo, 'source' | 'passes' | 'channels'>): ShaderCode {
  const p = s.passes
  if (!p || Object.keys(p).length === 0) return { image: s.source, channels: s.channels }
  const buffers: ShaderCode['buffers'] = {}
  for (const b of ['bufferA', 'bufferB', 'bufferC', 'bufferD'] as const) if (p[b]) buffers[b] = p[b]
  return { image: s.source, common: p.common, buffers, channels: s.channels }
}

export const SHADER_EXTENSIONS = ['.frag', '.glsl', '.fs'] as const

/** シェーダーに渡す uniform（MVP＋v1で使う予定の値） */
export interface ShaderUniforms {
  time: number
  width: number
  height: number
  bass: number
  mid: number
  high: number
  level: number
  beat: number
  beatPhase: number
  bpm: number
  energy: number
  /** 色相をずらす量（0〜1 周）。オートVJが静かな区間で動かす。使うかはシェーダー次第 */
  hue: number
  /** 曲の1拍目から数えた拍（端数あり、G-3）。止まっていれば進まない */
  beatTime: number
  /** 小節（端数あり）＝ beatTime / beatsPerBar */
  barTime: number
  beatsPerBar: number
  /** スペクトラムと波形（V-1。512×2 のバイト列）。無ければ前のまま */
  spectrum?: Uint8Array
}

/**
 * 前のフレームを使うシェーダーか（V-2）。使うものだけ、画面の外に絵を2枚用意する。
 * channels を渡したとき（iChannel のつなぎ方を決めたとき）は、prev につないだ iChannel を使っているかで決める
 */
export function usesPrevFrame(source: string, channels?: readonly string[]): boolean {
  if (/\bu_prev\b/.test(source) || /\buniform\s+sampler2D\s+backbuffer\b/.test(source)) return true
  if (!channels) return /\biChannel1\b/.test(source)
  return channels.some((c, i) => c === 'prev' && new RegExp(`\\biChannel${i}\\b`).test(source))
}

/**
 * 自動で前に付ける宣言。#line 1 で、エラーの行番号がユーザーのファイルの行と一致する。
 * Shadertoy 形式（mainImage）の名前もいくつか使えるようにする。
 */
const HEADER_TOP = `#version 300 es
precision highp float;
precision highp int;
uniform float u_time;
uniform vec2 u_resolution;
uniform float u_bass;
uniform float u_mid;
uniform float u_high;
uniform float u_level;
uniform float u_beat;
uniform float u_beatPhase;
uniform float u_bpm;
uniform float u_energy;
uniform float u_hue;
uniform float u_timeDelta;
uniform int u_frame;
uniform vec4 u_date;
uniform vec2 u_mouse;
uniform sampler2D u_spectrum;
uniform sampler2D u_prev;
uniform sampler2D u_tex0;
uniform sampler2D u_tex1;
uniform sampler2D u_tex2;
uniform sampler2D u_tex3;
uniform float u_beatTime;
uniform float u_barTime;
uniform float u_beatsPerBar;
uniform vec3 u_keyColor[3];
uniform vec3 iChannelResolution[4];
out vec4 fragColor;
#define iTime u_time
#define iResolution vec3(u_resolution, 1.0)
#define iTimeDelta u_timeDelta
#define iFrame u_frame
#define iDate u_date
#define iMouse vec4(0.0)
#define iSampleRate 48000.0
`
/** 1パス：iChannel は決まったものにつなぐ（今までどおり） */
const CHANNEL_DEFINES = `#define iChannel0 u_spectrum
#define iChannel1 u_prev
#define iChannel2 u_tex0
#define iChannel3 u_tex1
`
/** 複数のパス・つなぎ方を決めたとき：iChannel は本物の uniform（描く側がパスごとにつなぐ） */
const CHANNEL_UNIFORMS = `uniform sampler2D iChannel0;
uniform sampler2D iChannel1;
uniform sampler2D iChannel2;
uniform sampler2D iChannel3;
`

const MAIN_IMAGE_FOOTER = `
void main() {
  vec4 c = vec4(0.0);
  mainImage(c, gl_FragCoord.xy);
  fragColor = vec4(c.rgb, 1.0);
}
`
/** バッファは透明度にも値をためることがあるので、そのまま書く（Shadertoy と同じ） */
const MAIN_IMAGE_FOOTER_ALPHA = `
void main() {
  vec4 c = vec4(0.0);
  mainImage(c, gl_FragCoord.xy);
  fragColor = c;
}
`

/**
 * ユーザーの GLSL を WebGL2 で使える形にする。
 * - `#version` を書いたファイルはそのまま使う（宣言も自分で書く）
 * - `mainImage(out vec4, in vec2)` があれば Shadertoy 形式として main を足す
 * - それ以外は `void main()` で `fragColor` に書く形
 */
/**
 * ネットの例をそのまま動かすための置き換え（行の数は変えない。エラーの行番号がずれないように）。
 * - 自分で書いた uniform の宣言のうち、アプリが渡すものと同じ名前は消す（2重の宣言でエラーになるため）
 * - 別のツールの名前（glslsandbox・KodeLife の time / resolution / mouse / backbuffer / spectrum）を宣言していたら、アプリの値につなぐ
 * - 昔の書き方（GLSL ES 1.0）：gl_FragColor → fragColor、texture2D / textureCube → texture、varying → in
 * - 自分で書いた `out vec4 名前;` は、アプリの fragColor につなぐ
 */
export function adaptCommonGlsl(body: string): string {
  const DECL = /^[ \t]*uniform\s+(?:(?:lowp|mediump|highp)\s+)?(\w+)\s+(\w+)\s*(?:\[\s*\d+\s*\])?\s*;[ \t]*(?:\/\/.*)?$/gm
  const out = body.replace(DECL, (line, type: string, name: string) => {
    if (OWN_UNIFORMS.has(name)) return ''
    const alias = ALIASES[`${type} ${name}`]
    return alias ? `#define ${name} ${alias}` : line
  })
  return out
    .replace(/^[ \t]*(?:layout\s*\([^)]*\)\s*)?out\s+(?:(?:lowp|mediump|highp)\s+)?vec4\s+(\w+)\s*;[ \t]*(?:\/\/.*)?$/gm, (_l, name: string) =>
      name === 'fragColor' ? '' : `#define ${name} fragColor`,
    )
    .replace(/\bgl_FragColor\b/g, 'fragColor')
    .replace(/\b(texture2D|textureCube)\s*\(/g, 'texture(')
    .replace(/^([ \t]*)varying\b/gm, '$1in')
}

/** アプリが渡している名前（自分で宣言していたら消す）。Shadertoy の名前はアプリが #define しているので同じ扱い */
const OWN_UNIFORMS = new Set([
  'u_time', 'u_resolution', 'u_bass', 'u_mid', 'u_high', 'u_level', 'u_beat', 'u_beatPhase', 'u_bpm', 'u_energy', 'u_hue',
  'u_timeDelta', 'u_frame', 'u_date', 'u_mouse', 'u_spectrum', 'u_prev', 'u_tex0', 'u_tex1', 'u_tex2', 'u_tex3',
  'u_beatTime', 'u_barTime', 'u_beatsPerBar', 'u_keyColor', 'iChannelResolution',
  'iTime', 'iResolution', 'iTimeDelta', 'iFrame', 'iDate', 'iMouse', 'iSampleRate', 'iChannel0', 'iChannel1', 'iChannel2', 'iChannel3',
])

/** 別のツールの名前（「型 名前」で宣言されていたときだけつなぐ。ふつうの変数名とぶつからないように） */
const ALIASES: Record<string, string> = {
  // glslsandbox（mouse は 0〜1、backbuffer は前のフレーム）・KodeLife
  'float time': 'u_time',
  'vec2 resolution': 'u_resolution',
  'vec3 resolution': 'vec3(u_resolution, 1.0)',
  'vec2 mouse': '(u_mouse / u_resolution)',
  'sampler2D backbuffer': 'u_prev',
  // KodeLife の spectrum（低音・中音・高音）
  'vec3 spectrum': 'vec3(u_bass, u_mid, u_high)',
}

export interface BuildOptions {
  /** Common（全部のパスの頭に付ける。エラーは「Common の何行目」と出る） */
  common?: string
  /** iChannel を本物の uniform にする（複数のパス・つなぎ方を決めたとき） */
  channelUniforms?: boolean
  /** 透明度もそのまま書く（バッファ） */
  keepAlpha?: boolean
}

/** 本文のエラーは 0 番、Common のエラーは 1 番のファイルとして数える（#line の 2つ目の数） */
export const COMMON_SOURCE_NO = 1

export function buildFragmentSource(source: string, opts: BuildOptions = {}): string {
  if (/^\s*#version/m.test(source)) return addMissingUniforms(source)
  const body = adaptCommonGlsl(source.replace(/^﻿/, ''))
  const header = HEADER_TOP + (opts.channelUniforms ? CHANNEL_UNIFORMS : CHANNEL_DEFINES)
  const common = opts.common?.trim() ? `#line 1 ${COMMON_SOURCE_NO}\n${adaptCommonGlsl(opts.common.replace(/^﻿/, ''))}\n` : ''
  const head = header + common + '#line 1 0\n'
  if (/\bvoid\s+mainImage\s*\(/.test(body) && !/\bvoid\s+main\s*\(/.test(body)) {
    return head + body + (opts.keepAlpha ? MAIN_IMAGE_FOOTER_ALPHA : MAIN_IMAGE_FOOTER)
  }
  return head + body
}

/** アプリが渡す uniform の宣言（名前 → 宣言の行） */
const OWN_DECLS = new Map(
  HEADER_TOP.split('\n')
    .map((l) => /^uniform\s+\w+\s+(\w+)/.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .map((m) => [m[1], m.input]),
)

/**
 * #version から自分で書いたシェーダー：宣言はそのまま使い、アプリの値（u_keyColor など）のうち
 * 使っているのに宣言していないものだけを足す。行番号がずれないよう、足した後に #line で戻す
 */
export function addMissingUniforms(source: string): string {
  const lines = source.replace(/^\uFEFF/, '').split('\n')
  const body = source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, ' ')
  const declared = new Set<string>()
  for (const m of body.matchAll(/\buniform\s+(?:(?:lowp|mediump|highp)\s+)?\w+\s+(\w+)/g)) declared.add(m[1])
  const add = [...OWN_DECLS].filter(([name]) => !declared.has(name) && new RegExp(`\\b${name}\\b`).test(body)).map(([, decl]) => decl)
  if (add.length === 0) return source
  // float の精度を決めた行の後ろに足す（無ければ #version の後ろに精度も足す）
  let at = lines.findIndex((l) => /^\s*precision\s+\w+\s+float\s*;/.test(l))
  if (at < 0) {
    at = lines.findIndex((l) => /^\s*#version/.test(l))
    add.unshift('precision highp float;')
  }
  return [...lines.slice(0, at + 1), ...add, `#line ${at + 2}`, ...lines.slice(at + 1)].join('\n')
}

export interface GlslError {
  line: number | null
  message: string
  /** Common のエラーなら true */
  common?: boolean
}

/** WebGL のコンパイルログ（"ERROR: 0:12: 'x' : undeclared identifier"）を行ごとに分ける */
export function parseGlslLog(log: string): GlslError[] {
  const out: GlslError[] = []
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line === '\u0000') continue
    const m = /^(?:ERROR|WARNING):\s*(\d+):(\d+):\s*(.*)$/.exec(line)
    if (m) out.push(Number(m[1]) === COMMON_SOURCE_NO ? { line: Number(m[2]), message: m[3], common: true } : { line: Number(m[2]), message: m[3] })
    else out.push({ line: null, message: line.replace(/^ERROR:\s*/, '') })
  }
  return out
}

export function formatGlslErrors(errors: GlslError[]): string {
  return errors.map((e) => (e.line !== null ? `${e.common ? 'Common ' : ''}L${e.line}: ${e.message}` : e.message)).join('\n')
}
