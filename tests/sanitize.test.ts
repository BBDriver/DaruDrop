import { describe, expect, it } from 'vitest'
import { sanitize } from '../src/renderer/audio/stretch/engines'

describe('sanitize（伸縮した音の壊れた値を 0 にする）', () => {
  it('NaN・Infinity を 0 にして、数を返す', () => {
    const l = new Float32Array([0.5, NaN, -0.25, Infinity])
    const r = new Float32Array([-Infinity, 0.1, 0, 0])
    expect(sanitize([l, r])).toBe(3)
    expect([...l]).toEqual([0.5, 0, -0.25, 0])
    expect([...r]).toEqual([0, expect.closeTo(0.1, 6), 0, 0])
  })
  it('壊れた値がなければ何も変えない', () => {
    const x = new Float32Array([0.1, -0.2])
    expect(sanitize([x])).toBe(0)
    expect(x[1]).toBeCloseTo(-0.2, 6)
  })
})
