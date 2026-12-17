import { isfCode } from '@shared/isf'
import { NO_BEAT, type BeatValues } from '@shared/beatClock'
import {
  buildFragmentSource,
  formatGlslErrors,
  parseGlslLog,
  usesPrevFrame,
  type BuildOptions,
  type ShaderUniforms,
} from '@shared/shader'
import { BUFFER_NAMES, PASS_LABEL, channelsFor, codeKey, isMultiPass, toCode, type BufferName, type ChannelSrc, type ShaderCode } from '@shared/passes'
import { modValue, type ParamMod } from '@shared/paramMod'
import { SPECTRUM_BINS } from '@shared/spectrum'
import { MAX_LAYER_TEX } from '@shared/layers'
import type { LayerComposite, LayerScene } from './LayerScene'
import { LayerStage } from './LayerStage'

const VERTEX = `#version 300 es
void main() {
  // 画面全体を覆う大きな三角形（頂点バッファなし）
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`

/** 前のフレームの絵を画面に写すだけのシェーダー（V-2） */
/**
 * 映像の切り替え方（V-7）：抜けていく絵（u_a）と入る絵（u_b）を、u_p（0→1）で切り替える。
 * 1：ズーム（抜ける絵へ飛び込み、入る絵が奥から来る）2：グリッチ（行ごとにずれて色が分かれる）3：白飛び
 */
/** 映像の切り替え方（V-7） */
export type ShaderFade = 'fade' | 'zoom' | 'glitch' | 'flash'

const TRANSITION = `#version 300 es
precision highp float;
uniform sampler2D u_a;
uniform sampler2D u_b;
uniform vec2 u_resolution;
uniform float u_p;
uniform int u_mode;
uniform float u_seed;
out vec4 fragColor;
float h1(float n) { return fract(sin(n * 12.9898 + u_seed) * 43758.5453); }
vec3 at(sampler2D s, vec2 uv) { return texture(s, clamp(uv, 0.0, 1.0)).rgb; }
void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  float p = clamp(u_p, 0.0, 1.0);
  vec3 c;
  if (u_mode == 1) {
    vec2 d = uv - 0.5;
    float za = 1.0 + 4.0 * p * p;
    float zb = 1.0 + 1.5 * (1.0 - p) * (1.0 - p);
    vec3 a = vec3(0.0);
    vec3 b = vec3(0.0);
    for (int i = 0; i < 6; i++) {
      float k = float(i) / 5.0;
      a += at(u_a, 0.5 + d / (za * (1.0 + 0.08 * p * k)));
      b += at(u_b, 0.5 + d * (zb * (1.0 + 0.06 * (1.0 - p) * k)));
    }
    c = mix(a / 6.0, b / 6.0, smoothstep(0.35, 0.75, p));
  } else if (u_mode == 2) {
    float amt = sin(3.14159 * p);
    float row = floor(uv.y * u_resolution.y / max(4.0, u_resolution.y / 45.0));
    float step8 = floor(p * 14.0);
    float k = h1(row + step8 * 31.0);
    float on = step(1.0 - amt * 0.85, k);
    vec2 sh = vec2((h1(row * 3.1 + step8) - 0.5) * 0.35 * on * amt, 0.0);
    float rgb = 0.012 * amt + 0.02 * on;
    bool useB = (p > 0.5) != (on > 0.5 && h1(row + 7.0) > 0.5);
    vec3 s;
    if (useB) s = vec3(at(u_b, uv + sh + vec2(rgb, 0.0)).r, at(u_b, uv + sh).g, at(u_b, uv + sh - vec2(rgb, 0.0)).b);
    else s = vec3(at(u_a, uv + sh + vec2(rgb, 0.0)).r, at(u_a, uv + sh).g, at(u_a, uv + sh - vec2(rgb, 0.0)).b);
    c = mix(s, vec3(k), 0.12 * on * amt);
  } else {
    float fl = 1.0 - abs(p * 2.0 - 1.0);
    c = mix(p < 0.5 ? at(u_a, uv) : at(u_b, uv), vec3(1.0), pow(fl, 1.4));
  }
  fragColor = vec4(c, 1.0);
}
`

