import { describe, expect, it } from 'vitest'
import { parseResume, resolveResume } from '../src/shared/resume'
import { memoryTrend } from '../src/shared/stats'

describe('続きから（F-2）', () => {
  it('壊れたものは読まない', () => {
    expect(parseResume(null)).toBeNull()
    expect(parseResume('{')).toBeNull()
    expect(parseResume(JSON.stringify({ playlistId: 'p', trackId: 't', sec: -1 }))).toBeNull()
    expect(parseResume(JSON.stringify({ playlistId: 'p', trackId: 't', sec: 12 }))?.sec).toBe(12)
  })
  it('曲かプレイリストが無ければ用意しない', () => {
    const p = { playlistId: 'p', trackId: 'x', sec: 10, savedAt: 0 }
    expect(resolveResume(p, null, () => 100)).toBeNull()
    expect(resolveResume(p, ['a', 'b'], () => 100)).toBeNull()
  })
  it('終わり近くなら次の曲の頭（最後なら頭の曲）', () => {
    const d = (): number => 100
    expect(resolveResume({ playlistId: 'p', trackId: 'a', sec: 40, savedAt: 0 }, ['a', 'b'], d)).toEqual({ trackId: 'a', sec: 40 })
    expect(resolveResume({ playlistId: 'p', trackId: 'a', sec: 90, savedAt: 0 }, ['a', 'b'], d)).toEqual({ trackId: 'b', sec: 0 })
    expect(resolveResume({ playlistId: 'p', trackId: 'b', sec: 95, savedAt: 0 }, ['a', 'b'], d)).toEqual({ trackId: 'a', sec: 0 })
  })
})

describe('長く動かしたときの様子（F-7）', () => {
  it('増え方は MB/時で出す。点が少なければ null', () => {
    expect(memoryTrend([{ t: 0, memoryMb: 300 }])).toBeNull()
    const s = Array.from({ length: 30 }, (_, i) => ({ t: i * 60, memoryMb: 300 + i }))
    expect(memoryTrend(s)!).toBeCloseTo(60, 5)
    const flat = Array.from({ length: 30 }, (_, i) => ({ t: i * 60, memoryMb: 300 }))
    expect(memoryTrend(flat)).toBe(0)
  })
})

import { transitionFor } from '../src/shared/autoVj'
import { sanitizeTimeline } from '../src/shared/timeline'

describe('映像の切り替え方（V-7）', () => {
  const spb = 0.5
  it('AUTO：ドロップは白飛び、盛り上がりはズーム、カット・エコーのつなぎはグリッチ半拍', () => {
    expect(transitionFor('rise', null, 'auto', 0.8, spb, 4)).toEqual({ style: 'flash', sec: 0.5 })
    expect(transitionFor('rise', null, 'auto', 0.5, spb, 4)).toEqual({ style: 'zoom', sec: 0.5 })
    expect(transitionFor('mix', 'cut', 'auto', 0.5, spb, 4)).toEqual({ style: 'glitch', sec: 0.25 })
    expect(transitionFor('mix', 'echoOut', 'auto', 0.5, spb, 4)).toEqual({ style: 'glitch', sec: 0.25 })
    expect(transitionFor('interval', null, 'auto', 0.5, spb, 4)).toEqual({ style: 'fade', sec: 2 })
    expect(transitionFor('mix', 'fade', 'auto', 0.5, spb, 4)).toEqual({ style: 'fade', sec: 4 })
  })
  it('FADE はいつも今までどおり（カットは 0 秒）、ほかは選んだもの', () => {
    expect(transitionFor('mix', 'cut', 'fade', 0.5, spb, 4)).toEqual({ style: 'fade', sec: 0 })
    expect(transitionFor('interval', null, 'zoom', 0.5, spb, 4)).toEqual({ style: 'zoom', sec: 0.5 })
  })
  it('タイムラインの見せ方は読み直しても残る（知らない値は捨てる）', () => {
    const t = sanitizeTimeline([{ start: 0, bars: 4, target: 'a', fade: 'beat', style: 'zoom' }, { start: 4, bars: 4, target: 'b', fade: 'bar', style: 'wipe' }])!
    expect(t[0].style).toBe('zoom')
    expect(t[1].style).toBeUndefined()
  })
})

import { modValue, sanitizeMod } from '../src/shared/paramMod'
import { keyColors, keyHue, NEUTRAL_KEY_COLORS } from '../src/shared/keyColor'
import { adaptCommonGlsl } from '../src/shared/shader'

