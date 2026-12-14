import { describe, expect, it } from 'vitest'
import { isSameSong, mergeTrack, pickBase, remapPlaylists, remapTransitions } from '../src/shared/trackMerge'
import type { Playlist, Track } from '../src/shared/types'
import type { TransitionRecord } from '../src/shared/transition'

const track = (p: Partial<Track>): Track =>
  ({
    id: 'x',
    filePath: 'D:\\Music\\a.mp3',
    title: 'A',
    artist: '',
    album: '',
    durationMs: 200000,
    bpm: null,
    bpmSource: null,
    detectedBpm: null,
    key: null,
    detectedKey: null,
    beatOffsetMs: null,
    beatOffsetSource: null,
    mixInBar: null,
    mixOutBar: null,
    preferredShaders: [],
    beatGrid: [],
    analyzedAt: null,
    analysisError: null,
    addedAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...p,
  }) as Track

describe('同じファイルの曲をまとめる', () => {
  it('同じパス（大文字小文字・区切りは問わない）で長さがほぼ同じなら同じ曲', () => {
    expect(isSameSong(track({}), track({ filePath: 'd:/music/A.MP3', durationMs: 201000 }))).toBe(true)
    expect(isSameSong(track({}), track({ durationMs: 230000 }))).toBe(false)
    expect(isSameSong(track({}), track({ filePath: 'D:\\Music\\b.mp3' }))).toBe(false)
    expect(isSameSong(track({ durationMs: 0 }), track({}))).toBe(true)
  })

  it('手で決めた・解析した値の多い方を元にし、タグとパスは新しい方にする', () => {
    const old = track({ id: 'old', bpm: 135.24, bpmSource: 'manual', key: 'F#m', analyzedAt: 'x', timeline: [{ start: 0, bars: 4, target: 's', fade: 'cut' }] })
    const dup = track({ id: 'mid', bpm: 135, analyzedAt: 'y', addedAt: '2026-12-10T00:00:00.000Z' })
    const neu = track({ id: 'new', artist: '虹ヶ咲', updatedAt: '2026-12-15T00:00:00.000Z' })
    const base = pickBase([dup, old, neu])
    expect(base.id).toBe('old')
    const m = mergeTrack(base, neu)
    expect(m).toMatchObject({ id: 'new', artist: '虹ヶ咲', bpm: 135.24, bpmSource: 'manual', key: 'F#m', addedAt: '2026-12-01T00:00:00.000Z' })
    expect(m.timeline).toHaveLength(1)
  })

  it('プレイリストの ID と BPM の変更を置き換え、同じ曲が2回にならない', () => {
    const pls: Playlist[] = [
      { id: 'p', name: 'P', trackIds: ['a', 'old', 'b', 'new'], shuffle: false, bpmOverrides: { old: 140, b: 120 }, updatedAt: '' },
      { id: 'q', name: 'Q', trackIds: ['b'], shuffle: false, updatedAt: '' },
    ]
    const r = remapPlaylists(pls, new Map([['old', 'new']]))
    expect(r.changed).toBe(true)
    expect(r.playlists[0].trackIds).toEqual(['a', 'new', 'b'])
    expect(r.playlists[0].bpmOverrides).toEqual({ new: 140, b: 120 })
    expect(r.playlists[1]).toBe(pls[1])
  })

  it('つなぎの設定の ID を置き換え、同じ組は新しく保存した方を残す', () => {
    const rec = (fromId: string, toId: string, updatedAt: string) => ({ fromId, toId, updatedAt, preset: 'auto' }) as unknown as TransitionRecord
    const r = remapTransitions([rec('old', 'b', '2026-12-01'), rec('new', 'b', '2026-12-05'), rec('a', 'old', '2026-12-02')], new Map([['old', 'new']]))
    expect(r.changed).toBe(true)
    expect(r.records.map((x) => [x.fromId, x.toId, x.updatedAt])).toEqual([
      ['new', 'b', '2026-12-05'],
      ['a', 'new', '2026-12-02'],
    ])
  })
})
