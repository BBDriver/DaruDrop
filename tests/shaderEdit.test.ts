import { describe, expect, it } from 'vitest'
import { parseFormattedErrors, addUniformDecl, isValidUniformName, parseStamp, sanitizeParams, toShaderName, versionStamp } from '../src/shared/shaderEdit'

describe('shaderEdit（GLSL エディタ）', () => {
  it('版の時刻は文字列にして戻せる', () => {
    const d = new Date(2026, 11, 14, 15, 30, 12, 7)
    expect(versionStamp(d)).toBe('20261214-153012-007')
    expect(parseStamp(versionStamp(d))?.getTime()).toBe(d.getTime())
    expect(parseStamp('../x')).toBeNull()
  })
  it('新しいシェーダーの名前はファイル名にしてよい形に寄せる', () => {
    expect(toShaderName('My Rings 2')).toBe('my-rings-2')
    expect(toShaderName('  ../evil  ')).toBe('evil')
    expect(toShaderName('日本語')).toBeNull()
    expect(toShaderName('')).toBeNull()
  })
  it('uniform の名前', () => {
    expect(isValidUniformName('u_glow')).toBe(true)
    expect(isValidUniformName('2x')).toBe(false)
    expect(isValidUniformName('gl_x')).toBe(false)
  })
  it('uniform の宣言を main の前に書き足す（あれば何もしない）', () => {
    const src = '// a\nvoid main() {\n}\n'
    const out = addUniformDecl(src, { name: 'glow', type: 'float' })
    expect(out).toBe('// a\nuniform float glow;\nvoid main() {\n}\n')
    expect(addUniformDecl(out, { name: 'glow', type: 'float' })).toBe(out)
    expect(addUniformDecl('void mainImage(out vec4 c, in vec2 p){}', { name: 'tint', type: 'color' })).toBe('uniform vec3 tint;\nvoid mainImage(out vec4 c, in vec2 p){}')
    expect(addUniformDecl('float x;', { name: 'k', type: 'float' })).toBe('uniform float k;\nfloat x;')
  })
  it('パラメータの値を確かめる', () => {
    expect(
      sanitizeParams([
        { name: 'a', type: 'float', min: 0, max: 2, default: 5 },
        { name: 'a', type: 'float' },
        { name: 'bad name', type: 'float' },
        { name: 'c', type: 'color', default: [2, 0.5, -1] },
        { name: 'b', type: 'bool', default: true },
        { name: 'x', type: 'vec9' },
      ]),
    ).toEqual([
      { name: 'a', type: 'float', min: 0, max: 2, default: 2 },
      { name: 'c', type: 'color', default: [1, 0.5, 0] },
      { name: 'b', type: 'bool', default: true },
    ])
    expect(sanitizeParams('x')).toBeNull()
  })
  it('エラーの文字を行とメッセージに分け直す', () => {
    expect(parseFormattedErrors("L3: 'x' : syntax error\nリンクに失敗")).toEqual([
      { line: 3, message: "'x' : syntax error", pass: 'image' },
      { line: null, message: 'リンクに失敗', pass: 'image' },
    ])
  })
})