describe('パラメータを音で動かす（V-4）', () => {
  const au = { bass: 1, mid: 0, high: 0, level: 0.5, energy: 0, beat: 0 }
  it('初期値から、範囲の amount 分まで上げる（範囲の外には出ない）', () => {
    const m = { kind: 'audio' as const, source: 'bass' as const, amount: 0.5, smooth: 0 }
    expect(modValue(m, 0.2, 0, 0, 1, au)).toBeCloseTo(0.7)
    expect(modValue({ ...m, amount: 1 }, 0.5, 0, 0, 1, au)).toBe(1)
    expect(modValue({ ...m, amount: -1 }, 0.5, 0, 0, 1, au)).toBe(0)
    expect(modValue({ ...m, source: 'mid' }, 0.2, 0, 0, 1, au)).toBe(0.2)
  })
  it('JSON から読む', () => {
    expect(sanitizeMod({ kind: 'audio', source: 'high', amount: 3, smooth: 0.1 })).toEqual({ kind: 'audio', source: 'high', amount: 1, smooth: 0.1 })
    expect(sanitizeMod({ kind: 'audio', source: 'xx' })).toEqual({ kind: 'audio', source: 'bass', amount: 0.5, smooth: 0.1 })
  })
})

describe('キーと色（V-6）', () => {
  it('となりのキーは 30 度だけ離れ、短調は暗い', () => {
    expect(keyHue(9) - keyHue(8)).toBe(30)
    const am = keyColors('Am')
    const c = keyColors('C')
    expect(am).toHaveLength(9)
    expect(keyColors('8A')).toEqual(am)
    const lum = (v: number[]): number => v[0] + v[1] + v[2]
    expect(lum(am)).toBeLessThan(lum(c))
  })
  it('分からないキーは中立の色', () => {
    expect(keyColors(null)).toEqual(NEUTRAL_KEY_COLORS)
    expect(keyColors('xyz')).toEqual(NEUTRAL_KEY_COLORS)
  })
  it('自分で書いた u_keyColor の宣言は消す（配列でも）', () => {
    expect(adaptCommonGlsl('uniform vec3 u_keyColor[3];\nvoid main(){}')).toBe('\nvoid main(){}')
  })
})

import { activeFile, newImageLayer, newVideoLayer, sanitizeLayers, videoRate } from '../src/shared/layers'

describe('動画のレイヤー（L-3）と素材の入れ替え（L-7）', () => {
  it('BPM か小節が分かっていれば、曲の拍に合わせた速さ', () => {
    expect(videoRate({ bpm: 120 }, 150, 4, 10)).toBeCloseTo(1.25)
    // 4 小節で 8 秒の動画を、150 BPM（4 小節 = 6.4 秒）に合わせる
    expect(videoRate({ bars: 4 }, 150, 4, 8)).toBeCloseTo(1.25)
    expect(videoRate({}, 150, 4, 8)).toBe(1)
    expect(videoRate({ bpm: 30 }, 300, 4, 8)).toBe(4)
  })
  it('入れ替えの回数で素材を順に回す', () => {
    const l = { ...newImageLayer('a', 'x.png'), alts: ['y.png', 'z.png'], swapOn: 'switch' as const }
    expect([0, 1, 2, 3].map((n) => activeFile(l, n))).toEqual(['x.png', 'y.png', 'z.png', 'x.png'])
    expect(activeFile({ ...l, swapOn: 'off' }, 1)).toBe('x.png')
  })
  it('保存したものを読み直す', () => {
    const v = { ...newVideoLayer('v', 'loop.mp4', { bpm: 128 }), restart: false, alts: ['b.mp4'], swapOn: 'rise' as const }
    expect(sanitizeLayers([v])).toEqual([v])
    const [old] = sanitizeLayers([{ id: 'i', kind: 'image', file: 'a.png' }])
    expect(old).toMatchObject({ alts: [], swapOn: 'off' })
  })
})

import { autoOrder, bpmDistance, keyDistance } from '../src/shared/autoOrder'
import { filterBySet, sanitizeVjSets } from '../src/shared/vjSet'

describe('曲順のおまかせ（F-4）', () => {
  it('キーの遠さ・BPM の遠さ（倍・半分は近い）', () => {
    expect(keyDistance('8A', '8A')).toBe(0)
    expect(keyDistance('8A', '9A')).toBe(1)
    expect(keyDistance('8A', '8B')).toBe(1)
    expect(keyDistance('1A', '12A')).toBe(1)
    expect(keyDistance(null, '8A')).toBe(2)
    expect(bpmDistance(70, 140)).toBe(0)
  })
  it('先頭を残して、つなぎやすい順に並べる', () => {
    const items = [
      { id: 'a', bpm: 128, key: '8A' },
      { id: 'far', bpm: 174, key: '2B' },
      { id: 'b', bpm: 128, key: '9A' },
      { id: 'c', bpm: 130, key: '10A' },
    ]
    expect(autoOrder(items)).toEqual(['a', 'b', 'c', 'far'])
  })
})

