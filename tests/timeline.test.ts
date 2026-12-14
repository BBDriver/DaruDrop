import { describe, expect, it } from 'vitest'
import { placeSegment, removeSegment, resizeSegment, sanitizeTimeline, segmentAt, timelineFadeSec, type TimelineSegment } from '../src/shared/timeline'

const seg = (start: number, bars: number, target = 'a'): TimelineSegment => ({ start, bars, target, fade: 'cut' })

describe('segmentAt', () => {
  const tl = [seg(0, 8, 'intro'), seg(16, 16, 'drop')]
  it('小節を含む区間を返す（終わりの小節は含まない）', () => {
    expect(segmentAt(tl, 0)?.target).toBe('intro')
    expect(segmentAt(tl, 7)?.target).toBe('intro')
    expect(segmentAt(tl, 8)).toBeNull()
    expect(segmentAt(tl, 16)?.target).toBe('drop')
    expect(segmentAt(tl, 32)).toBeNull()
  })
  it('割り当てが無ければ null', () => {
    expect(segmentAt(undefined, 3)).toBeNull()
    expect(segmentAt([], 3)).toBeNull()
  })
})

describe('placeSegment', () => {
  it('重なる区間を削って入れ、並べ直す', () => {
    const out = placeSegment([seg(0, 16, 'x')], seg(4, 4, 'y'))
    expect(out.map((s) => [s.start, s.bars, s.target])).toEqual([
      [0, 4, 'x'],
      [4, 4, 'y'],
      [8, 8, 'x'],
    ])
  })
  it('すっぽり覆われた区間は消える', () => {
    const out = placeSegment([seg(4, 4, 'x'), seg(20, 4, 'z')], seg(0, 16, 'y'))
    expect(out.map((s) => s.target)).toEqual(['y', 'z'])
  })
})

describe('resizeSegment', () => {
  const tl = [seg(0, 8, 'a'), seg(8, 8, 'b'), seg(24, 8, 'c')]
  it('次の区間にぶつからない所まで伸ばせる', () => {
    const out = resizeSegment(tl, 8, 8, 40)
    expect(out.find((s) => s.target === 'b')).toMatchObject({ start: 8, bars: 16 })
  })
  it('前の区間より前には動かない', () => {
    const out = resizeSegment(tl, 8, 2, 14)
    expect(out.find((s) => s.target === 'b')).toMatchObject({ start: 8, bars: 8 })
  })
  it('頭を後ろへずらすと短くなる', () => {
    const out = resizeSegment(tl, 24, 28, 4)
    expect(out.find((s) => s.target === 'c')).toMatchObject({ start: 28, bars: 4 })
  })
  it('長さは 1 小節より短くならない', () => {
    const out = resizeSegment(tl, 0, 0, 0)
    expect(out.find((s) => s.target === 'a')!.bars).toBe(1)
  })
})

describe('removeSegment・sanitizeTimeline・timelineFadeSec', () => {
  it('始まりの小節で消す', () => {
    expect(removeSegment([seg(0, 4), seg(4, 4, 'b')], 0).map((s) => s.target)).toEqual(['b'])
  })
  it('壊れた値を直し、重なりを解く', () => {
    const out = sanitizeTimeline([
      { start: 0, bars: 8, target: 'a', fade: 'bar' },
      { start: 4.4, bars: 2.6, target: 'b', fade: 'zzz' },
      { start: 1, bars: 1 },
      'x',
    ])!
    expect(out.map((s) => [s.start, s.bars, s.target, s.fade])).toEqual([
      [0, 4, 'a', 'bar'],
      [4, 3, 'b', 'cut'],
      [7, 1, 'a', 'bar'],
    ])
    expect(sanitizeTimeline(null)).toEqual([])
    expect(sanitizeTimeline('no')).toBeUndefined()
  })
  it('切り替え方 → 秒', () => {
    expect(timelineFadeSec('cut', 120, 4)).toBe(0)
    expect(timelineFadeSec('beat', 120, 4)).toBeCloseTo(0.5)
    expect(timelineFadeSec('bar', 120, 4)).toBeCloseTo(2)
  })
})
