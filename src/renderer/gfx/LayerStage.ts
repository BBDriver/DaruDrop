// シェーダーの上にレイヤーを重ね、最後に全体の仕上げ（V-5）をかけて画面へ出す（GL の部分）。
// シェーダーは画面の外の絵（scene）に描いてもらい、そこへレイヤーを重ねてから、仕上げを通して画面に写す
import type { LayerComposite, LayerItem } from './LayerScene'

const VS_QUAD = `#version 300 es
uniform vec2 u_center;
uniform vec2 u_size;
uniform float u_rot;
uniform float u_aspect;
out vec2 v_uv;
void main() {
  vec2 c = vec2(float(gl_VertexID & 1), float((gl_VertexID >> 1) & 1));
  v_uv = c;
  vec2 p = (c - 0.5) * u_size;
  float s = sin(u_rot), k = cos(u_rot);
  // 回転は画面の縦横比を戻してから（つぶれないように）
  p.x *= u_aspect;
  p = vec2(k * p.x - s * p.y, s * p.x + k * p.y);
  p.x /= u_aspect;
  gl_Position = vec4(u_center + p, 0.0, 1.0);
}
`

const FS_LAYER = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform float u_op;
out vec4 o;
void main() { o = texture(u_tex, v_uv) * u_op; }
`

const VS_FULL = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`