const COPY = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_resolution;
out vec4 fragColor;
void main() { fragColor = vec4(texture(u_src, gl_FragCoord.xy / u_resolution).rgb, 1.0); }
`

/**
 * テクスチャの番号：0 はスペクトラム、1 は前のフレーム、2〜5 はレイヤーの画像（u_tex0〜3、L-4）。
 * 6 はレイヤーを重ねる部品が使う。7〜10 は、つなぎ方を決めたときの iChannel0〜3（G-2）
 */
const UNIT_SPECTRUM = 0
const UNIT_PREV = 1
const UNIT_TEX0 = 2
const UNIT_CH0 = 7

const UNIFORM_KEYS = [
  'u_time',
  'u_resolution',
  'u_bass',
  'u_mid',
  'u_high',
  'u_level',
  'u_beat',
  'u_beatPhase',
  'u_bpm',
  'u_energy',
  'u_hue',
  'u_timeDelta',
  'u_frame',
  'u_date',
  'u_mouse',
  'u_spectrum',
  'u_prev',
  'u_tex0',
  'u_tex1',
  'u_tex2',
  'u_tex3',
  'u_beatTime',
  'u_barTime',
  'u_beatsPerBar',
  'u_keyColor',
  'iChannel0',
  'iChannel1',
  'iChannel2',
  'iChannel3',
  'iChannelResolution',
] as const
type UniformKey = (typeof UNIFORM_KEYS)[number]

/** シェーダーのパラメータの値（F-18）。float は数、color は [r,g,b]、bool は真偽 */
export type ParamValues = Record<string, number | number[] | boolean>

/** 拍で動かすパラメータ（G-6）。min・max は波で動く範囲 */
export type ParamMods = Record<string, { mod: ParamMod; min: number; max: number }>

/** コンパイルした1つのパス */
interface PassProg {
  program: WebGLProgram
  loc: Record<UniformKey, WebGLUniformLocation | null>
  /** パラメータの uniform の場所（名前 → 場所。シェーダーに無ければ null） */
  paramLoc: Map<string, WebGLUniformLocation | null>
  /** iChannel0〜3 につなぐもの（null は今までどおりの決まったつなぎ方） */
  channels: ChannelSrc[] | null
}

/** バッファのパス（G-2）。描いた絵は2枚を交互に使い、自分の前のフレームを読めるようにする */
interface BufferPass extends PassProg {
  name: BufferName
  fb: Feedback | null
}

interface Program extends PassProg {
  id: string
  key: string
  params: ParamValues
  mods: ParamMods
  /** 前のフレームを使うか（V-2）。使うものは、画面の外の絵2枚に交互に描く */
  usesPrev: boolean
  fb: Feedback | null
  /** Image の前に描くバッファ（A→D の順） */
  buffers: BufferPass[]
}

/** 前のフレーム用の絵2枚（V-2） */
interface Feedback {
  tex: [WebGLTexture, WebGLTexture]
  fbo: [WebGLFramebuffer, WebGLFramebuffer]
  /** 今の「前のフレーム」が入っている方 */
  i: 0 | 1
  w: number
  h: number
}

export type CompileResult = { ok: true } | { ok: false; error: string }

/**
 * GLSL フラグメントシェーダーを canvas 全体に描く（F-16）。
 * 新しいシェーダーがコンパイルに失敗したら、直前のシェーダーを描き続ける（障害時の要件）。
 */
export class ShaderRenderer {
  private gl: WebGL2RenderingContext
  private vao: WebGLVertexArrayObject | null = null
  private vs: WebGLShader | null = null
  private current: Program | null = null
  /** クロスフェード中の、抜けていくシェーダー（F-20） */
  private previous: Program | null = null
  private fade: { start: number; dur: number; style: ShaderFade } | null = null
  /** 切り替え方（V-7）のプログラムと、2 枚の画面の外の絵 */
  private trans: { program: WebGLProgram; u: Record<'a' | 'b' | 'res' | 'p' | 'mode' | 'seed', WebGLUniformLocation | null> } | null = null
  private transFb: { fb: Feedback | null; usesPrev?: boolean } = { fb: null }
  private transSeed = 0
  /** コンテキストが失われたとき、作り直すために覚えておく */
  private wanted: { id: string; code: ShaderCode | string; params: ParamValues; mods: ParamMods } | null = null
  /** いまシェーダーに渡しているレイヤーの画像（iChannel に tex0〜3 をつないだときに使う） */
  private layerTex: (WebGLTexture | null)[] = new Array(MAX_LAYER_TEX).fill(null)
  private lost = false
  /** スペクトラムの絵（V-1）と、最後に受け取った中身（コンテキストを作り直したとき戻す） */
  private spectrumTex: WebGLTexture | null = null
  private spectrumData = new Uint8Array(SPECTRUM_BINS * 2).fill(0)
  private copy: { program: WebGLProgram; src: WebGLUniformLocation | null; res: WebGLUniformLocation | null } | null = null
  /** 16bit の絵に描けるか（なければ 8bit。ゆっくり消える残像で色の段差が出やすい） */
  private halfFloat = false
  /** シェーダーを描く先。レイヤーや仕上げがあるときは画面の外の絵、無ければ画面（null） */
  private target: WebGLFramebuffer | null = null
  /** レイヤーを重ねて仕上げをかける部品（L-1・V-5） */
  private stage: LayerStage | null = null
  /** 重ねるレイヤーと仕上げ。null ならシェーダーだけを画面に描く */
  scene: LayerScene | null = null

  onContextRestored: (() => void) | null = null

  constructor(
    readonly canvas: HTMLCanvasElement | OffscreenCanvas,
    opts: WebGLContextAttributes = {},
  ) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      ...opts,
    }) as WebGL2RenderingContext | null
    if (!gl) throw new Error('WebGL2 が使えません')
    this.gl = gl
    this.setup()
    if ('addEventListener' in canvas) {
      canvas.addEventListener('webglcontextlost', (e) => {
        e.preventDefault()
        this.lost = true
      })
      canvas.addEventListener('webglcontextrestored', () => {
        this.lost = false
        this.current = null
        this.transFb = { fb: null }
        this.setup()
        this.previous = null
        this.fade = null
        if (this.wanted) this.setShader(this.wanted.id, this.wanted.code, 0, this.wanted.params, this.wanted.mods)
        this.onContextRestored?.()
      })
    }
  }

  get currentId(): string | null {
    return this.current?.id ?? null
  }

  /**
   * シェーダーを差し替える。失敗したら前のものを残してエラーを返す。
   * fadeSec > 0 なら、前のシェーダーから fadeSec 秒かけてクロスフェードする（F-20）
   */
  setShader(id: string, codeIn: ShaderCode | string, fadeSec = 0, params: ParamValues = {}, mods: ParamMods = {}, style: ShaderFade = 'fade'): CompileResult {
    const key = codeKey(codeIn)
    if (this.current && this.current.id === id && this.current.key === key) {
      this.setParams(params, mods)
      return { ok: true }
    }
    if (this.lost) {
      this.wanted = { id, code: codeIn, params, mods }
      return { ok: true }
    }
    // ISF 形式（V-8）は、パラメータの宣言・組み込みの名前を Common に、PASSES を Buffer にしてから組み立てる
    const raw = toCode(codeIn)
    const isf = isMultiPass(raw) || raw.common ? null : isfCode(raw.image)
    const code = isf ?? raw
    const multi = isMultiPass(code)
    // バッファがあるか、iChannel のつなぎ方を決めたときは、iChannel を本物の uniform にしてパスごとにつなぐ
    const imageChannels = multi || code.channels?.image ? channelsFor(code, 'image') : null
    const image = this.compilePass(code.image, { common: multi || isf ? code.common : undefined, channelUniforms: !!imageChannels }, '', imageChannels)
    if ('error' in image) return { ok: false, error: image.error }
    const buffers: BufferPass[] = []
    if (multi) {
      for (const name of BUFFER_NAMES) {
        const src = code.buffers?.[name]
        if (!src) continue
        const ch = channelsFor(code, name)
        const b = this.compilePass(src, { common: code.common, channelUniforms: true, keepAlpha: true }, PASS_LABEL[name] + ' ', ch)
        if ('error' in b) {
          this.gl.deleteProgram(image.program)
          for (const x of buffers) this.gl.deleteProgram(x.program)
          return { ok: false, error: b.error }
        }
        buffers.push({ ...b, name, fb: null })
      }
    }
    // フェード中にまた切り替えたら、抜けていく途中のものは捨てる
    if (this.previous) this.free(this.previous)
    this.previous = null
    this.fade = null
    if (this.current) {
      // 同じシェーダーの保存し直し（ホットリロード）はフェードしない
      if (fadeSec > 0 && this.current.id !== id) {
        this.previous = this.current
        this.fade = { start: performance.now(), dur: fadeSec * 1000, style }
        this.transSeed = Math.random() * 100
      } else this.free(this.current)
    }
    this.current = { ...image, id, key, params: { ...params }, mods, usesPrev: usesPrevFrame(code.image, imageChannels ?? undefined), fb: null, buffers }
    this.wanted = { id, code: codeIn, params, mods }
    return { ok: true }
  }

  /** 1つのパスをコンパイルする。label はエラーの頭に付ける（"Buffer A "） */
  private compilePass(source: string, opts: BuildOptions, label: string, channels: ChannelSrc[] | null): PassProg | { error: string } {
    const gl = this.gl
    const fs = gl.createShader(gl.FRAGMENT_SHADER)!
    gl.shaderSource(fs, buildFragmentSource(source, opts))
    gl.compileShader(fs)
    const fmt = (log: string): string =>
      formatGlslErrors(parseGlslLog(log))
        .split('\n')
        .map((l) => (label && /^L\d+:/.test(l) ? label + l : l))
        .join('\n')
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(fs) ?? 'コンパイルに失敗しました'
      gl.deleteShader(fs)
      return { error: fmt(log) }
    }
    const program = gl.createProgram()!
    gl.attachShader(program, this.vs!)
    gl.attachShader(program, fs)
    gl.linkProgram(program)
    gl.deleteShader(fs)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? 'リンクに失敗しました'
      gl.deleteProgram(program)
      return { error: fmt(log) }
    }
    const loc = {} as PassProg['loc']
    for (const k of UNIFORM_KEYS) loc[k] = gl.getUniformLocation(program, k)
    return { program, loc, paramLoc: new Map(), channels }
  }

  /** 今のシェーダーのパラメータの値を変える */
  setParams(params: ParamValues, mods?: ParamMods): void {
    if (this.current) {
      this.current.params = { ...params }
      if (mods) this.current.mods = mods
    }
    if (this.wanted) {
      this.wanted.params = { ...params }
      if (mods) this.wanted.mods = mods
    }
  }

  /** 描画バッファの大きさを合わせる（CSS の大きさ × scale） */
  resize(width: number, height: number): void {
    const w = Math.max(1, Math.round(width))
    const h = Math.max(1, Math.round(height))
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
    }
  }

  /** 描いたフレームの数と、前のフレームの時刻（Shadertoy 形式の iFrame・iTimeDelta） */
  private frameNo = 0
  private lastTime: number | null = null
  private timeDelta = 0
  private date: [number, number, number, number] = [0, 0, 0, 0]
  /** マウスの位置（0〜1、左下が 0。glslCanvas の u_mouse と同じ向き）。null なら真ん中 */
  mouse: [number, number] | null = null

  /** beat と nowMs はレイヤーと仕上げ（scene）に使う */
  /** n フレーム描いて、GPU が描き終わるまでの 1 フレームの時間（ms）を測る（S-7。重さの目安） */
  timeFrames(u: Omit<ShaderUniforms, 'width' | 'height'>, n = 4): number {
    // finish は待たずに返ることがあるので、1 画素読んで描き終わるのを待つ
    const px = new Uint8Array(4)
    const sync = (): void => this.gl.readPixels(0, 0, 1, 1, this.gl.RGBA, this.gl.UNSIGNED_BYTE, px)
    this.render(u)
    sync()
    const t0 = performance.now()
    for (let i = 0; i < n; i++) this.render({ ...u, time: u.time + i / 60 })
    sync()
    return (performance.now() - t0) / n
  }

  render(u: Omit<ShaderUniforms, 'width' | 'height'>, beat: BeatValues = NO_BEAT, nowMs = performance.timeOrigin + performance.now()): void {
    if (this.lost) return
    this.timeDelta = this.lastTime === null ? 0 : Math.max(0, u.time - this.lastTime)
    this.lastTime = u.time
    const d = new Date()
    this.date = [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000]
    this.frameNo++
    const gl = this.gl
    if (u.spectrum && u.spectrum.length === this.spectrumData.length) this.spectrumData.set(u.spectrum)
    if (this.spectrumTex) {
      gl.activeTexture(gl.TEXTURE0 + UNIT_SPECTRUM)
      gl.bindTexture(gl.TEXTURE_2D, this.spectrumTex)
      if (u.spectrum) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, SPECTRUM_BINS, 2, gl.RED, gl.UNSIGNED_BYTE, this.spectrumData)
    }
    const w = this.canvas.width
    const h = this.canvas.height
    // レイヤーや仕上げがあれば、シェーダーは画面の外の絵に描いてから重ねる
    const comp = this.stage?.ok && this.scene ? this.scene.prepare(nowMs, beat, u.time) : null
    this.target = comp ? this.stage!.target(w, h) : null
    const composite = comp && this.target ? comp : null
    this.bindLayerTextures(composite)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target)
    gl.viewport(0, 0, w, h)
    this.renderShaders(u, w, h)
    if (composite) this.stage!.composite(composite, u.time)
    else if (this.stage && !comp) this.stage.prune(new Set())
  }

  /** シェーダーに渡すレイヤーの画像（u_tex0〜3）。渡すものが無い番号は空にする */
  private bindLayerTextures(c: LayerComposite | null): void {
    const gl = this.gl
    const keys = new Set<string>()
    const bound: (WebGLTexture | null)[] = new Array(MAX_LAYER_TEX).fill(null)
    if (c && this.stage) {
      for (const it of c.items) {
        keys.add(it.key)
        const tex = this.stage.texture(it)
        if (it.tex >= 0 && it.tex < MAX_LAYER_TEX) bound[it.tex] = tex
      }
      this.stage.prune(keys)
    }
    for (let i = 0; i < MAX_LAYER_TEX; i++) {
      gl.activeTexture(gl.TEXTURE0 + UNIT_TEX0 + i)
      gl.bindTexture(gl.TEXTURE_2D, bound[i])
    }
    this.layerTex = bound
  }

  private renderShaders(u: Omit<ShaderUniforms, 'width' | 'height'>, w: number, h: number): void {
    const gl = this.gl
    if (!this.current) {
      gl.clearColor(0, 0, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      return
    }
    // クロスフェード：抜けていくものを描いてから、入るものを一定の透明度で重ねる（フレームバッファは使わない）
    let t = 1
    if (this.previous && this.fade) {
      t = Math.min(1, (performance.now() - this.fade.start) / this.fade.dur)
      if (t >= 1) {
        this.free(this.previous)
        this.previous = null
        this.fade = null
      }
    }
    if (this.previous && t < 1 && this.fade && this.fade.style !== 'fade' && this.trans && this.drawTransition(this.previous, this.current, this.fade.style, t, u, w, h)) return
    if (this.previous && t < 1) {
      this.draw(this.previous, u, w, h, false)
      gl.blendColor(0, 0, 0, t * t * (3 - 2 * t))
      gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA)
      this.draw(this.current, u, w, h, true)
      return
    }
    this.draw(this.current, u, w, h, false)
  }

  /** ズーム・グリッチ・白飛び（V-7）：2 つを画面の外に描いてから、切り替えのシェーダーで重ねる。描けなければ false */
  private drawTransition(a: Program, b: Program, style: ShaderFade, t: number, u: Omit<ShaderUniforms, 'width' | 'height'>, w: number, h: number): boolean {
    const gl = this.gl
    const tr = this.trans!
    const fb = this.feedback(this.transFb, w, h)
    if (!fb) return false
    const real = this.target
    this.target = fb.fbo[0]
    this.draw(a, u, w, h, false)
    this.target = fb.fbo[1]
    this.draw(b, u, w, h, false)
    this.target = real
    gl.bindFramebuffer(gl.FRAMEBUFFER, real)
    gl.viewport(0, 0, w, h)
    gl.disable(gl.BLEND)
    gl.useProgram(tr.program)
    gl.activeTexture(gl.TEXTURE0 + UNIT_PREV)
    gl.bindTexture(gl.TEXTURE_2D, fb.tex[0])
    gl.activeTexture(gl.TEXTURE0 + UNIT_CH0)
    gl.bindTexture(gl.TEXTURE_2D, fb.tex[1])
    gl.uniform1i(tr.u.a, UNIT_PREV)
    gl.uniform1i(tr.u.b, UNIT_CH0)
    gl.uniform2f(tr.u.res, w, h)
    gl.uniform1f(tr.u.p, t)
    gl.uniform1i(tr.u.mode, style === 'zoom' ? 1 : style === 'glitch' ? 2 : 3)
    gl.uniform1f(tr.u.seed, this.transSeed)
    gl.bindVertexArray(this.vao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    return true
  }

  /**
   * 1つのシェーダーを描く。blend なら、画面へ出すときだけ重ねる（クロスフェード）。
   * 前のフレームを使うシェーダーは、画面の外の絵に描いてから画面へ写す（V-2）
   */
  private draw(p: Program, u: Omit<ShaderUniforms, 'width' | 'height'>, w: number, h: number, blend: boolean): void {
    const gl = this.gl
    if (p.buffers.length) this.renderBuffers(p, u, w, h)
    const fb = p.usesPrev ? this.feedback(p, w, h) : null
    if (fb) {
      gl.disable(gl.BLEND)
      gl.activeTexture(gl.TEXTURE0 + UNIT_PREV)
      gl.bindTexture(gl.TEXTURE_2D, fb.tex[fb.i])
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb.fbo[1 - fb.i])
      gl.viewport(0, 0, w, h)
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.target)
      gl.viewport(0, 0, w, h)
      if (blend) gl.enable(gl.BLEND)
    }
    if (p.channels) this.bindChannels(p, p.channels, fb ? fb.tex[fb.i] : null, w, h)
    this.drawProgram(p, p, u, w, h)
    if (fb && this.copy) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.target)
      gl.viewport(0, 0, w, h)
      if (blend) gl.enable(gl.BLEND)
      fb.i = (1 - fb.i) as 0 | 1
      gl.useProgram(this.copy.program)
      gl.activeTexture(gl.TEXTURE0 + UNIT_PREV)
      gl.bindTexture(gl.TEXTURE_2D, fb.tex[fb.i])
      gl.uniform1i(this.copy.src, UNIT_PREV)
      gl.uniform2f(this.copy.res, w, h)
      gl.bindVertexArray(this.vao)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    gl.disable(gl.BLEND)
  }

  /**
   * バッファを A→D の順に描く（G-2）。自分自身や後のバッファを読むと前のフレーム、
   * 前のバッファを読むとこのフレームに描いたもの（Shadertoy と同じ）
   */
  private renderBuffers(p: Program, u: Omit<ShaderUniforms, 'width' | 'height'>, w: number, h: number): void {
    const gl = this.gl
    gl.disable(gl.BLEND)
    for (const b of p.buffers) {
      const fb = this.feedback(b, w, h)
      if (!fb) continue
      gl.activeTexture(gl.TEXTURE0 + UNIT_PREV)
      gl.bindTexture(gl.TEXTURE_2D, fb.tex[fb.i])
      this.bindChannels(p, b.channels!, fb.tex[fb.i], w, h)
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb.fbo[1 - fb.i])
      gl.viewport(0, 0, w, h)
      this.drawProgram(b, p, u, w, h)
      fb.i = (1 - fb.i) as 0 | 1
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target)
    gl.viewport(0, 0, w, h)
  }

  /** iChannel0〜3 に、決めたものをつなぐ。prev は own（そのパスの前のフレーム） */
  private chRes = new Float32Array(12)
  private bindChannels(p: Program, channels: ChannelSrc[], own: WebGLTexture | null, w: number, h: number): void {
    const gl = this.gl
    for (let i = 0; i < 4; i++) {
      const c = channels[i]
      let tex: WebGLTexture | null = null
      let rw = w
      let rh = h
      if (c === 'audio') {
        tex = this.spectrumTex
        rw = SPECTRUM_BINS
        rh = 2
      } else if (c === 'prev') tex = own
      else if (c.startsWith('buffer')) {
        const b = p.buffers.find((x) => x.name === c)
        tex = b?.fb ? b.fb.tex[b.fb.i] : null
      } else if (c.startsWith('tex')) tex = this.layerTex[Number(c.slice(3))] ?? null
      gl.activeTexture(gl.TEXTURE0 + UNIT_CH0 + i)
      gl.bindTexture(gl.TEXTURE_2D, tex)
      this.chRes[i * 3] = rw
      this.chRes[i * 3 + 1] = rh
      this.chRes[i * 3 + 2] = 1
    }
  }

  /** 前のフレーム用の絵2枚を用意する。大きさが変わったら作り直して黒から始める */
  private feedback(p: { fb: Feedback | null; usesPrev?: boolean }, w: number, h: number): Feedback | null {
    if (p.fb && p.fb.w === w && p.fb.h === h) return p.fb
    const gl = this.gl
    this.freeFeedback(p)
    const tex: WebGLTexture[] = []
    const fbo: WebGLFramebuffer[] = []
    for (let k = 0; k < 2; k++) {
      const t = gl.createTexture()!
      gl.activeTexture(gl.TEXTURE0 + UNIT_PREV)
      gl.bindTexture(gl.TEXTURE_2D, t)
      if (this.halfFloat) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null)
      else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      const f = gl.createFramebuffer()!
      gl.bindFramebuffer(gl.FRAMEBUFFER, f)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0)
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.target)
        gl.deleteFramebuffer(f)
        gl.deleteTexture(t)
        for (const x of tex) gl.deleteTexture(x)
        for (const x of fbo) gl.deleteFramebuffer(x)
        // 16bit が使えなければ 8bit でやり直す。それもだめなら前のフレームなし（黒）で描く
        if (this.halfFloat) {
          this.halfFloat = false
          return this.feedback(p, w, h)
        }
        p.usesPrev = false
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.target)
        return null
      }
      gl.clearColor(0, 0, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      tex.push(t)
      fbo.push(f)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target)
    p.fb = { tex: [tex[0], tex[1]], fbo: [fbo[0], fbo[1]], i: 0, w, h }
    return p.fb
  }

  private freeFeedback(p: { fb: Feedback | null }): void {
    if (!p.fb) return
    const gl = this.gl
    for (const t of p.fb.tex) gl.deleteTexture(t)
    for (const f of p.fb.fbo) gl.deleteFramebuffer(f)
    p.fb = null
  }

  private free(p: Program): void {
    this.freeFeedback(p)
    for (const b of p.buffers) {
      this.freeFeedback(b)
      this.gl.deleteProgram(b.program)
    }
    this.gl.deleteProgram(p.program)
  }

  /** 前のフレームを黒に戻す（エディタの「黒に戻す」） */
  clearFeedback(): void {
    for (const p of [this.current, this.previous]) {
      if (!p) continue
      this.freeFeedback(p)
      for (const b of p.buffers) this.freeFeedback(b)
    }
  }

  /** 前のフレームを使っているか（エディタの表示用） */
  get usesPrev(): boolean {
    return !!this.current?.usesPrev
  }

  /** pass を描く。パラメータの値は owner（シェーダー全体）のものを使う */
  private drawProgram(p: PassProg, owner: Program, u: Omit<ShaderUniforms, 'width' | 'height'>, w: number, h: number): void {
    const gl = this.gl
    const { program, loc } = p
    gl.useProgram(program)
    gl.uniform1f(loc.u_time, u.time)
    gl.uniform2f(loc.u_resolution, w, h)
    gl.uniform1f(loc.u_bass, u.bass)
    gl.uniform1f(loc.u_mid, u.mid)
    gl.uniform1f(loc.u_high, u.high)
    gl.uniform1f(loc.u_level, u.level)
    gl.uniform1f(loc.u_beat, u.beat)
    gl.uniform1f(loc.u_beatPhase, u.beatPhase)
    gl.uniform1f(loc.u_bpm, u.bpm)
    gl.uniform1f(loc.u_energy, u.energy)
    gl.uniform1f(loc.u_hue, u.hue)
    gl.uniform1f(loc.u_timeDelta, this.timeDelta)
    gl.uniform1i(loc.u_frame, this.frameNo)
    gl.uniform4f(loc.u_date, this.date[0], this.date[1], this.date[2], this.date[3])
    gl.uniform2f(loc.u_mouse, (this.mouse?.[0] ?? 0.5) * w, (this.mouse?.[1] ?? 0.5) * h)
    gl.uniform1i(loc.u_spectrum, UNIT_SPECTRUM)
    gl.uniform1i(loc.u_prev, UNIT_PREV)
    gl.uniform1i(loc.u_tex0, UNIT_TEX0)
    gl.uniform1i(loc.u_tex1, UNIT_TEX0 + 1)
    gl.uniform1i(loc.u_tex2, UNIT_TEX0 + 2)
    gl.uniform1i(loc.u_tex3, UNIT_TEX0 + 3)
    gl.uniform1f(loc.u_beatTime, u.beatTime)
    gl.uniform1f(loc.u_barTime, u.barTime)
    gl.uniform1f(loc.u_beatsPerBar, u.beatsPerBar)
    if (loc.u_keyColor) gl.uniform3fv(loc.u_keyColor, this.keyColorNow())
    if (p.channels) {
      gl.uniform1i(loc.iChannel0, UNIT_CH0)
      gl.uniform1i(loc.iChannel1, UNIT_CH0 + 1)
      gl.uniform1i(loc.iChannel2, UNIT_CH0 + 2)
      gl.uniform1i(loc.iChannel3, UNIT_CH0 + 3)
      if (loc.iChannelResolution) gl.uniform3fv(loc.iChannelResolution, this.chRes)
    } else if (loc.iChannelResolution) {
      // 決まったつなぎ方：iChannel0 は音（512×2）、ほかは描く大きさ
      this.chRes.set([SPECTRUM_BINS, 2, 1, w, h, 1, w, h, 1, w, h, 1])
      gl.uniform3fv(loc.iChannelResolution, this.chRes)
    }
    for (const [name, v] of Object.entries(owner.params)) {
      let l = p.paramLoc.get(name)
      if (l === undefined) {
        l = gl.getUniformLocation(program, name)
        p.paramLoc.set(name, l)
      }
      if (!l) continue
      const m = owner.mods[name]
      if (typeof v === 'boolean') gl.uniform1f(l, v ? 1 : 0)
      else if (typeof v === 'number') gl.uniform1f(l, m ? this.modded(owner.id + ':' + name, m, v, u) : v)
      else if (v.length === 3) gl.uniform3f(l, v[0], v[1], v[2])
      else if (v.length === 4) gl.uniform4f(l, v[0], v[1], v[2], v[3])
      else if (v.length === 2) gl.uniform2f(l, v[0], v[1])
    }
    gl.bindVertexArray(this.vao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  /** キーと色（V-6）：曲が変わったら 2 秒かけて移る */
  private keyFrom = new Float32Array([0.9, 0.9, 0.9, 0.45, 0.45, 0.5, 0.6, 0.75, 1.0])
  private keyTo = new Float32Array(this.keyFrom)
  private keyCur = new Float32Array(this.keyFrom)
  private keyAt = 0
  setKeyColors(c: number[]): void {
    if (c.length !== 9 || c.every((v, i) => Math.abs(v - this.keyTo[i]) < 1e-6)) return
    this.keyFrom.set(this.keyCur)
    this.keyTo.set(c)
    this.keyAt = performance.now()
  }
  private keyColorNow(): Float32Array {
    const t = Math.min(1, (performance.now() - this.keyAt) / 2000)
    const e = t * t * (3 - 2 * t)
    for (let i = 0; i < 9; i++) this.keyCur[i] = this.keyFrom[i] + (this.keyTo[i] - this.keyFrom[i]) * e
    return this.keyCur
  }

  /** 拍・音で動かす値（音のときは smooth 秒でなめらかにする、V-4） */
  private modState = new Map<string, { v: number; at: number }>()
  private modded(key: string, m: { mod: ParamMod; min: number; max: number }, base: number, u: Omit<ShaderUniforms, 'width' | 'height'>): number {
    if (m.mod.kind !== 'audio') return modValue(m.mod, base, u.beatTime, m.min, m.max)
    const target = modValue(m.mod, base, u.beatTime, m.min, m.max, { bass: u.bass, mid: u.mid, high: u.high, level: u.level, energy: u.energy, beat: u.beat })
    const now = performance.now()
    const s = this.modState.get(key)
    if (!s || m.mod.smooth <= 0) {
      this.modState.set(key, { v: target, at: now })
      if (this.modState.size > 256) this.modState.clear()
      return target
    }
    const dt = Math.min(0.25, (now - s.at) / 1000)
    // 上がるときは速く、下がるときは smooth 秒で（拍の頭を逃さない）
    const tau = target > s.v ? m.mod.smooth * 0.25 : m.mod.smooth
    s.v += (target - s.v) * (1 - Math.exp(-dt / Math.max(1e-3, tau)))
    s.at = now
    return s.v
  }

  dispose(): void {
    const gl = this.gl
    if (this.current) this.free(this.current)
    if (this.previous) this.free(this.previous)
    this.previous = null
    if (this.spectrumTex) gl.deleteTexture(this.spectrumTex)
    if (this.copy) gl.deleteProgram(this.copy.program)
    if (this.trans) gl.deleteProgram(this.trans.program)
    this.freeFeedback(this.transFb)
    this.stage?.dispose()
    this.stage = null
    if (this.vs) gl.deleteShader(this.vs)
    if (this.vao) gl.deleteVertexArray(this.vao)
    this.current = null
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }

  private setup(): void {
    const gl = this.gl
    this.vao = gl.createVertexArray()
    const vs = gl.createShader(gl.VERTEX_SHADER)!
    gl.shaderSource(vs, VERTEX)
    gl.compileShader(vs)
    if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) {
      throw new Error('頂点シェーダーのコンパイルに失敗: ' + gl.getShaderInfoLog(vs))
    }
    this.vs = vs
    this.halfFloat = !!gl.getExtension('EXT_color_buffer_float')
    // スペクトラムの絵（512×2、1チャンネル）
    const st = gl.createTexture()!
    gl.activeTexture(gl.TEXTURE0 + UNIT_SPECTRUM)
    gl.bindTexture(gl.TEXTURE_2D, st)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, SPECTRUM_BINS, 2, 0, gl.RED, gl.UNSIGNED_BYTE, this.spectrumData)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    this.spectrumTex = st
    // 前のフレームを画面に写すシェーダー
    const fs = gl.createShader(gl.FRAGMENT_SHADER)!
    gl.shaderSource(fs, COPY)
    gl.compileShader(fs)
    const cp = gl.createProgram()!
    gl.attachShader(cp, vs)
    gl.attachShader(cp, fs)
    gl.linkProgram(cp)
    gl.deleteShader(fs)
    this.stage = new LayerStage(gl, this.vao)
    this.copy = gl.getProgramParameter(cp, gl.LINK_STATUS)
      ? { program: cp, src: gl.getUniformLocation(cp, 'u_src'), res: gl.getUniformLocation(cp, 'u_resolution') }
      : null
    // 切り替え方（V-7）のシェーダー。作れなければクロスフェードで代わりにする
    const tfs = gl.createShader(gl.FRAGMENT_SHADER)!
    gl.shaderSource(tfs, TRANSITION)
    gl.compileShader(tfs)
    const tp = gl.createProgram()!
    gl.attachShader(tp, vs)
    gl.attachShader(tp, tfs)
    gl.linkProgram(tp)
    gl.deleteShader(tfs)
    if (gl.getProgramParameter(tp, gl.LINK_STATUS)) {
      const L = (n: string): WebGLUniformLocation | null => gl.getUniformLocation(tp, n)
      this.trans = { program: tp, u: { a: L('u_a'), b: L('u_b'), res: L('u_resolution'), p: L('u_p'), mode: L('u_mode'), seed: L('u_seed') } }
    } else {
      console.warn('[renderer] 切り替えのシェーダーを作れませんでした', gl.getProgramInfoLog(tp))
      gl.deleteProgram(tp)
      this.trans = null
    }
  }
}

/** 解析値と拍から uniform を組み立てる */
export function makeUniforms(
  time: number,
  a: { bass: number; mid: number; high: number; level: number; energy?: number; spectrum?: Uint8Array },
  b: BeatValues = NO_BEAT,
  hue = 0,
): Omit<ShaderUniforms, 'width' | 'height'> {
  return {
    time,
    bass: a.bass,
    mid: a.mid,
    high: a.high,
    level: a.level,
    beat: b.beat,
    beatPhase: b.beatPhase,
    bpm: b.bpm,
    energy: a.energy ?? a.level,
    hue,
    beatTime: b.beatCount + b.beatPhase,
    barTime: (b.beatCount + b.beatPhase) / Math.max(1, b.beatsPerBar),
    beatsPerBar: b.beatsPerBar,
    spectrum: a.spectrum,
  }
}
