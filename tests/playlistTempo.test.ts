import { describe, expect, it } from 'vitest'
import { barAtMs, msAtBar, resolveGrid, scaleGridTime } from '../src/shared/beatgrid'
import { parseTargetBpm, playlistTempo, withTargetBpm } from '../src/shared/playlistTempo'
import type { Playlist } from '../src/shared/types'

const pl = (o?: Record<string, number>): Playlist => ({ id: 'p', name: 'P', trackIds: ['a', 'b'], shuffle: false, updatedAt: '', ...(o ? { bpmOverrides: o } : {}) })

describe('プレイリストでの BPM の変更', () => {
  it('136 の曲を 150 にすると、倍率は 150/136', () => {
    expect(playlistTempo(pl({ a: 150 }), 'a', 136)).toBeCloseTo(150 / 136, 9)
    expect(playlistTempo(pl({ a: 150 }), 'b', 136)).toBe(1)
    expect(playlistTempo(pl(), 'a', 136)).toBe(1)
  })

  it('BPM が分からない・±25% を超える値は、元のまま（1）', () => {
    expect(playlistTempo(pl({ a: 150 }), 'a', null)).toBe(1)
    expect(playlistTempo(pl({ a: 200 }), 'a', 136)).toBe(1)
  })

  it('入力：空・元と同じなら変更を消す。範囲外・数でないものは理由を返す', () => {
    expect(parseTargetBpm('', 136)).toEqual({ ok: true, bpm: null })
    expect(parseTargetBpm('136.02', 136)).toEqual({ ok: true, bpm: null })
    expect(parseTargetBpm(' 150 ', 136)).toEqual({ ok: true, bpm: 150 })
    expect(parseTargetBpm('149.96', 136)).toEqual({ ok: true, bpm: 150 })
    expect(parseTargetBpm('171', 136).ok).toBe(false)
    expect(parseTargetBpm('101', 136).ok).toBe(false)
    expect(parseTargetBpm('abc', 136).ok).toBe(false)
    expect(parseTargetBpm('150', null).ok).toBe(false)
  })

  it('書き込み・消すと項目ごと無くなる', () => {
    const p1 = withTargetBpm(pl(), 'a', 150)
    expect(p1.bpmOverrides).toEqual({ a: 150 })
    const p2 = withTargetBpm(p1, 'a', null)
    expect('bpmOverrides' in p2).toBe(false)
  })

  it('拍グリッドを縮めても、小節と拍の番号は同じで時刻だけ 1/倍率', () => {
    const g = resolveGrid({ bpm: 120, beatOffsetMs: 500, beatGrid: [{ startMs: 500, bpm: 120, beatsPerBar: 4 }, { startMs: 64500, bpm: 140, beatsPerBar: 4 }] })!
    const t = 1.25
    const s = scaleGridTime(g, t)
    for (const bar of [-1, 0, 7, 32, 40]) expect(msAtBar(s, bar)).toBeCloseTo(msAtBar(g, bar) / t, 6)
    const p = barAtMs(s, 70000 / t)
    const q = barAtMs(g, 70000)
    expect(p.bar).toBe(q.bar)
    expect(p.beat).toBeCloseTo(q.beat, 6)
    expect(p.bpm).toBeCloseTo(q.bpm * t, 6)
  })
})
