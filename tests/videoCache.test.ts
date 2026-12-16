import { describe, expect, it } from 'vitest'
import {
  base64ToBytes,
  bytesToBase64,
  frameIndexAt,
  isMp4Like,
  keyIndexFor,
  needsJump,
  PROXY_FILE_RE,
  proxyFileName,
  splitLoop,
  tableFromProxy,
  unwrapLoop,
  withByTime,
  type ProxyIndex,
} from '../src/shared/videoCache'

// 30fps・0.5 秒ごとにキーフレーム（15 コマごと）の 2 秒の動画
function proxy(): ProxyIndex {
  const frames: ProxyIndex['frames'] = []
  for (let i = 0; i < 60; i++) frames.push([Math.round((i / 30) * 1e6), 33333, i * 100, 100, i % 15 === 0 ? 1 : 0])
  return { version: 1, codec: 'avc1.640033', description: '', width: 1920, height: 1080, duration: 2, frames }
}

describe('コマの選び方', () => {
  const t = tableFromProxy(proxy())

  it('時刻より前で一番新しいコマを選ぶ', () => {
    expect(frameIndexAt(t, 0)).toBe(0)
    expect(frameIndexAt(t, 0.5)).toBe(15)
    expect(frameIndexAt(t, 0.51)).toBe(15)
    expect(frameIndexAt(t, 1.99)).toBe(59)
    expect(frameIndexAt(t, 5)).toBe(59)
  })

  it('最初のコマより前なら最初のコマ', () => {
    expect(frameIndexAt(t, -1)).toBe(0)
  })

  it('解き始めるのは、その時刻より前で一番近いキーフレーム', () => {
    expect(keyIndexFor(t, 0.2)).toBe(0)
    expect(keyIndexFor(t, 0.5)).toBe(15)
    expect(keyIndexFor(t, 0.99)).toBe(15)
    expect(keyIndexFor(t, 1.0)).toBe(30)
  })

  it('B フレームで解く順と出す順が違っても、出す順で選ぶ', () => {
    // 解く順：I P B B（表示は I B B P）
    const samples = [
      { cts: 0, dur: 0.1, offset: 0, size: 1, key: true },
      { cts: 0.3, dur: 0.1, offset: 1, size: 1, key: false },
      { cts: 0.1, dur: 0.1, offset: 2, size: 1, key: false },
      { cts: 0.2, dur: 0.1, offset: 3, size: 1, key: false },
    ]
    const b = withByTime(samples, 0.4)
    // 0.25 秒に出すのは cts 0.2 のコマ（解く順で 3 番）
    expect(b.byTime[frameIndexAt(b, 0.25)]).toBe(3)
    expect(keyIndexFor(b, 0.35)).toBe(0)
  })
})

describe('繰り返す動画の時刻', () => {
  it('終わりから頭へ戻るとき、次の周の頭として続ける', () => {
    // 1 周 2 秒。今 1.98 秒（0 周目）で、目標が 0.01 秒 → 2.01 秒（1 周目）
    expect(unwrapLoop(0.01, 1.98, 2)).toBeCloseTo(2.01)
    // 3 周目の途中
    expect(unwrapLoop(0.5, 6.4, 2)).toBeCloseTo(6.5)
    // ほんの少し戻る揺れは同じ周のまま
    expect(unwrapLoop(1.99, 2.005, 2)).toBeCloseTo(1.99)
  })

  it('つながった時刻を周と周の中の時刻に分ける', () => {
    expect(splitLoop(5.5, 2)).toEqual({ lap: 2, t: 1.5 })
    expect(splitLoop(0.3, 2)).toEqual({ lap: 0, t: 0.3 })
  })

  it('長さが分からないときはそのまま', () => {
    expect(unwrapLoop(1, 100, 0)).toBe(1)
    expect(splitLoop(3, 0)).toEqual({ lap: 0, t: 3 })
  })
})

describe('飛ぶかどうか', () => {
  it('ふつうに流しているときは飛ばない（解き終わった所は目標より先）', () => {
    expect(needsJump(10, 10.4, 10.03, 1)).toBe(false)
  })

  it('少し先（解き終わった所の近く）は解き進めて追う', () => {
    expect(needsJump(10, 10.4, 10.6, 1)).toBe(false)
  })

  it('解き終わった所よりずっと先なら飛ぶ', () => {
    expect(needsJump(10, 10.4, 11, 1)).toBe(true)
  })

  it('戻ったら飛ぶ。ほんの少しの戻りは飛ばない', () => {
    expect(needsJump(10, 10.4, 9, 1)).toBe(true)
    expect(needsJump(10, 10.4, 9.9, 1)).toBe(false)
  })

  it('速く流しているときは、その分だけ先まで追う', () => {
    expect(needsJump(10, 10.4, 10.8, 1)).toBe(true)
    expect(needsJump(10, 10.4, 10.8, 2)).toBe(false)
  })
})

describe('作り直したファイルの名前など', () => {
  it('名前の形', () => {
    expect(proxyFileName('0123456789abcdef', 'full', 'bin')).toBe('0123456789abcdef.full.bin')
    expect(PROXY_FILE_RE.test('0123456789abcdef.prev.json')).toBe(true)
    expect(PROXY_FILE_RE.test('../settings.json')).toBe(false)
    expect(PROXY_FILE_RE.test('0123456789abcdef.full.bin.part')).toBe(false)
  })

  it('MP4 系だけ自前で解く', () => {
    expect(isMp4Like('a/MV.mp4')).toBe(true)
    expect(isMp4Like('MV.MOV')).toBe(true)
    expect(isMp4Like('clip.webm')).toBe(false)
  })

  it('base64 の行き来', () => {
    const b = new Uint8Array([0, 1, 2, 250, 255, 128])
    expect([...base64ToBytes(bytesToBase64(b))]).toEqual([...b])
  })
})
