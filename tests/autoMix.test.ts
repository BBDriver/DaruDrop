import { describe, expect, it } from 'vitest'
import { barLoudness, chooseAutoMix, keysCompatible, overallRms } from '../src/shared/autoMix'

const base = { outBpm: 128, inBpm: 126, outKey: 'Am', inKey: 'C', outTail: null, inHead: null, maxPct: 8 }

describe('keysCompatible', () => {
  it('同じ・となり・同じ番号の長短は合う', () => {
    expect(keysCompatible('Am', 'Am')).toBe(true)
    expect(keysCompatible('Am', 'C')).toBe(true) // 8A と 8B
    expect(keysCompatible('Am', 'Em')).toBe(true) // 8A と 9A
    expect(keysCompatible('Am', 'Fm')).toBe(false) // 8A と 4A
    expect(keysCompatible(null, 'Fm')).toBe(true)
  })
})

describe('chooseAutoMix', () => {
  it('テンポ差が大きいとエコーで切る', () => {
    expect(chooseAutoMix({ ...base, inBpm: 100 }).preset).toBe('echoOut')
  })
  it('キーが合わないとフィルターライズ', () => {
    expect(chooseAutoMix({ ...base, inKey: 'Fm' }).preset).toBe('filterRise')
  })
  it('曲尾と曲頭が静かなら長いベース入れ替え', () => {
    const r = chooseAutoMix({ ...base, outTail: Array(16).fill(0.6), inHead: Array(16).fill(0.5) })
    expect([r.preset, r.lengthBars]).toEqual(['bassSwap', 16])
  })
  it('曲尾の無音の手前でつなぐ', () => {
    const r = chooseAutoMix({ ...base, outTail: [...Array(12).fill(1.1), 0.05, 0.02, 0, 0], inHead: Array(16).fill(1.2) })
    expect(r.shiftBars).toBe(-4)
    expect(r.reason).toContain('無音 4 小節')
  })
})

describe('barLoudness', () => {
  it('小節ごとの大きさを全体との比で出す', () => {
    const sr = 1000
    const x = new Float32Array(4000)
    for (let i = 2000; i < 4000; i++) x[i] = i % 2 ? 0.5 : -0.5
    const r = barLoudness(x, sr, [0, 1, 2, 3, 4], overallRms(x))
    expect(r[0]).toBe(0)
    expect(r[3]).toBeCloseTo(Math.SQRT2, 1)
  })
})
