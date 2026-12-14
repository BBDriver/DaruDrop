import { describe, expect, it } from 'vitest'
import { buildFragmentSource, formatGlslErrors, parseGlslLog, usesPrevFrame } from '../src/shared/shader'
import { parseFormattedErrors, sanitizeParams } from '../src/shared/shaderEdit'
import { type ShaderCode, channelsFor, codeKey, isMultiPass, parseChannelMap, passFileName, passOfFile } from '../src/shared/passes'
import { modValue, sanitizeMod } from '../src/shared/paramMod'
import { AutoScaler, effectiveScale } from '../src/shared/renderScale'
import { fillGaps, fillTargets } from '../src/shared/timeline'
import { parseShaderMeta } from '../src/main/shaders/shaderLibrary'

describe('G-2 複数のパス', () => {
  it('パスのファイル名を読み分ける', () => {
    expect(passOfFile('trails.bufferA.frag')).toEqual({ base: 'trails', pass: 'bufferA' })
    expect(passOfFile('My.Trails.BUFFERD.glsl')).toEqual({ base: 'My.Trails', pass: 'bufferD' })
    expect(passOfFile('trails.common.frag')).toEqual({ base: 'trails', pass: 'common' })
    expect(passOfFile('trails.frag')).toBeNull()
    expect(passOfFile('trails.buffere.frag')).toBeNull()
    expect(passFileName('trails', 'bufferB')).toBe('trails.bufferB.frag')
    expect(passFileName('trails', 'image')).toBe('trails.frag')
  })

  it('iChannel は書かなければ今までどおり。無いバッファは黒にする', () => {
    expect(channelsFor({ image: 'x' }, 'image')).toEqual(['audio', 'prev', 'tex0', 'tex1'])
    const code: ShaderCode = { image: 'x', buffers: { bufferA: 'a' }, channels: { image: ['bufferA', 'bufferB'] } }
    expect(channelsFor(code, 'image')).toEqual(['bufferA', 'none', 'tex0', 'tex1'])
    expect(isMultiPass(code)).toBe(true)
    expect(isMultiPass({ image: 'x', buffers: {} })).toBe(false)
  })

  it('JSON の passes は知らないものを黒にして読む', () => {
    expect(parseChannelMap({ image: ['bufferA', 'what', 'audio'], bufferA: ['prev'], foo: ['audio'] })).toEqual({ image: ['bufferA', 'none', 'audio'], bufferA: ['prev'] })
    expect(parseChannelMap([])).toBeUndefined()
    expect(parseChannelMap({})).toBeUndefined()
  })

  it('Common を頭に付け、Common のエラーは「Common の何行目」と出す', () => {
    const out = buildFragmentSource('void mainImage(out vec4 c, vec2 f){ c = vec4(1.0); }', { common: 'float k = 1.0;', channelUniforms: true, keepAlpha: true })
    expect(out).toContain('#line 1 1\nfloat k = 1.0;')
    expect(out).toContain('#line 1 0\nvoid mainImage')
    expect(out).toContain('uniform sampler2D iChannel0;')
    expect(out).not.toContain('#define iChannel0 u_spectrum')
    expect(out).toContain('fragColor = c;')
    const errs = parseGlslLog("ERROR: 1:3: 'x' : undeclared identifier\nERROR: 0:5: 'y' : syntax error")
    expect(errs).toEqual([
      { line: 3, message: "'x' : undeclared identifier", common: true },
      { line: 5, message: "'y' : syntax error" },
    ])
    expect(formatGlslErrors(errs)).toBe("Common L3: 'x' : undeclared identifier\nL5: 'y' : syntax error")
    expect(parseFormattedErrors("Buffer A L2: oops\nCommon L1: no\nL4: x").map((e) => [e.pass, e.line])).toEqual([
      ['bufferA', 2],
      ['common', 1],
      ['image', 4],
    ])
  })

  it('つなぎ方を決めたら、前のフレームを使うかは prev につないだ iChannel で決める', () => {
    expect(usesPrevFrame('texture(iChannel1, uv)')).toBe(true)
    expect(usesPrevFrame('texture(iChannel1, uv)', ['bufferA', 'audio', 'tex0', 'tex1'])).toBe(false)
    expect(usesPrevFrame('texture(iChannel0, uv)', ['prev', 'audio', 'tex0', 'tex1'])).toBe(true)
  })

  it('同じコードは同じ鍵', () => {
    expect(codeKey({ image: 'a', buffers: { bufferA: 'b' } })).toBe(codeKey({ image: 'a', buffers: { bufferA: 'b' } }))
    expect(codeKey({ image: 'a', buffers: { bufferA: 'b' } })).not.toBe(codeKey({ image: 'a', buffers: { bufferA: 'c' } }))
  })
})

describe('G-3 拍で進む値', () => {
  it('ヘッダーに u_beatTime・u_barTime・u_beatsPerBar がある', () => {
    const out = buildFragmentSource('void main(){ fragColor = vec4(u_beatTime, u_barTime, u_beatsPerBar, 1.0); }')
    for (const n of ['u_beatTime', 'u_barTime', 'u_beatsPerBar']) expect(out).toContain(`uniform float ${n};`)
  })

  it('自分で宣言していたら消す（2重の宣言にしない）', () => {
    const out = buildFragmentSource('uniform float u_beatTime;\nvoid main(){ fragColor = vec4(u_beatTime); }')
    expect(out.match(/uniform float u_beatTime;/g)?.length).toBe(1)
  })
})

