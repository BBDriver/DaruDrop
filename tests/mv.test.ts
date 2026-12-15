import { describe, expect, it } from 'vitest'
import { loopDiff, loopTarget, mvCorrection, mvMix, mvTarget, sanitizeMv, type MvDeck } from '../src/shared/mv'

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
  it('繰り返す動画は、拍から位置を決める（BPM なら動画の長さ分の拍、小節ならその拍数で一周）', () => {
    // 120 BPM の 4 秒の動画 = 8 拍で一周。10 拍目は 2 拍目と同じ = 1 秒
    expect(loopTarget({ bpm: 120 }, 10, 4, 4)).toBeCloseTo(1)
    // 2 小節（4/4）で一周する 6 秒の動画：4 拍目はちょうど半分
    expect(loopTarget({ bars: 2 }, 4, 4, 6)).toBeCloseTo(3)
    // 1 拍目より前（負の拍）も一周の中に入れる
    expect(loopTarget({ bars: 1 }, -1, 4, 4)).toBeCloseTo(3)
    expect(loopTarget({}, 3, 4, 4)).toBeNull()
  })
  it('頭に戻るところをまたぐ差は、近い方にする', () => {
    expect(loopDiff(9.9, 0.1, 10)).toBeCloseTo(-0.2)
    expect(loopDiff(0.1, 9.9, 10)).toBeCloseTo(0.2)
    expect(loopDiff(5, 4, 10)).toBeCloseTo(1)
  })
})
