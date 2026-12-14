import { describe, expect, it } from 'vitest'
import {
  fillTextVars,
  fxActive,
  fxLevels,
  initialDropState,
  layerFrame,
  newImageLayer,
  newTextLayer,
  NO_FX,
  NO_TRACK,
  onDropBar,
  sanitizeLayers,
  TELOP_HOLD_SEC,
  type LayerBeat,
} from '../src/shared/layers'

const beat = (p: Partial<LayerBeat> = {}): LayerBeat => ({ beat: 0, beatPhase: 0, beatCount: 0, barCount: 0, beatsPerBar: 4, playing: true, ...p })
const np = { title: 'SEVENTH HAVEN', artist: 'X', bpm: 150.4, key: '8A', playlist: 'P', changedAt: 1000 }

describe('fillTextVars', () => {
  it('曲の情報に置き換え、知らない名前はそのまま', () => {
    expect(fillTextVars('♪ {title} — {artist} {bpm} {key} {playlist} {nope}', np)).toBe('♪ SEVENTH HAVEN — X 150 8A P {nope}')
  })
  it('曲が無ければ空にする', () => {
    expect(fillTextVars('{title}{bpm}', NO_TRACK)).toBe('')
  })
})

describe('layerFrame', () => {
  it('拍で点滅：拍の後半は薄くなる', () => {
    const l = { ...newImageLayer('a', 'x.png'), motion: 'blink' as const }
    expect(layerFrame(l, beat({ beatPhase: 0.2 }), 0, 0, NO_TRACK, null).opacity).toBe(1)
    expect(layerFrame(l, beat({ beatPhase: 0.7 }), 0, 0, NO_TRACK, null).opacity).toBeCloseTo(0.12)
  })
  it('低音で拡大：拍の頭で大きくなる', () => {
    const l = { ...newImageLayer('a', 'x.png'), motion: 'pulse' as const, scale: 0.5 }
    expect(layerFrame(l, beat({ beat: 1 }), 0, 0, NO_TRACK, null).scale).toBeCloseTo(0.57)
  })
  it('テロップ「曲が変わったら」：変わってから 4 秒だけ出る', () => {
    const l = { ...newTextLayer('t'), show: 'track' as const }
    expect(layerFrame(l, beat(), 0, 1000 + 1000, np, null).opacity).toBe(1)
    expect(layerFrame(l, beat(), 0, 1000 + (TELOP_HOLD_SEC + 0.5) * 1000, np, null).opacity).toBe(0)
    expect(layerFrame(l, beat(), 0, 5000, NO_TRACK, null).opacity).toBe(0)
  })
  it('テロップ「手で」：押してから出る、押していなければ出ない', () => {
    const l = { ...newTextLayer('t'), show: 'manual' as const }
    expect(layerFrame(l, beat(), 0, 9000, np, null).opacity).toBe(0)
    expect(layerFrame(l, beat(), 0, 9000, np, 8000).opacity).toBe(1)
  })
  it('「8 小節ごと」：8 小節の頭から 2 小節だけ出る', () => {
    const l = { ...newTextLayer('t'), show: 'every8' as const }
    expect(layerFrame(l, beat({ barCount: 8, beatCount: 33, beatPhase: 0.5 }), 0, 0, np, null).opacity).toBe(1)
    expect(layerFrame(l, beat({ barCount: 12, beatCount: 48 }), 0, 0, np, null).opacity).toBe(0)
    expect(layerFrame(l, beat({ barCount: 8, beatCount: 32, playing: false }), 0, 0, np, null).opacity).toBe(0)
  })
})

describe('fxLevels', () => {
  it('何も無ければかけない', () => {
    expect(fxActive(fxLevels(NO_FX, 0, { beat: 1, beatPhase: 0, playing: true, bpm: 120 }))).toBe(false)
  })
  it('フラッシュは押した直後に強く、すぐ消える', () => {
    const s = { ...NO_FX, flashAt: 1000 }
    expect(fxLevels(s, 1000, { beat: 0, beatPhase: 0, playing: true, bpm: 120 }).flash).toBeGreaterThan(0.8)
    expect(fxLevels(s, 3000, { beat: 0, beatPhase: 0, playing: true, bpm: 120 }).flash).toBe(0)
  })
  it('押している間だけ反転、オートは拍で少し RGB', () => {
    const s = { ...NO_FX, held: ['invert' as const], auto: true, amount: 1 }
    const f = fxLevels(s, 0, { beat: 1, beatPhase: 0, playing: true, bpm: 120 })
    expect(f.invert).toBe(1)
    expect(f.rgb).toBeCloseTo(0.35)
  })
  it('オートの強さでフラッシュも弱くなる', () => {
    const f = fxLevels({ ...NO_FX, flashAt: 0, flashGain: 0.5 }, 0, { beat: 0, beatPhase: 0, playing: true, bpm: 120 })
    expect(f.flash).toBeCloseTo(0.425)
  })
})

describe('onDropBar', () => {
  const feed = (bars: number[]) => {
    let s = initialDropState()
    for (const b of bars) s = onDropBar(s, b, b).state
    return s
  }
  it('静かな 4 小節のあとで急に大きくなったらドロップ', () => {
    const s = feed([0.3, 0.3, 0.32, 0.3])
    expect(onDropBar(s, 0.9, 0.3).drop).toBe(true)
  })
  it('大きいまま続いている（サビ同士）ならドロップではない', () => {
    const s = feed([0.8, 0.82, 0.8, 0.8])
    expect(onDropBar(s, 0.95, 0.8).drop).toBe(false)
  })
  it('続けては見分けない（8 小節あける）', () => {
    let s = feed([0.3, 0.3, 0.3, 0.3])
    const r = onDropBar(s, 0.9, 0.3)
    s = r.state
    expect(r.drop).toBe(true)
    for (const b of [0.3, 0.3, 0.3, 0.3]) s = onDropBar(s, b, b).state
    expect(onDropBar(s, 0.9, 0.3).drop).toBe(false)
  })
  it('小節がたまるまでは見分けない', () => {
    const s = feed([0.2, 0.2])
    expect(onDropBar(s, 0.9, 0.2).drop).toBe(false)
  })
})

describe('sanitizeLayers', () => {
  it('壊れたものを捨て、値の範囲をそろえ、同じ u_tex は上を使う', () => {
    const out = sanitizeLayers([
      { id: 'a', kind: 'image', file: 'a.png', opacity: 5, tex: 0 },
      { id: 'b', kind: 'text', text: 'hi', color: 'red', tex: 0 },
      { id: 'c', kind: 'video' },
      'x',
    ])
    expect(out.map((l) => l.id)).toEqual(['a', 'b'])
    expect(out[0].opacity).toBe(1)
    expect(out[0].tex).toBe(0)
    expect(out[1].tex).toBe(-1)
    expect(out[1].kind === 'text' && out[1].color).toBe('#ffffff')
  })
  it('配列でなければ空', () => {
    expect(sanitizeLayers(undefined)).toEqual([])
  })
})
