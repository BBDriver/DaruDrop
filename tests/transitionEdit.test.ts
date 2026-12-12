import { describe, expect, it } from 'vitest'
import { addPoint, applyPreset, draftFrom, movePoint, removePoint, setCurve, setLength, snapBeat } from '../src/shared/transitionEdit'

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
