import { describe, expect, it } from 'vitest'
import { addPoint, applyPreset, draftFrom, inStartSecOf, mixLayout, movePoint, outStartSec, removePoint, setCurve, setLength, snapBeat } from '../src/shared/transitionEdit'
import { resolveGrid } from '../src/shared/beatgrid'

const fade8 = () => draftFrom({ preset: 'fade', lengthBars: 8 }, 4)

describe('snapBeat', () => {
  it('小節・拍・1/4・なし', () => {
    expect(snapBeat(5.3, 'bar', 4)).toBe(4)
    expect(snapBeat(5.3, 1, 4)).toBe(5)
    expect(snapBeat(5.3, 0.25, 4)).toBe(5.25)
    expect(snapBeat(5.3, 0, 4)).toBe(5.3)
  })
})

describe('点の編集', () => {
  it('足すと custom になり、拍順に並ぶ', () => {
    const { draft, index } = addPoint(fade8(), 'out', 'volume', 16, 0.5, 4)
    expect(index).toBe(1)
    expect(draft.choice.custom?.out.volume?.map((p) => p.beat)).toEqual([0, 16, 32])
    expect(draft.choice.custom?.in.volume).toHaveLength(2)
  })
  it('範囲の外には置けず、値も範囲に収まる', () => {
    const { draft } = addPoint(fade8(), 'out', 'filter', 99, 5, 4)
    expect(draft.spec.out.filter?.map((p) => [p.beat, p.value])).toEqual([
      [0, 0],
      [32, 0],
      [32, 1],
    ])
  })
  it('同じ拍位置に2点置くと縦に跳ぶ形になり、動かしても前後が入れ替わらない', () => {
    let d = fade8()
    d = addPoint(d, 'in', 'eqLow', 16, 0, 4).draft
    d = addPoint(d, 'in', 'eqLow', 16, 1, 4).draft
    expect(d.spec.in.eqLow?.map((p) => p.value)).toEqual([1, 0, 1, 1])
    const m = movePoint(d, 'in', 'eqLow', 2, 16, 0.8, 4)
    expect(m.index).toBe(2)
    expect(m.draft.spec.in.eqLow?.map((p) => p.value)).toEqual([1, 0, 0.8, 1])
  })
  it('動かすと並び直し、消す・つなぎ方を変える', () => {
    let d = addPoint(fade8(), 'out', 'volume', 16, 0.5, 4).draft
    const m = movePoint(d, 'out', 'volume', 0, 20, 1, 4)
    expect(m.index).toBe(1)
    expect(m.draft.spec.out.volume?.map((p) => p.beat)).toEqual([16, 20, 32])
    d = removePoint(d, 'out', 'volume', 1)
    d = removePoint(d, 'out', 'volume', 1)
    expect(d.spec.out.volume).toHaveLength(1)
    d = setCurve(d, 'out', 'volume', 0, 'step')
    expect(d.spec.out.volume?.[0].curve).toBe('step')
  })
  it('長さを変えると編集した線は伸び縮みし、プリセットを選ぶと捨てる', () => {
    let d = addPoint(fade8(), 'out', 'volume', 16, 0.5, 4).draft
    d = setLength(d, 4, 4)
    expect(d.spec.out.volume?.map((p) => p.beat)).toEqual([0, 8, 16])
    expect(d.choice.lengthBars).toBe(4)
    d = applyPreset(d, 'bassSwap', 4)
    expect(d.choice.custom).toBeUndefined()
    expect(d.spec.out.eqLow).toBeDefined()
  })
})

describe('つなぎの位置（拍単位・端数あり）', () => {
  // 120BPM（0.5秒/拍）、1拍目が 1.0 秒。曲は 100 秒
  const g = resolveGrid({ bpm: 120, beatOffsetMs: 1000, beatGrid: [] })!
  it('既定は「終わり − 長さ」を含む小節の頭', () => {
    // 100 − 8小節(16秒) = 84秒 → 84秒を含む小節の頭は 83秒（1秒 + 2秒×41）
    expect(outStartSec(g, 100, 'fade', 8, 0.5, 4, 0)).toBeCloseTo(83, 6)
  })
  it('拍単位・端数でずらせる', () => {
    expect(outStartSec(g, 100, 'fade', 8, 0.5, 4, 1)).toBeCloseTo(83.5, 6)
    expect(outStartSec(g, 100, 'fade', 8, 0.5, 4, -4)).toBeCloseTo(81, 6)
    expect(outStartSec(g, 100, 'fade', 8, 0.5, 4, 0.3)).toBeCloseTo(83.15, 6)
    expect(outStartSec(null, 100, 'fade', 8, 0.5, 4, 2)).toBeCloseTo(85, 6)
  })
  it('入る曲の頭：1拍目からずらす。前は曲の頭まで、後ろは終わりの手前まで', () => {
    expect(inStartSecOf(g, 100, 0, 0.5)).toBeCloseTo(1, 6)
    expect(inStartSecOf(g, 100, 16, 0.5)).toBeCloseTo(9, 6)
    expect(inStartSecOf(g, 100, 2.5, 0.5)).toBeCloseTo(2.25, 6)
    expect(inStartSecOf(g, 100, -4, 0.5)).toBe(0)
    expect(inStartSecOf(g, 100, 1000, 0.5)).toBe(99)
  })
  it('mixLayout も同じ位置を使い、古い shiftBars も拍に直して足す', () => {
    const L = mixLayout({ preset: 'fade', lengthBars: 8, shiftBars: -1, shiftBeats: 1, inOffsetBeats: 8 }, g, 100, g, 100)
    expect(L.startSec).toBeCloseTo(83 - 2 + 0.5, 6)
    expect(L.inStartSec).toBeCloseTo(5, 6)
  })
})
