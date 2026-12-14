import { describe, expect, it } from 'vitest'
import { bandEdgeHz, decaySpectrum, packSpectrum, SPECTRUM_BINS, updateSpectrum } from '../src/shared/spectrum'

const BIN_HZ = 48000 / 2048
function fft(peakHz: number, db = -40): Float32Array {
  const f = new Float32Array(1024).fill(-140)
  f[Math.round(peakHz / BIN_HZ)] = db
  return f
}

describe('spectrum（シェーダーに渡すスペクトラム）', () => {
  it('帯は 20Hz〜16kHz を対数で分ける', () => {
    expect(bandEdgeHz(0)).toBeCloseTo(20)
    expect(bandEdgeHz(SPECTRUM_BINS)).toBeCloseTo(16000)
    expect(bandEdgeHz(256)).toBeCloseTo(Math.sqrt(20 * 16000))
  })
  it('音のある周波数の帯だけが上がる（低音・高音とも）', () => {
    for (const want of [60, 5000]) {
      const hz = Math.round(want / BIN_HZ) * BIN_HZ
      const st = new Float32Array(SPECTRUM_BINS)
      for (let k = 0; k < 30; k++) updateSpectrum(fft(hz), BIN_HZ, st, 1 / 60)
      const peak = st.indexOf(Math.max(...st))
      expect(bandEdgeHz(peak)).toBeLessThan(hz * 1.15)
      expect(bandEdgeHz(peak + 1)).toBeGreaterThan(hz * 0.85)
      expect(st[peak]).toBeGreaterThan(0.8)
      expect(st[SPECTRUM_BINS - 1]).toBeLessThan(0.05)
    }
  })
  it('上がるのは速く、下がるのはゆっくり', () => {
    const st = new Float32Array(SPECTRUM_BINS)
    updateSpectrum(fft(1000), BIN_HZ, st, 1 / 60)
    const i = st.indexOf(Math.max(...st))
    const afterUp = st[i]
    expect(afterUp).toBeGreaterThan(0.4)
    updateSpectrum(new Float32Array(1024).fill(-140), BIN_HZ, st, 1 / 60)
    expect(st[i]).toBeGreaterThan(afterUp * 0.8)
    decaySpectrum(st, 1)
    expect(st[i]).toBeLessThan(0.01)
  })
  it('NaN が来ても壊れない', () => {
    const st = new Float32Array(SPECTRUM_BINS)
    updateSpectrum(new Float32Array(1024).fill(NaN), BIN_HZ, st, 1 / 60)
    expect(st.every(Number.isFinite)).toBe(true)
  })
  it('512×2 のバイト列：1行目は強さ、2行目は波形（128 が無音）', () => {
    const st = new Float32Array(SPECTRUM_BINS).fill(0.5)
    const time = new Float32Array(2048)
    time[2047] = 1
    time[2046] = -1
    const out = new Uint8Array(SPECTRUM_BINS * 2)
    packSpectrum(st, time, out)
    expect(out[0]).toBe(128)
    expect(out[SPECTRUM_BINS]).toBe(128)
    expect(out[SPECTRUM_BINS * 2 - 1]).toBe(255)
    expect(out[SPECTRUM_BINS * 2 - 2]).toBe(0)
    packSpectrum(st, null, out)
    expect(out[SPECTRUM_BINS * 2 - 1]).toBe(128)
  })
})
