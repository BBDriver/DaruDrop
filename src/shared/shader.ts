/** シェーダーのパラメータ（F-18、スライダーはステップ6） */
export interface ShaderParam {
  name: string
  type: 'float' | 'color' | 'bool'
  min?: number
  max?: number
  default: number | number[] | boolean
}

/** シェーダーと同名の JSON に書く内容（すべて任意） */
export interface ShaderMeta {
  name?: string
  tags?: string[]
  energyRange?: [number, number]
  params?: ShaderParam[]
  favorite?: boolean
  excluded?: boolean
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
  /** スペクトラムと波形（V-1。512×2 のバイト列）。無ければ前のまま */
  spectrum?: Uint8Array
}

/** 前のフレームを使うシェーダーか（V-2）。使うものだけ、画面の外に絵を2枚用意する */
export function usesPrevFrame(source: string): boolean {
  return /\b(u_prev|iChannel1)\b/.test(source) || /\buniform\s+sampler2D\s+backbuffer\b/.test(source)
}

/**
 * 自動で前に付ける宣言。#line 1 で、エラーの行番号がユーザーのファイルの行と一致する。
 * Shadertoy 形式（mainImage）の名前もいくつか使えるようにする。
 */
const HEADER = `#version 300 es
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
out vec4 fragColor;
#define iTime u_time
#define iResolution vec3(u_resolution, 1.0)
#define iTimeDelta u_timeDelta
#define iFrame u_frame
#define iDate u_date
#define iMouse vec4(0.0)
#define iSampleRate 48000.0
#define iChannel0 u_spectrum
#define iChannel1 u_prev
#define iChannel2 u_tex0
#define iChannel3 u_tex1
#line 1
`

const MAIN_IMAGE_FOOTER = `
void main() {
  vec4 c = vec4(0.0);
  mainImage(c, gl_FragCoord.xy);
  fragColor = vec4(c.rgb, 1.0);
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
  const DECL = /^[ \t]*uniform\s+(?:(?:lowp|mediump|highp)\s+)?(\w+)\s+(\w+)\s*;[ \t]*(?:\/\/.*)?$/gm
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

export function buildFragmentSource(source: string): string {
  if (/^\s*#version/m.test(source)) return source
  const body = adaptCommonGlsl(source.replace(/^﻿/, ''))
  if (/\bvoid\s+mainImage\s*\(/.test(body) && !/\bvoid\s+main\s*\(/.test(body)) {
    return HEADER + body + MAIN_IMAGE_FOOTER
  }
  return HEADER + body
}

export interface GlslError {
  line: number | null
  message: string
}

/** WebGL のコンパイルログ（"ERROR: 0:12: 'x' : undeclared identifier"）を行ごとに分ける */
export function parseGlslLog(log: string): GlslError[] {
  const out: GlslError[] = []
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line === '\u0000') continue
    const m = /^(?:ERROR|WARNING):\s*\d+:(\d+):\s*(.*)$/.exec(line)
    if (m) out.push({ line: Number(m[1]), message: m[2] })
    else out.push({ line: null, message: line.replace(/^ERROR:\s*/, '') })
  }
  return out
}

export function formatGlslErrors(errors: GlslError[]): string {
  return errors.map((e) => (e.line !== null ? `L${e.line}: ${e.message}` : e.message)).join('\n')
}
