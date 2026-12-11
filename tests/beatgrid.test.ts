import { describe, expect, it } from 'vitest'
import {
  addMeterMark,
  barAtMs,
  beatAtMs,
  bpmFromTaps,
  compactSections,
  msAtBar,
  msAtBeat,
  nextBarMs,
  removeSection,
  resolveGrid,
  scaleTempo,
  setBaseBpm,
  shiftGrid,
  type GridSource,
} from '../src/shared/beatgrid'

const simple: GridSource = { bpm: 120, beatOffsetMs: 250, beatGrid: [] }

describe('resolveGrid / 時刻と拍', () => {
  it('BPM が無ければ null、検出値があればそれを使う', () => {
    expect(resolveGrid({ bpm: null, beatOffsetMs: 0, beatGrid: [] })).toBeNull()
    expect(resolveGrid({ bpm: null, detectedBpm: 128, beatOffsetMs: 0, beatGrid: [] })?.sections[0].bpm).toBe(128)
  })
  it('120BPM・1拍目 250ms：拍と小節', () => {
    const g = resolveGrid(simple)!
    expect(beatAtMs(g, 250)).toBe(0)
    expect(beatAtMs(g, 750)).toBe(1)
    expect(msAtBeat(g, 8)).toBe(4250)
    const p = barAtMs(g, 2250 + 500) // 5拍目＝2小節目の2拍目
    expect(p.bar).toBe(1)
    expect(p.beatInBar).toBeCloseTo(1)
    expect(msAtBar(g, 2)).toBe(4250)
    expect(nextBarMs(g, 2250)).toBe(4250)
    // 1拍目より前は負の小節
    expect(barAtMs(g, 0).bar).toBe(-1)
  })
  it('途中から3拍子：区間の頭から小節を数え直す', () => {
    const src: GridSource = {
      bpm: 120,
      beatOffsetMs: 0,
      beatGrid: [
        { startMs: 0, bpm: 120, beatsPerBar: 4 },
        { startMs: 4000, bpm: 120, beatsPerBar: 3 }, // 8拍＝2小節のあと
      ],
    }
    const g = resolveGrid(src)!
    expect(g.sections[1].startBar).toBe(2)
    expect(g.sections[1].startBeat).toBe(8)
    expect(barAtMs(g, 4000 + 1500).bar).toBe(3) // 3拍子の2小節目
    expect(msAtBar(g, 4)).toBe(4000 + 3000)
  })
  it('途中でテンポが変わる', () => {
    const g = resolveGrid({
      bpm: 120,
      beatOffsetMs: 0,
      beatGrid: [
        { startMs: 0, bpm: 120, beatsPerBar: 4 },
        { startMs: 8000, bpm: 140, beatsPerBar: 4 },
      ],
    })!
    expect(beatAtMs(g, 8000)).toBe(16)
    expect(msAtBeat(g, 16 + 7)).toBeCloseTo(8000 + 3000)
  })
})

describe('編集', () => {
  it('ずらす・×2・÷2', () => {
    expect(shiftGrid(simple, 10)[0].startMs).toBe(260)
    expect(scaleTempo(simple, 2)[0].bpm).toBe(240)
    expect(scaleTempo(simple, 0.5)[0].bpm).toBe(60)
  })
  it('1区間・4拍子は beatGrid を空に戻す', () => {
    expect(compactSections(shiftGrid(simple, -10))).toEqual({ bpm: 120, beatOffsetMs: 240, beatGrid: [] })
  })
  it('拍子の印は一番近い拍に付き、消せる', () => {
    const secs = addMeterMark(simple, 250 + 500 * 8 + 120, 3)
    expect(secs).toHaveLength(2)
    expect(secs[1]).toEqual({ startMs: 4250, bpm: 120, beatsPerBar: 3 })
    const src = { ...simple, ...compactSections(secs) }
    expect(removeSection(src, 1)).toHaveLength(1)
  })
  it('BPM を変えると、後ろの区間は拍数を保って置き直す', () => {
    const src: GridSource = {
      bpm: 120,
      beatOffsetMs: 0,
      beatGrid: [
        { startMs: 0, bpm: 120, beatsPerBar: 4 },
        { startMs: 4000, bpm: 120, beatsPerBar: 3 },
      ],
    }
    const out = setBaseBpm(src, 60)
    expect(out[0].bpm).toBe(60)
    expect(out[1].startMs).toBe(8000)
    expect(out[1].bpm).toBe(60)
  })
  it('タップから BPM：外れた1回は無視する', () => {
    expect(bpmFromTaps([0, 500, 1000, 1500, 2000])).toBe(120)
    expect(bpmFromTaps([0, 500, 1000, 1900, 2400, 2900])).toBe(120)
    expect(bpmFromTaps([0, 500])).toBeNull()
  })
})
