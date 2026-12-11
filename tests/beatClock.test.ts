import { describe, expect, it } from 'vitest'
import { beatAt } from '../src/shared/beatClock'

describe('beatAt', () => {
  const c = { beat: 10, bps: 2, beatsPerBar: 4, playing: true, atMs: 1000 }
  it('時間が進んだ分だけ拍を進める', () => {
    const v = beatAt(c, 1250)
    expect(v.beatPhase).toBeCloseTo(0.5)
    expect(v.bpm).toBe(120)
    expect(v.beatInBar).toBe(2)
  })
  it('拍の頭で u_beat は 1、すぐに下がる', () => {
    expect(beatAt(c, 1000).beat).toBeCloseTo(1)
    expect(beatAt(c, 1200).beat).toBeLessThan(0.2)
  })
  it('先回り（lead）の分だけ先の拍', () => {
    expect(beatAt(c, 1000, 0.25).beatPhase).toBeCloseTo(0.5)
  })
  it('止まっているときは進めない', () => {
    const v = beatAt({ ...c, playing: false, beat: 10.25 }, 5000)
    expect(v.beatPhase).toBeCloseTo(0.25)
    expect(v.beat).toBe(0)
  })
  it('時計が無ければ 0', () => {
    expect(beatAt(null, 0).bpm).toBe(0)
  })
})
