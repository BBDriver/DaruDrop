import { describe, expect, it } from 'vitest'
import { buildPreset, fitLengthBars, laneValueAt, sampleLane, type AutomationPoint } from '../src/shared/transition'

describe('laneValueAt', () => {
  const line: AutomationPoint[] = [
    { beat: 0, value: 0, curve: 'linear' },
    { beat: 8, value: 1, curve: 'linear' },
  ]
  it('直線は中間で半分', () => {
    expect(laneValueAt(line, 4, 1)).toBeCloseTo(0.5)
  })
  it('範囲の外は端の値、点が無ければ neutral', () => {
    expect(laneValueAt(line, -1, 1)).toBe(0)
    expect(laneValueAt(line, 99, 1)).toBe(1)
    expect(laneValueAt([], 3, 0.7)).toBe(0.7)
  })
  it('同じ拍に2点あると垂直に跳ぶ', () => {
    const jump: AutomationPoint[] = [
      { beat: 0, value: 1, curve: 'linear' },
      { beat: 4, value: 1, curve: 'linear' },
      { beat: 4, value: 0, curve: 'linear' },
    ]
    expect(laneValueAt(jump, 3.99, 1)).toBeCloseTo(1)
    expect(laneValueAt(jump, 4, 1)).toBe(0)
  })
  it('階段は次の点まで値を保つ', () => {
    const step: AutomationPoint[] = [
      { beat: 0, value: 0, curve: 'step' },
      { beat: 4, value: 1, curve: 'linear' },
    ]
    expect(laneValueAt(step, 3.9, 1)).toBe(0)
    expect(laneValueAt(step, 4, 1)).toBe(1)
  })
})

describe('buildPreset', () => {
  it('フェード：2曲の音量の2乗の和がほぼ1（等パワー）', () => {
    const s = buildPreset('fade', 8)
    for (let b = 0; b <= 32; b += 2) {
      const o = laneValueAt(s.out.volume, b, 1)
      const i = laneValueAt(s.in.volume, b, 1)
      expect(o * o + i * i).toBeCloseTo(1, 1)
    }
    expect(laneValueAt(s.out.volume, 32, 1)).toBe(0)
    expect(laneValueAt(s.in.volume, 32, 1)).toBe(1)
  })

  it('ベース入れ替え：真ん中の小節頭で低音が入れ替わる', () => {
    const s = buildPreset('bassSwap', 8)
    expect(laneValueAt(s.out.eqLow, 15, 1)).toBe(1)
    expect(laneValueAt(s.in.eqLow, 15, 1)).toBe(0)
    expect(laneValueAt(s.out.eqLow, 16, 1)).toBe(0)
    expect(laneValueAt(s.in.eqLow, 16, 1)).toBe(1)
    // 2曲の低音が同時に鳴る・同時に消えることがない
    for (let b = 0; b <= 32; b += 0.5) {
      expect(laneValueAt(s.out.eqLow, b, 1) + laneValueAt(s.in.eqLow, b, 1)).toBe(1)
    }
  })

  it('カットは重ならない', () => {
    const s = buildPreset('cut', 8)
    expect(s.overlapBars).toBe(0)
    expect(s.lengthBars).toBe(8)
  })
})

describe('sampleLane', () => {
  it('曲線は細かく刻み、階段は跳ぶ点として出す', () => {
    const smp = sampleLane(
      [
        { beat: 0, value: 1, curve: 'curve' },
        { beat: 2, value: 0, curve: 'step' },
        { beat: 4, value: 1, curve: 'linear' },
      ],
      4,
    )
    expect(smp[0]).toEqual({ beat: 0, value: 1, jump: true })
    expect(smp.filter((s) => s.beat > 0 && s.beat < 2).length).toBe(7)
    const last = smp[smp.length - 1]
    expect(last).toEqual({ beat: 4, value: 1, jump: true })
  })
})

describe('fitLengthBars', () => {
  it('短い曲では半分ずつ縮める', () => {
    // 1小節2秒、曲は20秒 → 半分の10秒に入るのは4小節
    expect(fitLengthBars('fade', 16, 2, 20, 300)).toEqual({ preset: 'fade', lengthBars: 4 })
  })
  it('1小節も入らなければ重ねない', () => {
    expect(fitLengthBars('fade', 8, 2, 3, 300)).toEqual({ preset: 'none', lengthBars: 0 })
  })
})

describe('ステップ5で足したプリセット', () => {
  it('フィルターライズ・エコーアウト・ループアウトの線は、つなぎの範囲に収まる', async () => {
    const { buildPreset, LANES } = await import('../src/shared/transition')
    for (const id of ['filterRise', 'echoOut', 'loopOut'] as const) {
      for (const bars of [1, 4, 8, 16]) {
        const s = buildPreset(id, bars, 4)
        expect(s.overlapBars).toBe(bars)
        for (const side of [s.out, s.in]) {
          for (const [name, pts] of Object.entries(side)) {
            const L = LANES[name as keyof typeof LANES]
            for (const p of pts!) {
              expect(p.beat).toBeGreaterThanOrEqual(0)
              expect(p.beat).toBeLessThanOrEqual(bars * 4)
              expect(p.value).toBeGreaterThanOrEqual(L.min)
              expect(p.value).toBeLessThanOrEqual(L.max)
            }
          }
        }
      }
    }
    expect(buildPreset('loopOut', 8).loopBars).toBe(1)
    expect(buildPreset('echoOut', 8).out.echo?.at(-1)).toEqual({ beat: 28, value: 0.9, curve: 'linear' })
  })
})
