import { NO_BEAT, type BeatValues } from '@shared/beatClock'
import {
  buildFragmentSource,
  formatGlslErrors,
  parseGlslLog,
  type ShaderUniforms,
} from '@shared/shader'

const VERTEX = `#version 300 es
void main() {
  // 画面全体を覆う大きな三角形（頂点バッファなし）
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`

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
] as const
type UniformKey = (typeof UNIFORM_KEYS)[number]

/** シェーダーのパラメータの値（F-18）。float は数、color は [r,g,b]、bool は真偽 */
export type ParamValues = Record<string, number | number[] | boolean>

interface Program {
  id: string
  source: string
  program: WebGLProgram
  loc: Record<UniformKey, WebGLUniformLocation | null>
  params: ParamValues
  /** パラメータの uniform の場所（名前 → 場所。シェーダーに無ければ null） */
  paramLoc: Map<string, WebGLUniformLocation | null>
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
  private fade: { start: number; dur: number } | null = null
  /** コンテキストが失われたとき、作り直すために覚えておく */
  private wanted: { id: string; source: string; params: ParamValues } | null = null
  private lost = false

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
        this.setup()
        this.previous = null
        this.fade = null
        if (this.wanted) this.setShader(this.wanted.id, this.wanted.source, 0, this.wanted.params)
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
  setShader(id: string, source: string, fadeSec = 0, params: ParamValues = {}): CompileResult {
    if (this.current && this.current.id === id && this.current.source === source) {
      this.setParams(params)
      return { ok: true }
    }
    if (this.lost) {
      this.wanted = { id, source, params }
      return { ok: true }
    }
    const gl = this.gl
    const fs = gl.createShader(gl.FRAGMENT_SHADER)!
    gl.shaderSource(fs, buildFragmentSource(source))
    gl.compileShader(fs)
    if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(fs) ?? 'コンパイルに失敗しました'
      gl.deleteShader(fs)
      return { ok: false, error: formatGlslErrors(parseGlslLog(log)) }
    }
    const program = gl.createProgram()!
    gl.attachShader(program, this.vs!)
    gl.attachShader(program, fs)
    gl.linkProgram(program)
    gl.deleteShader(fs)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? 'リンクに失敗しました'
      gl.deleteProgram(program)
      return { ok: false, error: formatGlslErrors(parseGlslLog(log)) }
    }
    const loc = {} as Program['loc']
    for (const k of UNIFORM_KEYS) loc[k] = gl.getUniformLocation(program, k)
    // フェード中にまた切り替えたら、抜けていく途中のものは捨てる
    if (this.previous) gl.deleteProgram(this.previous.program)
    this.previous = null
    this.fade = null
    if (this.current) {
      // 同じシェーダーの保存し直し（ホットリロード）はフェードしない
      if (fadeSec > 0 && this.current.id !== id) {
        this.previous = this.current
        this.fade = { start: performance.now(), dur: fadeSec * 1000 }
      } else gl.deleteProgram(this.current.program)
    }
    this.current = { id, source, program, loc, params: { ...params }, paramLoc: new Map() }
    this.wanted = { id, source, params }
    return { ok: true }
  }

  /** 今のシェーダーのパラメータの値を変える */
  setParams(params: ParamValues): void {
    if (this.current) this.current.params = { ...params }
    if (this.wanted) this.wanted.params = { ...params }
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

  render(u: Omit<ShaderUniforms, 'width' | 'height'>): void {
    if (this.lost) return
    this.timeDelta = this.lastTime === null ? 0 : Math.max(0, u.time - this.lastTime)
    this.lastTime = u.time
    const d = new Date()
    this.date = [d.getFullYear(), d.getMonth(), d.getDate(), d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + d.getMilliseconds() / 1000]
    this.frameNo++
    const gl = this.gl
    const w = this.canvas.width
    const h = this.canvas.height
    gl.viewport(0, 0, w, h)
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
        gl.deleteProgram(this.previous.program)
        this.previous = null
        this.fade = null
      }
    }
    if (this.previous && t < 1) {
      this.draw(this.previous, u, w, h)
      gl.enable(gl.BLEND)
      gl.blendColor(0, 0, 0, t * t * (3 - 2 * t))
      gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA)
      this.draw(this.current, u, w, h)
      gl.disable(gl.BLEND)
      return
    }
    this.draw(this.current, u, w, h)
  }

  private draw(p: Program, u: Omit<ShaderUniforms, 'width' | 'height'>, w: number, h: number): void {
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
    for (const [name, v] of Object.entries(p.params)) {
      let l = p.paramLoc.get(name)
      if (l === undefined) {
        l = gl.getUniformLocation(program, name)
        p.paramLoc.set(name, l)
      }
      if (!l) continue
      if (typeof v === 'boolean') gl.uniform1f(l, v ? 1 : 0)
      else if (typeof v === 'number') gl.uniform1f(l, v)
      else if (v.length === 3) gl.uniform3f(l, v[0], v[1], v[2])
      else if (v.length === 4) gl.uniform4f(l, v[0], v[1], v[2], v[3])
      else if (v.length === 2) gl.uniform2f(l, v[0], v[1])
    }
    gl.bindVertexArray(this.vao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  dispose(): void {
    const gl = this.gl
    if (this.current) gl.deleteProgram(this.current.program)
    if (this.previous) gl.deleteProgram(this.previous.program)
    this.previous = null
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
  }
}

/** 解析値と拍から uniform を組み立てる */
export function makeUniforms(
  time: number,
  a: { bass: number; mid: number; high: number; level: number; energy?: number },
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
  }
}