describe('シェーダーのセット（A-6）', () => {
  it('セットで絞る。重ならなければ絞らない', () => {
    const list = [{ id: 'x' }, { id: 'y' }, { id: 'z' }]
    expect(filterBySet(list, { id: 's', name: 'S', ids: ['y'] })).toEqual([{ id: 'y' }])
    expect(filterBySet(list, { id: 's', name: 'S', ids: ['nope'] })).toEqual(list)
    expect(filterBySet(list, null)).toEqual(list)
    expect(sanitizeVjSets([{ id: 's', name: ' ', ids: ['a', 'a', 3] }, { id: 's' }])).toEqual([{ id: 's', name: 'SET', ids: ['a'] }])
  })
})

import { cleanTags, costAt1080, countUse, errorLines, sortShaders, usedInputs } from '../src/shared/shaderInfo'

describe('SHADERS の小物（S-4〜S-9）', () => {
  it('使っている音・拍の値を拾う（コメントは数えない）', () => {
    expect(usedInputs('float b = u_bass; // u_high\n/* u_beat */ vec3 c = u_keyColor[0];')).toEqual(['u_bass', 'u_keyColor'])
    expect(usedInputs('void main(){ fragColor = vec4(1.0); }')).toEqual([])
  })
  it('エラーの行を取り出す', () => {
    expect(errorLines("L12: 'x' : undeclared\nCommon L3: bad\nsomething")).toEqual([
      { line: 12, message: "'x' : undeclared" },
      { line: null, message: 'Common L3: bad' },
      { line: null, message: 'something' },
    ])
  })
  it('重さを 1080p に直す・タグを整える', () => {
    expect(costAt1080(1, 640, 360)).toBe(9)
    expect(cleanTags([' a ', 'a', '', 3, 'b'])).toEqual(['a', 'b'])
  })
  it('並べ方', () => {
    const list = [
      { id: 'b', name: 'B', energyRange: [0.5, 1] as [number, number] },
      { id: 'a', name: 'A', energyRange: [0, 1] as [number, number] },
      { id: 'c', name: 'C', energyRange: [0.2, 0.4] as [number, number] },
    ]
    let u = countUse({}, 'c', 1)
    u = countUse(u, 'b', 2)
    u = countUse(u, 'c', 3)
    expect(sortShaders(list, 'name', u).map((x) => x.id)).toEqual(['a', 'b', 'c'])
    expect(sortShaders(list, 'energy', u).map((x) => x.id)).toEqual(['a', 'c', 'b'])
    expect(sortShaders(list, 'recent', u).map((x) => x.id)).toEqual(['c', 'b', 'a'])
    expect(sortShaders(list, 'count', u).map((x) => x.id)).toEqual(['c', 'b', 'a'])
  })
})

import { multipliesTime } from '../src/shared/shaderInfo'

describe('時間に掛けている値（音で動かすときの注意）', () => {
  it('t * u_speed・u_speed * iTime を見つけ、足しているだけ・コメントは数えない', () => {
    expect(multipliesTime('float x = uv.x + dir * t * u_speed * 2.0;', 'u_speed')).toBe(true)
    expect(multipliesTime('float a = u_speed * iTime;', 'u_speed')).toBe(true)
    expect(multipliesTime('float a = u_glow + u_time;', 'u_glow')).toBe(false)
    expect(multipliesTime('// t * u_glow\nfloat a = u_glow;', 'u_glow')).toBe(false)
  })
})

import { addMissingUniforms } from '../src/shared/shader'

describe('#version から書いたシェーダーに、使っている値の宣言を足す', () => {
  it('使っていて宣言していないものだけ、精度の行の後ろに足し、#line で行番号を戻す', () => {
    const src = '#version 300 es\nprecision highp float;\nuniform float u_time;\nout vec4 fragColor;\nvoid main(){ fragColor = vec4(u_keyColor[0] * u_time, 1.0); }'
    const out = addMissingUniforms(src).split('\n')
    expect(out[2]).toBe('uniform vec3 u_keyColor[3];')
    expect(out[3]).toBe('#line 3')
    expect(out.filter((l) => l.includes('uniform float u_time')).length).toBe(1)
    expect(addMissingUniforms('#version 300 es\nprecision highp float;\nvoid main(){}')).toBe('#version 300 es\nprecision highp float;\nvoid main(){}')
  })
})
