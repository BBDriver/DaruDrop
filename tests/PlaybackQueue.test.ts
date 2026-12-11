import { describe, expect, it } from 'vitest'
import { PlaybackQueue, shuffled } from '../src/renderer/audio/PlaybackQueue'

/** 再現できる乱数 */
function seeded(seed: number): () => number {
  let s = seed
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296
    return s / 4294967296
  }
}

const ids = ['a', 'b', 'c', 'd', 'e']

describe('PlaybackQueue（リスト順）', () => {
  it('先頭から順に進み、末尾で止まる', () => {
    const q = new PlaybackQueue(ids, false)
    const played: (string | null)[] = []
    for (let i = 0; i < 6; i++) played.push(q.advance(false))
    expect(played).toEqual(['a', 'b', 'c', 'd', 'e', null])
  })

  it('repeat なら末尾の次は先頭', () => {
    const q = new PlaybackQueue(ids, false)
    q.jumpTo('e')
    expect(q.peekNext(true)).toBe('a')
    expect(q.advance(true)).toBe('a')
  })

  it('back で前の曲に戻る', () => {
    const q = new PlaybackQueue(ids, false)
    q.jumpTo('c')
    expect(q.back()).toBe('b')
    expect(q.upcoming()).toEqual(['c', 'd', 'e'])
  })

  it('並べ替えても今の曲の位置を保つ', () => {
    const q = new PlaybackQueue(ids, false)
    q.jumpTo('b')
    q.setTrackIds(['e', 'b', 'a', 'c', 'd'])
    expect(q.current).toBe('b')
    expect(q.upcoming()).toEqual(['a', 'c', 'd'])
  })

  it('再生中の曲が消えたら、元の次の曲から続ける', () => {
    const q = new PlaybackQueue(ids, false)
    q.jumpTo('b')
    q.setTrackIds(['a', 'c', 'd', 'e'])
    expect(q.advance(false)).toBe('c')
  })
})

describe('PlaybackQueue（シャッフル）', () => {
  it('全曲を1回ずつ流し、起点の曲が先頭', () => {
    const q = new PlaybackQueue(ids, true, seeded(1))
    q.jumpTo('c')
    const order = [q.current, ...q.upcoming()]
    expect(order[0]).toBe('c')
    expect([...order].sort()).toEqual([...ids].sort())
  })

  it('一周したら混ぜ直し、直前の曲が続けて流れない', () => {
    for (let seed = 1; seed < 30; seed++) {
      const q = new PlaybackQueue(ids, true, seeded(seed))
      let last: string | null = null
      for (let i = 0; i < ids.length; i++) last = q.advance(true)
      const first = q.advance(true)
      expect(first).not.toBe(last)
    }
  })

  it('途中で曲を足すと未再生側に入る', () => {
    const q = new PlaybackQueue(ids, true, seeded(3))
    q.advance(false)
    q.advance(false)
    const played = [q.current]
    q.setTrackIds([...ids, 'f'])
    expect(q.upcoming()).toContain('f')
    expect(q.upcoming()).not.toContain(played[0])
    expect(q.upcoming().length).toBe(4)
  })

  it('シャッフルを切るとリスト順に戻り、今の曲から続く', () => {
    const q = new PlaybackQueue(ids, true, seeded(5))
    q.jumpTo('c')
    q.setShuffle(false)
    expect(q.current).toBe('c')
    expect(q.upcoming()).toEqual(['d', 'e'])
  })
})

describe('shuffled', () => {
  it('要素を失わない', () => {
    expect(shuffled(ids, seeded(9)).sort()).toEqual([...ids].sort())
  })
})
