import { describe, expect, it } from 'vitest'
import { BandNormalizer, bandPowerDb, rmsDb } from '../src/renderer/audio/analysis'

describe('bandPowerDb', () => {
  it('帯域内のビンだけを平均する', () => {
    const binHz = 10
    const db = new Float32Array(100).fill(-100)
    // 50〜100Hz（ビン5〜10）だけ -20dB
    for (let i = 5; i <= 10; i++) db[i] = -20
    expect(bandPowerDb(db, binHz, 50, 100)).toBeCloseTo(-20, 5)
    expect(bandPowerDb(db, binHz, 500, 900)).toBeCloseTo(-100, 5)
  })

  it('-Infinity（無音）のビンは0として扱う', () => {
    const db = new Float32Array(10).fill(-Infinity)
    expect(bandPowerDb(db, 10, 10, 50)).toBe(-Infinity)
  })
})

describe('rmsDb', () => {
  it('振幅1の矩形波は 0dB', () => {
    const s = new Float32Array(64).map((_, i) => (i % 2 ? 1 : -1))
    expect(rmsDb(s)).toBeCloseTo(0, 5)
  })
  it('無音は -Infinity', () => {
    expect(rmsDb(new Float32Array(64))).toBe(-Infinity)
  })
})

describe('BandNormalizer', () => {
  const dt = 1 / 60

  it('鳴り始めは速く上がり、止まるとゆっくり下がる', () => {
    const n = new BandNormalizer()
    let v = 0
    for (let i = 0; i < 6; i++) v = n.update(-10, dt)
    expect(v).toBeGreaterThan(0.9)
    const afterStop = n.update(-Infinity, dt)
    expect(afterStop).toBeLessThan(v)
    expect(afterStop).toBeGreaterThan(0.7)
  })

  it('音量が違う曲でも、その曲の大きい音が1近くになる', () => {
    const quiet = new BandNormalizer()
    const loud = new BandNormalizer()
    let q = 0
    let l = 0
    for (let i = 0; i < 30; i++) {
      q = quiet.update(-30, dt)
      l = loud.update(-6, dt)
    }
    expect(q).toBeGreaterThan(0.9)
    expect(l).toBeGreaterThan(0.9)
  })

  it('大きい音のあとに10dB下がると、値も下がる（脈打つ）', () => {
    const n = new BandNormalizer(30)
    for (let i = 0; i < 30; i++) n.update(-10, dt)
    let v = 0
    for (let i = 0; i < 60; i++) v = n.update(-20, dt)
    expect(v).toBeGreaterThan(0.5)
    expect(v).toBeLessThan(0.8)
  })
})
