import { describe, expect, it } from 'vitest'
import { buildFragmentSource, formatGlslErrors, parseGlslLog } from '../src/shared/shader'

describe('buildFragmentSource', () => {
  it('main 形式には宣言を前に付け、#line 1 で行番号を合わせる', () => {
    const out = buildFragmentSource('void main(){ fragColor = vec4(u_bass); }')
    expect(out.startsWith('#version 300 es')).toBe(true)
    expect(out).toContain('uniform float u_bass;')
    expect(out).toMatch(/#line 1\nvoid main\(\)/)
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
