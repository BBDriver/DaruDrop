import { describe, expect, it } from 'vitest'
import { beatMatchAllowed, buildTempoPlan, inAtOut, tempoAtOut } from '../src/shared/tempoPlan'

const beats = (bpm: number, n: number, from = 0) => Array.from({ length: n }, (_, i) => from + (i * 60) / bpm)

describe('buildTempoPlan', () => {
  it('合わせている間は、出力の拍が相手のテンポで並ぶ', () => {
    // 入る曲 125BPM を 128BPM に合わせる
    const plan = buildTempoPlan(beats(125, 100), 128 / 125, 32, 32)
    expect(plan.segments).toHaveLength(64)
    // 32拍めの頭は、128BPM で 32 拍ぶん
    expect(plan.segments[32].outStart).toBeCloseTo((32 * 60) / 128, 6)
    // 戻し終わりの速さは 1 に近い
    expect(plan.segments[63].tempo).toBeCloseTo(1 + (128 / 125 - 1) * (0.5 / 32), 6)
  })
  it('出力の時刻から元の位置へ', () => {
    const plan = buildTempoPlan(beats(120, 20), 1.05, 8, 4)
    const sec = plan.segments[3].outStart
    expect(inAtOut(plan, sec)).toBeCloseTo(1.5, 6)
    expect(tempoAtOut(plan, sec)).toBeCloseTo(1.05)
    // 範囲の後ろは元の速さで進む
    expect(inAtOut(plan, plan.outDuration + 2)).toBeCloseTo(plan.inEnd + 2, 6)
    expect(tempoAtOut(plan, plan.outDuration + 1)).toBe(1)
  })
})

describe('beatMatchAllowed', () => {
  it('8% を超えると OFF、拍子が違っても OFF', () => {
    expect(beatMatchAllowed(128, 124, 4, 4, 8).ok).toBe(true)
    expect(beatMatchAllowed(140, 124, 4, 4, 8).ok).toBe(false)
    expect(beatMatchAllowed(128, 128, 4, 3, 8).ok).toBe(false)
  })
})
