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
