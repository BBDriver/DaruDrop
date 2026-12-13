// 曲全体の伸縮を少しずつ受け取ったとき、つなげると一度に作ったものと同じになるか
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { RubberBandInterface } from 'rubberband-wasm'
import { OutCollector, makeRubberBandStretch, stretchSoundTouch, type StretchFn } from '../src/renderer/audio/stretch/engines'

const sr = 44100
function tone(sec: number): Float32Array[] {
  const n = Math.round(sr * sec)
  const L = new Float32Array(n)
  const R = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const t = i / sr
    L[i] = Math.sin(2 * Math.PI * 220 * t) * 0.3 + (i % 22050 < 1500 ? 0.5 : 0)
    R[i] = L[i] * 0.8
  }
  return [L, R]
}

function joined(fn: StretchFn, sec: number, tempo: number): { whole: Float32Array[]; parts: Float32Array[]; calls: number } {
  const channels = tone(sec)
  const out = sec / tempo
  const plan = { segments: [{ inStart: 0, inEnd: sec, tempo, outStart: 0, outEnd: out }], outDuration: out, inEnd: sec }
  const whole = fn({ channels: channels.map((c) => c.slice()), sampleRate: sr, plan })
  const want = Math.round(out * sr)
  const parts = [new Float32Array(want), new Float32Array(want)]
  let next = 0
  let calls = 0
  const rest = fn({
    channels: channels.map((c) => c.slice()),
    sampleRate: sr,
    plan,
    onChunk: (chunk, at) => {
      expect(at).toBe(next)
      chunk.forEach((c, i) => parts[i].set(c, at))
      next = at + chunk[0].length
      calls++
    },
  })
  expect(rest).toEqual([])
  expect(next).toBe(want)
  return { whole, parts, calls }
}

describe('曲全体の伸縮を少しずつ受け取る', () => {
  it('SoundTouch：つなげると一度に作ったものと同じ', () => {
    const { whole, parts, calls } = joined(stretchSoundTouch, 12, 1.15)
    expect(calls).toBeGreaterThan(3)
    expect(parts[0]).toEqual(whole[0])
    expect(parts[1]).toEqual(whole[1])
  })

  it('Rubber Band：つなげると一度に作ったものと同じ', async () => {
    const api = await RubberBandInterface.initialize(await WebAssembly.compile(readFileSync('node_modules/rubberband-wasm/dist/rubberband.wasm')))
    const { whole, parts, calls } = joined(makeRubberBandStretch(api), 8, 0.9)
    expect(calls).toBeGreaterThan(3)
    expect(parts[0]).toEqual(whole[0])
    expect(parts[1]).toEqual(whole[1])
  })

  it('頭の遅れ（正：捨てる、負：無音を足す）', () => {
    const got: number[] = []
    const c = new OutCollector(1, 6, (ch) => got.push(...ch[0]), 100)
    c.skip = 2
    c.push([Float32Array.of(1, 2, 3, 4, 5)], 5)
    expect(c.finish()).toEqual([])
    expect(got).toEqual([3, 4, 5, 0, 0, 0])
    const d = new OutCollector(1, 5)
    d.skip = -2
    d.push([Float32Array.of(1, 2, 3, 4, 5)], 5)
    expect([...d.finish()[0]]).toEqual([0, 0, 1, 2, 3])
  })
})

describe('joinInto（途中から作った音に、頭から作った音をつなぐ）', () => {
  it('つなぎ目の手前は頭の音、範囲の中は直線で切り替え、後ろは途中の音のまま', async () => {
    const { joinInto } = await import('../src/renderer/audio/stretch/stretcher')
    const mid = new Float32Array(10).fill(1)
    joinInto(mid, new Float32Array(8).fill(0), 0, 4, 8)
    expect([...mid]).toEqual([0, 0, 0, 0, 0, 0.25, 0.5, 0.75, 1, 1])
  })
})