/** 全体の仕上げ：グリッチ（帯ごとのずれ）→ RGB のずれ → 反転 → 点滅 → フラッシュ */
const FS_POST = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_resolution;
uniform float u_time;
uniform float u_flash;
uniform float u_rgb;
uniform float u_glitch;
uniform float u_invert;
uniform float u_strobe;
out vec4 o;
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  if (u_glitch > 0.001) {
    float t = floor(u_time * 14.0);
    float band = floor(uv.y * 28.0);
    float h = h21(vec2(band, t));
    if (h > 0.68) uv.x += (h21(vec2(band, t + 7.0)) - 0.5) * 0.22 * u_glitch;
  }
  vec3 c;
  if (u_rgb > 0.001) {
    float s = 0.002 + 0.02 * u_rgb;
    c = vec3(texture(u_src, uv + vec2(s, 0.0)).r, texture(u_src, uv).g, texture(u_src, uv - vec2(s, 0.0)).b);
  } else c = texture(u_src, uv).rgb;
  c = mix(c, 1.0 - c, u_invert);
  c = mix(c, vec3(step(0.35, dot(c, vec3(0.333)))), u_strobe);
  c += u_flash;
  o = vec4(c, 1.0);
}
`

/** レイヤーや仕上げで使うテクスチャの番号（シェーダーが使う 0〜5 とぶつけない） */
export const UNIT_STAGE = 6

interface Prog {
  program: WebGLProgram
  loc: Record<string, WebGLUniformLocation | null>
}

export class LayerStage {
  private quad: Prog | null = null
  private post: Prog | null = null
  private sceneTex: WebGLTexture | null = null
  private sceneFbo: WebGLFramebuffer | null = null
  private w = 0
  private h = 0
  private textures = new Map<string, { tex: WebGLTexture; version: number; w: number; h: number }>()

  constructor(private readonly gl: WebGL2RenderingContext, private readonly vao: WebGLVertexArrayObject | null) {
    this.quad = this.link(VS_QUAD, FS_LAYER, ['u_center', 'u_size', 'u_rot', 'u_aspect', 'u_tex', 'u_op'])
    this.post = this.link(VS_FULL, FS_POST, ['u_src', 'u_resolution', 'u_time', 'u_flash', 'u_rgb', 'u_glitch', 'u_invert', 'u_strobe'])
  }

  get ok(): boolean {
    return !!this.quad && !!this.post
  }

  /** シェーダーを描く先（画面の外の絵）。大きさが変わったら作り直す */
  target(w: number, h: number): WebGLFramebuffer | null {
    if (this.sceneFbo && this.w === w && this.h === h) return this.sceneFbo
    const gl = this.gl
    this.freeScene()
    const t = gl.createTexture()!
    gl.activeTexture(gl.TEXTURE0 + UNIT_STAGE)
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    setLinear(gl)
    const f = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, f)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0)
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    if (!ok) {
      gl.deleteFramebuffer(f)
      gl.deleteTexture(t)
      return null
    }
    this.sceneTex = t
    this.sceneFbo = f
    this.w = w
    this.h = h
    return f
  }

  /** 素材のテクスチャ（無ければ作り、中身が変わっていたら上げ直す） */
  texture(item: LayerItem): WebGLTexture {
    const gl = this.gl
    let e = this.textures.get(item.key)
    if (!e) {
      e = { tex: gl.createTexture()!, version: -1, w: 0, h: 0 }
      this.textures.set(item.key, e)
    }
    if (e.version !== item.version) {
      gl.activeTexture(gl.TEXTURE0 + UNIT_STAGE)
      gl.bindTexture(gl.TEXTURE_2D, e.tex)
      // 画像（ImageBitmap）は読むときに向きと透明度をそろえてある。文字の canvas はここでそろえる
      const fromCanvas = !(typeof ImageBitmap !== 'undefined' && item.source instanceof ImageBitmap)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, fromCanvas)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, fromCanvas)
      // 大きさが同じなら作り直さず中身だけ書き換える（動画は毎フレーム来るので、作り直すと重くメモリも荒れる）
      if (e.w === item.width && e.h === item.height) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, item.source)
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, item.source)
        setLinear(gl)
        e.w = item.width
        e.h = item.height
      }
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
      e.version = item.version
    }
    return e.tex
  }

  /** 使わなくなったテクスチャを捨てる */
  prune(keys: Set<string>): void {
    for (const [k, e] of this.textures) {
      if (!keys.has(k)) {
        this.gl.deleteTexture(e.tex)
        this.textures.delete(k)
      }
    }
  }

  /** scene（シェーダーを描いた絵）にレイヤーを重ね、仕上げを通して画面へ写す */
  composite(c: LayerComposite, timeSec: number): void {
    const gl = this.gl
    const { w, h } = this
    if (!this.quad || !this.post || !this.sceneFbo) return
    gl.bindVertexArray(this.vao)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo)
    gl.viewport(0, 0, w, h)
    gl.useProgram(this.quad.program)
    gl.uniform1f(this.quad.loc.u_aspect, w / h)
    gl.uniform1i(this.quad.loc.u_tex, UNIT_STAGE)
    gl.enable(gl.BLEND)
    for (const it of c.items) {
      if (!it.draw) continue
      const f = it.frame
      const aspect = it.width / Math.max(1, it.height)
      const sh = f.scale * 2
      const sw = (sh * aspect) / (w / h)
      const cx = it.alignLeft ? f.x + sw / 2 : f.x
      gl.uniform2f(this.quad.loc.u_center, cx, f.y)
      gl.uniform2f(this.quad.loc.u_size, sw, sh)
      gl.uniform1f(this.quad.loc.u_rot, f.rot)
      gl.uniform1f(this.quad.loc.u_op, f.opacity)
      switch (it.blend) {
        case 'add':
          gl.blendFunc(gl.ONE, gl.ONE)
          break
        case 'screen':
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR)
          break
        case 'multiply':
          gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA)
          break
        default:
          gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
      }
      gl.activeTexture(gl.TEXTURE0 + UNIT_STAGE)
      gl.bindTexture(gl.TEXTURE_2D, this.texture(it))
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
    }
    gl.disable(gl.BLEND)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, w, h)
    const p = this.post
    gl.useProgram(p.program)
    gl.activeTexture(gl.TEXTURE0 + UNIT_STAGE)
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex)
    gl.uniform1i(p.loc.u_src, UNIT_STAGE)
    gl.uniform2f(p.loc.u_resolution, w, h)
    gl.uniform1f(p.loc.u_time, timeSec)
    gl.uniform1f(p.loc.u_flash, c.fx.flash)
    gl.uniform1f(p.loc.u_rgb, c.fx.rgb)
    gl.uniform1f(p.loc.u_glitch, c.fx.glitch)
    gl.uniform1f(p.loc.u_invert, c.fx.invert)
    gl.uniform1f(p.loc.u_strobe, c.fx.strobe)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  dispose(): void {
    const gl = this.gl
    this.freeScene()
    for (const e of this.textures.values()) gl.deleteTexture(e.tex)
    this.textures.clear()
    if (this.quad) gl.deleteProgram(this.quad.program)
    if (this.post) gl.deleteProgram(this.post.program)
    this.quad = this.post = null
  }

  private freeScene(): void {
    const gl = this.gl
    if (this.sceneFbo) gl.deleteFramebuffer(this.sceneFbo)
    if (this.sceneTex) gl.deleteTexture(this.sceneTex)
    this.sceneFbo = this.sceneTex = null
    this.w = this.h = 0
  }

  private link(vsSrc: string, fsSrc: string, names: string[]): Prog | null {
    const gl = this.gl
    const mk = (type: number, src: string): WebGLShader | null => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.error('[layers] シェーダーのコンパイルに失敗', gl.getShaderInfoLog(s))
        gl.deleteShader(s)
        return null
      }
      return s
    }
    const vs = mk(gl.VERTEX_SHADER, vsSrc)
    const fs = mk(gl.FRAGMENT_SHADER, fsSrc)
    if (!vs || !fs) return null
    const program = gl.createProgram()!
    gl.attachShader(program, vs)
    gl.attachShader(program, fs)
    gl.linkProgram(program)
    gl.deleteShader(vs)
    gl.deleteShader(fs)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      console.error('[layers] リンクに失敗', gl.getProgramInfoLog(program))
      gl.deleteProgram(program)
      return null
    }
    const loc: Record<string, WebGLUniformLocation | null> = {}
    for (const n of names) loc[n] = gl.getUniformLocation(program, n)
    return { program, loc }
  }
}

function setLinear(gl: WebGL2RenderingContext): void {
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
}