describe('G-1 描く解像度', () => {
  it('JSON の renderScale と upscale を読む', () => {
    expect(parseShaderMeta('{"renderScale":0.1,"upscale":"nearest"}')).toMatchObject({ renderScale: 0.25, upscale: 'nearest' })
    expect(parseShaderMeta('{"renderScale":"a","upscale":"x"}')).toEqual({})
  })

  it('全体・シェーダー・AUTO をかける', () => {
    expect(effectiveScale(1, 0.75, 1)).toBe(0.75)
    expect(effectiveScale(0.5, 0.75, 1)).toBe(0.5)
    expect(effectiveScale(1, undefined, 0.5)).toBe(0.5)
    expect(effectiveScale(0.35, 0.5, 0.35)).toBe(0.25)
  })

  it('2 秒続けて FPS が落ちたら下げ、下げ止まりで止まり、余裕が続いたら戻す', () => {
    const a = new AutoScaler()
    let t = 0
    for (; t <= 2000; t += 100) a.update(40, t, 0.5)
    expect(a.factor).toBe(0.75)
    for (t = 3000; t <= 20000; t += 100) a.update(40, t, 0.5)
    expect(a.factor).toBe(0.5)
    // 一瞬戻っても下げたまま
    a.update(60, 20100, 0.5)
    expect(a.factor).toBe(0.5)
    for (t = 20200; t <= 29000; t += 100) a.update(60, t, 0.5)
    expect(a.factor).toBe(0.75)
    // 下げ止まりを上げたら、その段まで戻す
    a.update(40, 29100, 1)
    expect(a.factor).toBe(1)
  })
})

describe('G-6 パラメータを拍で動かす', () => {
  it('段：every 拍ごとに順に進む。なめらかなら最後の 1/4 で次へ', () => {
    const m = { kind: 'step' as const, values: [1, 2, 3], every: 2, smooth: false }
    expect(modValue(m, 0, 0)).toBe(1)
    expect(modValue(m, 0, 1.9)).toBe(1)
    expect(modValue(m, 0, 2)).toBe(2)
    expect(modValue(m, 0, 6)).toBe(1)
    const s = { ...m, smooth: true }
    expect(modValue(s, 0, 1.4)).toBe(1)
    expect(modValue(s, 0, 1.75)).toBeCloseTo(1.5)
  })

  it('波：period 拍で範囲を一周する', () => {
    const sin = { kind: 'wave' as const, wave: 'sin' as const, period: 4 }
    expect(modValue(sin, 0, 0, 0, 10)).toBeCloseTo(0)
    expect(modValue(sin, 0, 2, 0, 10)).toBeCloseTo(10)
    expect(modValue({ ...sin, wave: 'saw' }, 0, 1, 0, 8)).toBeCloseTo(2)
    expect(modValue({ ...sin, wave: 'square' }, 0, 1, 0, 1)).toBe(1)
    expect(modValue({ ...sin, wave: 'square' }, 0, 3, 0, 1)).toBe(0)
    expect(modValue(undefined, 0.3, 5)).toBe(0.3)
  })

  it('おかしな指定は捨てる。JSON の params の mod は保存しても残る', () => {
    expect(sanitizeMod({ kind: 'step', values: [] })).toBeUndefined()
    expect(sanitizeMod({ kind: 'step', values: [1, 'a', 2], every: -1 })).toEqual({ kind: 'step', values: [1, 2], every: 1, smooth: false })
    expect(sanitizeMod({ kind: 'wave', wave: 'zig', period: 0 })).toEqual({ kind: 'wave', wave: 'sin', period: 4 })
    const ps = sanitizeParams([{ name: 'fold', type: 'float', min: 0, max: 1, default: 0.5, mod: { kind: 'wave', wave: 'saw', period: 8 } }])
    expect(ps?.[0].mod).toEqual({ kind: 'wave', wave: 'saw', period: 8 })
    const meta = parseShaderMeta('{"params":[{"name":"k","type":"float","default":1,"mod":{"kind":"bad"}}]}')
    expect(meta.params?.[0].mod).toBeUndefined()
  })
})

describe('G-4 タイムラインの FILL', () => {
  it('空きを 8 小節の区切りで分け、置いてあるものを順に繰り返して埋める', () => {
    const tl = [{ start: 0, bars: 8, target: 'a', fade: 'cut' as const }, { start: 16, bars: 4, target: 'b', fade: 'cut' as const }]
    const out = fillGaps(tl, 30, fillTargets(tl, null))
    expect(out.map((s) => [s.start, s.bars, s.target])).toEqual([
      [0, 8, 'a'],
      [8, 8, 'a'],
      [16, 4, 'b'],
      [20, 4, 'b'],
      [24, 6, 'a'],
    ])
  })

  it('何も置いていなければ選んでいるもので埋める。何も無ければ変えない', () => {
    expect(fillTargets([], 'x')).toEqual(['x'])
    expect(fillGaps([], 10, ['x']).map((s) => [s.start, s.bars])).toEqual([
      [0, 8],
      [8, 2],
    ])
    expect(fillGaps([], 10, [])).toEqual([])
  })
})
