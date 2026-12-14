import { describe, expect, it } from 'vitest'
import { adaptCommonGlsl, buildFragmentSource, formatGlslErrors, parseGlslLog, usesPrevFrame } from '../src/shared/shader'

describe('buildFragmentSource', () => {
  it('main 形式には宣言を前に付け、#line 1 で行番号を合わせる', () => {
    const out = buildFragmentSource('void main(){ fragColor = vec4(u_bass); }')
    expect(out.startsWith('#version 300 es')).toBe(true)
    expect(out).toContain('uniform float u_bass;')
    expect(out).toMatch(/#line 1 0\nvoid main\(\)/)
    expect(out).not.toContain('mainImage(c')
  })

  it('mainImage 形式には main を足す', () => {
    const out = buildFragmentSource(
      'void mainImage(out vec4 c, in vec2 p){ c = vec4(p / iResolution.xy, 0.0, 1.0); }',
    )
    expect(out).toContain('mainImage(c, gl_FragCoord.xy);')
    expect(out).toContain('#define iResolution')
  })

  it('#version を書いたファイルはそのまま', () => {
    const src = '#version 300 es\nprecision highp float;\nout vec4 o;\nvoid main(){o=vec4(1);}'
    expect(buildFragmentSource(src)).toBe(src)
  })
})

describe('parseGlslLog', () => {
  it('行番号とメッセージを取り出す', () => {
    const log = "ERROR: 0:3: 'foo' : undeclared identifier\nERROR: 0:3: '' : compilation terminated\n\u0000"
    const errs = parseGlslLog(log)
    expect(errs).toEqual([
      { line: 3, message: "'foo' : undeclared identifier" },
      { line: 3, message: "'' : compilation terminated" },
    ])
    expect(formatGlslErrors(errs)).toBe("L3: 'foo' : undeclared identifier\nL3: '' : compilation terminated")
  })

  it('行番号のないログもそのまま残す', () => {
    expect(parseGlslLog('link failed')).toEqual([{ line: null, message: 'link failed' }])
  })
})

describe('adaptCommonGlsl（ネットの例の互換）', () => {
  it('The Book of Shaders 風：自分の uniform の宣言を消し、gl_FragColor を置き換える（行の数はそのまま）', () => {
    const src = [
      '#ifdef GL_ES',
      'precision mediump float;',
      '#endif',
      'uniform vec2 u_resolution;',
      'uniform float u_time; // 時間',
      'uniform vec2 u_mouse;',
      'uniform float u_rings;',
      'void main() {',
      '  vec2 st = gl_FragCoord.xy / u_resolution;',
      '  gl_FragColor = texture2D(u_prev, st) + vec4(st, abs(sin(u_time)), 1.0);',
      '}',
    ].join('\n')
    const out = adaptCommonGlsl(src)
    expect(out.split('\n').length).toBe(src.split('\n').length)
    expect(out).not.toMatch(/uniform vec2 u_resolution/)
    expect(out).not.toMatch(/uniform float u_time/)
    expect(out).toContain('uniform float u_rings;')
    expect(out).toContain('  fragColor = texture(u_prev, st)')
    expect(out).toContain('precision mediump float;')
  })
  it('glslsandbox 風：time / resolution / mouse / backbuffer をアプリの値につなぐ', () => {
    const out = adaptCommonGlsl('uniform float time;\nuniform vec2 mouse;\nuniform vec2 resolution;\nuniform sampler2D backbuffer;\nvarying vec2 surfacePosition;')
    expect(out).toBe('#define time u_time\n#define mouse (u_mouse / u_resolution)\n#define resolution u_resolution\n#define backbuffer u_prev\nin vec2 surfacePosition;')
    expect(usesPrevFrame('uniform sampler2D backbuffer;')).toBe(true)
  })
  it('宣言されていなければ、ふつうの変数名の time は置き換えない', () => {
    const src = 'void main(){ float time = 1.0; fragColor = vec4(time); }'
    expect(adaptCommonGlsl(src)).toBe(src)
  })
  it('自分で書いた out vec4 はアプリの fragColor につなぐ', () => {
    expect(adaptCommonGlsl('out vec4 outColor;\nvoid main(){ outColor = vec4(1.0); }')).toBe('#define outColor fragColor\nvoid main(){ outColor = vec4(1.0); }')
    expect(adaptCommonGlsl('out vec4 fragColor;')).toBe('')
  })
  it('Shadertoy の名前を uniform で宣言していても消す', () => {
    expect(adaptCommonGlsl('uniform vec3 iResolution;\nuniform float iTime;')).toBe('\n')
  })
})

describe('レイヤーの画像（L-4）', () => {
  it('u_tex0〜3 を宣言し、Shadertoy の iChannel2・3 につなぐ', () => {
    const src = buildFragmentSource('void mainImage(out vec4 c, in vec2 p){ c = texture(iChannel2, p) + texture(u_tex3, p); }')
    expect(src).toContain('uniform sampler2D u_tex0;')
    expect(src).toContain('uniform sampler2D u_tex3;')
    expect(src).toContain('#define iChannel2 u_tex0')
    expect(src).toContain('#define iChannel3 u_tex1')
  })
  it('自分で宣言した u_tex0 は消す（2重の宣言にしない）', () => {
    const src = buildFragmentSource('uniform sampler2D u_tex0;\nvoid main(){ fragColor = texture(u_tex0, vec2(0.5)); }')
    expect(src.match(/uniform sampler2D u_tex0;/g)?.length).toBe(1)
  })
})
