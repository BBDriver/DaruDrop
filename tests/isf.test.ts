import { describe, expect, it } from 'vitest'
import { isfAudioNames, isfCode, isfMeta, isfParams, isIsf, parseIsf } from '../src/shared/isf'
import { usedInputs } from '../src/shared/shaderInfo'

const SINGLE = `/*{
  "DESCRIPTION": "テスト",
  "CATEGORIES": ["Generator", "Audio"],
  "INPUTS": [
    { "NAME": "speed", "TYPE": "float", "MIN": 0.0, "MAX": 4.0, "DEFAULT": 1.5 },
    { "NAME": "tint", "TYPE": "color", "DEFAULT": [1.0, 0.5, 0.25, 1.0] },
    { "NAME": "invert", "TYPE": "bool", "DEFAULT": true },
    { "NAME": "mode", "TYPE": "long", "VALUES": [0, 1, 2], "LABELS": ["a", "b", "c"], "DEFAULT": 1 },
    { "NAME": "center", "TYPE": "point2D", "DEFAULT": [0.5, 0.5], "MIN": [0, 0], "MAX": [1, 1] },
    { "NAME": "fft", "TYPE": "audioFFT" },
    { "NAME": "inputImage", "TYPE": "image" },
    { "NAME": "bad name", "TYPE": "float" }
  ]
}*/
void main() {
  gl_FragColor = tint * IMG_NORM_PIXEL(fft, vec2(isf_FragNormCoord.x, 0.0)).r;
}
`

const MULTI = `/*{
  "ISFVSN": "2",
  "INPUTS": [{ "NAME": "decay", "TYPE": "float", "DEFAULT": 0.9 }],
  "PASSES": [
    { "TARGET": "trail", "PERSISTENT": true },
    {}
  ]
}*/
void main() {
  if (PASSINDEX == 0) gl_FragColor = IMG_THIS_NORM_PIXEL(trail) * decay;
  else gl_FragColor = IMG_THIS_NORM_PIXEL(trail);
}
`

describe('ISF の頭を読む', () => {
  it('ISF らしい JSON があれば読む', () => {
    expect(isIsf(SINGLE)).toBe(true)
    expect(isIsf(MULTI)).toBe(true)
  })

  it('ふつうのコメント・ふつうのシェーダーは ISF ではない', () => {
    expect(isIsf('/* ただのコメント */\nvoid main(){}')).toBe(false)
    expect(isIsf('/*{ "name": "x" }*/\nvoid main(){}')).toBe(false)
    expect(isIsf('void main(){}')).toBe(false)
    expect(isIsf('/*{ 壊れた JSON }*/')).toBe(false)
  })

  it('タグと説明', () => {
    expect(isfMeta(parseIsf(SINGLE)!.header)).toEqual({ tags: ['Generator', 'Audio'], description: 'テスト' })
  })
})

describe('INPUTS をパラメータにする', () => {
  const ps = isfParams(parseIsf(SINGLE)!.header)

  it('float・color・bool・long・point2D', () => {
    expect(ps).toEqual([
      { name: 'speed', type: 'float', min: 0, max: 4, default: 1.5 },
      { name: 'tint', type: 'color', default: [1, 0.5, 0.25] },
      { name: 'invert', type: 'bool', default: true },
      { name: 'mode', type: 'float', min: 0, max: 2, default: 1 },
      { name: 'center_x', type: 'float', min: 0, max: 1, default: 0.5 },
      { name: 'center_y', type: 'float', min: 0, max: 1, default: 0.5 },
    ])
  })

  it('MIN・MAX が無い float は 0〜1', () => {
    expect(isfParams(parseIsf(MULTI)!.header)).toEqual([{ name: 'decay', type: 'float', min: 0, max: 1, default: 0.9 }])
  })
})

describe('描く形にする', () => {
  it('1 パス：頭の JSON を空行にして、行番号を変えない', () => {
    const c = isfCode(SINGLE)!
    expect(c.buffers).toBeUndefined()
    const lines = c.image.split('\n')
    expect(lines[0]).toBe('#define PASSINDEX 0')
    // 元のファイルで gl_FragColor がある行と同じ行
    const orig = SINGLE.split('\n').findIndex((l) => l.includes('gl_FragColor'))
    expect(lines[orig]).toContain('gl_FragColor')
    expect(lines.length).toBe(SINGLE.split('\n').length)
  })

  it('1 パス：パラメータの宣言と、型の違う入力のつなぎ', () => {
    const common = isfCode(SINGLE)!.common!
    expect(common).toContain('uniform float speed;')
    expect(common).toContain('uniform vec3 tint;\n#define tint vec4(tint, 1.0)')
    expect(common).toContain('uniform bool invert;')
    expect(common).toContain('#define mode int(mode + 0.5)')
    expect(common).toContain('#define center vec2(center_x, center_y)')
    // 音はスペクトラムの段、画像はレイヤーの 1 枚目
    expect(common).toContain('vec4 _isfN_fft(vec2 c) { return texture(u_spectrum, vec2(c.x, 0.25)); }')
    expect(common).toContain('#define inputImage u_tex0')
    // 変な名前は使わない
    expect(common).not.toContain('bad name')
  })

  it('複数のパス：最後が Image、前が Buffer A。TARGET は iChannel0 から読む', () => {
    const c = isfCode(MULTI)!
    expect(Object.keys(c.buffers!)).toEqual(['bufferA'])
    expect(c.buffers!.bufferA!.split('\n')[0]).toBe('#define PASSINDEX 0')
    expect(c.image.split('\n')[0]).toBe('#define PASSINDEX 1')
    expect(c.channels).toEqual({ image: ['bufferA', 'none', 'none', 'none'], bufferA: ['bufferA', 'none', 'none', 'none'] })
    expect(c.common).toContain('#define trail iChannel0')
  })

  it('頭の JSON が1行だけでも、続きと同じ行にならない', () => {
    const c = isfCode('/*{ "INPUTS": [] }*/ void main() { gl_FragColor = vec4(1.0); }')!
    expect(c.image.split('\n')[0]).toBe('#define PASSINDEX 0')
    expect(c.image.split('\n')[1]).toContain('void main()')
  })

  it('音の入力を使っていれば、スペクトラムを使っているとみなす', () => {
    expect(isfAudioNames(SINGLE)).toEqual(['fft'])
    expect(usedInputs(SINGLE)).toContain('u_spectrum')
    expect(usedInputs(MULTI)).not.toContain('u_spectrum')
  })

  it('ISF でなければ null', () => {
    expect(isfCode('void main(){}')).toBeNull()
  })
})
