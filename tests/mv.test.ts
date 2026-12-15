import { describe, expect, it } from 'vitest'
import { mvCorrection, mvMix, mvTarget, sanitizeMv, type MvDeck } from '../src/shared/mv'

const d = (p: Partial<MvDeck>): MvDeck => ({ deck: 'A', file: 'a.mp4', offsetMs: 0, pos: 10, rate: 1, running: true, weight: 1, ...p })

describe('MV の位置', () => {
  it('曲の位置＋頭出し。測ってからの時間は、元の曲に対する速さで進める', () => {
    expect(mvTarget(d({ offsetMs: 2000 }), 1000, 1000)).toBeCloseTo(12)
    // 伸縮で 1.1 倍：0.5 秒たつと曲は 0.55 秒進む
    expect(mvTarget(d({ rate: 1.1 }), 1000, 1500)).toBeCloseTo(10.55)
    // 止めているときは進めない
    expect(mvTarget(d({ running: false }), 1000, 1500)).toBeCloseTo(10)
  })
  it('大きくずれたら飛び、少しなら速さで詰める', () => {
    expect(mvCorrection(5, 10, 1).seek).toBe(10)
    expect(mvCorrection(9.7, 10, 1).seek).toBeNull()
    const behind = mvCorrection(9.95, 10, 1)
    expect(behind.seek).toBeNull()
    expect(behind.playbackRate).toBeGreaterThan(1)
    const ahead = mvCorrection(10.05, 10, 1.2)
    expect(ahead.playbackRate).toBeLessThan(1.2)
    expect(mvCorrection(10, 10, 1.2).playbackRate).toBeCloseTo(1.2)
  })
  it('つなぎの間は、大きく聞こえている方を下に、もう一方を割合で重ねる', () => {
    const m = mvMix([d({ deck: 'A', weight: 0.25 }), d({ deck: 'B', weight: 0.75 })])
    expect(m.map((x) => x.deck.deck)).toEqual(['B', 'A'])
    expect(m[0].alpha).toBe(1)
    expect(m[1].alpha).toBeCloseTo(0.25)
    expect(mvMix([d({ weight: 0 })])).toEqual([])
  })
  it('tracks.json の値を確かめる', () => {
    expect(sanitizeMv({ file: 'mv/a.mp4', offsetMs: 12.6 })).toEqual({ file: 'mv/a.mp4', offsetMs: 13 })
    expect(sanitizeMv({ file: '../x.mp4' })).toBeUndefined()
    expect(sanitizeMv(null)).toBeNull()
  })
})
