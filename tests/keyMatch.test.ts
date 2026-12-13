import { describe, expect, it } from 'vitest'
import { matchOf } from '../src/shared/keyMatch'

const m = (a: string | null, b: string | null, ba = 128, bb = 128, max = 8) => matchOf({ camelot: a, bpm: ba }, { camelot: b, bpm: bb }, max).level

describe('MATCH 列（2曲の相性）', () => {
  it('同じ・となり・平行調は良い', () => {
    expect(m('8A', '8A')).toBe('good')
    expect(m('8A', '9A')).toBe('good')
    expect(m('12B', '1B')).toBe('good')
    expect(m('8A', '8B')).toBe('good')
  })
  it('±2・対角は近い、それ以外は離れている', () => {
    expect(m('8A', '10A')).toBe('near')
    expect(m('8A', '9B')).toBe('near')
    expect(m('8A', '2A')).toBe('far')
    expect(m('1A', '5B')).toBe('far')
  })
  it('テンポの差が上限を超えるとテンポ差、キーが分からなければ不明', () => {
    expect(m('8A', '8A', 120, 138)).toBe('tempo')
    expect(m('8A', '8A', 126, 128)).toBe('good')
    expect(m(null, '8A')).toBe('unknown')
  })
})
