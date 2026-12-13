import { describe, expect, it } from 'vitest'
import { buildPreset } from '../src/shared/transition'
import { draftFrom } from '../src/shared/transitionEdit'
import { MENU, PRESET_OPTION, applyOption, detectOption } from '../src/shared/transitionMenu'

const fade8 = () => draftFrom({ preset: 'fade', lengthBars: 8 }, 4)

describe('カスタマイズメニュー', () => {
  it('プリセットのままなら、どの欄も preset', () => {
    const d = draftFrom({ preset: 'bassSwap', lengthBars: 8 }, 4)
    for (const g of ['volume', 'eq', 'filter', 'effect'] as const) expect(detectOption(d, g, 4)).toBe(PRESET_OPTION)
  })

  it('重ねないつなぎ（カット）では null', () => {
    expect(detectOption(draftFrom({ preset: 'cut', lengthBars: 4 }, 4), 'volume', 4)).toBeNull()
  })

  it('FILTER を HPF にすると、A にだけハイパスの線ができて CUSTOM になる', () => {
    const d = applyOption(fade8(), 'filter', 'hpf', 4)
    expect(d.spec.out.filter).toHaveLength(2)
    expect(d.spec.in.filter).toBeUndefined()
    expect(d.choice.custom).toBeDefined()
    expect(detectOption(d, 'filter', 4)).toBe('hpf')
    // 音量の線はそのまま
    expect(d.spec.out.volume).toEqual(buildPreset('fade', 8, 4).out.volume)
  })

  it('もとのプリセットと同じ線に戻ると CUSTOM をやめる', () => {
    const d = applyOption(applyOption(fade8(), 'eq', 'lowSwap', 4), 'eq', 'none', 4)
    expect(d.choice.custom).toBeUndefined()
    const back = applyOption(applyOption(fade8(), 'filter', 'both', 4), 'filter', PRESET_OPTION, 4)
    expect(back.choice.custom).toBeUndefined()
  })

  it('ベース入れ替えの線は、メニューの種類と一致する（EARLY IN・LOW SWAP）', () => {
    const d = applyOption(fade8(), 'volume', 'early', 4)
    const e = applyOption(d, 'eq', 'lowSwap', 4)
    const bass = buildPreset('bassSwap', 8, 4)
    expect(e.spec.out).toEqual(bass.out)
    expect(e.spec.in).toEqual(bass.in)
  })

  it('線を手で動かすと、その欄は custom と出る', () => {
    const d = applyOption(fade8(), 'volume', 'linear', 4)
    const moved = { ...d, spec: { ...d.spec, out: { ...d.spec.out, volume: [{ beat: 0, value: 1, curve: 'linear' as const }, { beat: 20, value: 0.3, curve: 'linear' as const }] } } }
    expect(detectOption(moved, 'volume', 4)).toBe('custom')
  })

  it('どの種類も、つなぎの長さの外に点を置かない', () => {
    for (const g of Object.keys(MENU) as (keyof typeof MENU)[]) {
      for (const o of MENU[g]) {
        for (const B of [4, 8, 16, 32, 64]) {
          const r = o.build({ B, bpb: 4 })
          for (const lanes of [r.out, r.in]) for (const pts of Object.values(lanes)) for (const pt of pts!) expect(pt.beat).toBeLessThanOrEqual(B)
        }
      }
    }
  })
})
