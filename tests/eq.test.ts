import { describe, expect, it } from 'vitest'
import { EQ_BANDS, EQ_PRESETS, bandResponseDb, headroomDb, matchPreset, responseDb, sanitizeGains } from '../src/shared/eq'

describe('EQ', () => {
  it('山の帯域は中心の周波数でちょうどその dB', () => {
    for (const i of [1, 2, 3, 4]) {
      expect(bandResponseDb(EQ_BANDS[i], 6, EQ_BANDS[i].freq)).toBeCloseTo(6, 3)
      expect(bandResponseDb(EQ_BANDS[i], -9, EQ_BANDS[i].freq)).toBeCloseTo(-9, 3)
    }
  })
  it('棚は端でその dB、反対側では 0 に近い', () => {
    expect(bandResponseDb(EQ_BANDS[0], 8, 20)).toBeGreaterThan(7.5)
    expect(bandResponseDb(EQ_BANDS[0], 8, 5000)).toBeCloseTo(0, 1)
    expect(bandResponseDb(EQ_BANDS[5], -6, 20000)).toBeLessThan(-4.5)
    expect(bandResponseDb(EQ_BANDS[5], -6, 100)).toBeCloseTo(0, 1)
  })
  it('FLAT はどこでも 0 で、下げ幅も 0', () => {
    for (const f of [30, 300, 3000, 18000]) expect(responseDb([0, 0, 0, 0, 0, 0], f)).toBe(0)
    expect(headroomDb([0, 0, 0, 0, 0, 0])).toBeCloseTo(0, 6)
    expect(headroomDb([-6, -3, 0, 0, 0, 0])).toBeCloseTo(0, 6)
  })
  it('持ち上げたら、一番持ち上がる分だけ全体を下げる', () => {
    const h = headroomDb([6, 4, 1, 0, 0, 0])
    expect(h).toBeLessThan(-5.9)
    expect(h).toBeGreaterThan(-10)
  })
  it('保存値をそろえ、プリセットと見比べる', () => {
    expect(sanitizeGains([20, -30, 'x', 1.26])).toEqual([12, -12, 0, 1.5, 0, 0])
    expect(matchPreset([6, 4, 1, 0, 0, 0], EQ_PRESETS)).toBe('bassBoost')
    expect(matchPreset([6, 4, 1, 0, 0, 0.5], EQ_PRESETS)).toBe(null)
  })
})
