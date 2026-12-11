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
] as const
type UniformKey = (typeof UNIFORM_KEYS)[number]

interface Program {
  id: string
  source: string
  program: WebGLProgram
  loc: Record<UniformKey, WebGLUniformLocation | null>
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
  /** コンテキストが失われたとき、作り直すために覚えておく */
  private wanted: { id: string; source: string } | null = null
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
        if (this.wanted) this.setShader(this.wanted.id, this.wanted.source)
        this.onContextRestored?.()
      })
    }
  }

  get currentId(): string | null {
    return this.current?.id ?? null
  }

  /** シェーダーを差し替える。失敗したら前のものを残してエラーを返す */
  setShader(id: string, source: string): CompileResult {
    if (this.current && this.current.id === id && this.current.source === source) return { ok: true }
    if (this.lost) {
      this.wanted = { id, source }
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
    if (this.current) gl.deleteProgram(this.current.program)
    this.current = { id, source, program, loc }
    this.wanted = { id, source }
    return { ok: true }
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

  render(u: Omit<ShaderUniforms, 'width' | 'height'>): void {
    if (this.lost) return
    const gl = this.gl
    const w = this.canvas.width
    const h = this.canvas.height
    gl.viewport(0, 0, w, h)
    if (!this.current) {
      gl.clearColor(0, 0, 0, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      return
    }
    const { program, loc } = this.current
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
    gl.bindVertexArray(this.vao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  dispose(): void {
    const gl = this.gl
    if (this.current) gl.deleteProgram(this.current.program)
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
  a: { bass: number; mid: number; high: number; level: number },
  b: BeatValues = NO_BEAT,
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
    energy: a.level,
  }
}
