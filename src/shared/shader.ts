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
  return /\b(u_prev|iChannel1)\b/.test(source)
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
uniform sampler2D u_spectrum;
uniform sampler2D u_prev;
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
export function buildFragmentSource(source: string): string {
  if (/^\s*#version/m.test(source)) return source
  const body = source.replace(/^﻿/, '')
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
