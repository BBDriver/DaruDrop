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
