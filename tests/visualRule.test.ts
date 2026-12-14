import { describe, expect, it } from 'vitest'
import { allowedNow, applyRule, describeRule, normalizeRule, resolveRule, sanitizeRule } from '../src/shared/visualRule'

const list = [
  { id: 'plasma', tags: ['calm', 'colorful'], excluded: false },
  { id: 'dots', tags: ['minimal'], excluded: false },
  { id: 'tunnel', tags: ['intense'], excluded: false },
  { id: 'rings', tags: ['intense', 'colorful'], excluded: false },
]
const usable = (s: (typeof list)[number]): boolean => !s.excluded
const none = new Set<string>()

describe('visualRule（曲ごとのシェーダー）', () => {
  it('指定が無ければ全部', () => {
    const r = applyRule(list, null, usable, none)
    expect(r.list).toHaveLength(4)
    expect(r.fixed).toBeNull()
  })
  it('タグで絞る・除く・1本ずつ除く', () => {
    expect(applyRule(list, { includeTags: ['colorful'] }, usable, none).list.map((s) => s.id)).toEqual(['plasma', 'rings'])
    expect(applyRule(list, { excludeTags: ['intense'] }, usable, none).list.map((s) => s.id)).toEqual(['plasma', 'dots'])
    expect(applyRule(list, { includeTags: ['colorful'], excludeIds: ['rings'] }, usable, none).list.map((s) => s.id)).toEqual(['plasma'])
  })
  it('固定はコンパイルエラーのときだけ無視する', () => {
    expect(applyRule(list, { fixed: 'tunnel' }, usable, none).fixed).toBe('tunnel')
    expect(applyRule(list, { fixed: 'tunnel' }, usable, new Set(['tunnel'])).fixed).toBeNull()
    expect(applyRule(list, { fixed: 'missing' }, usable, none).fixed).toBeNull()
  })
  it('使えるものが無くなったら全部から選ぶ（止まらない）', () => {
    const r = applyRule(list, { includeTags: ['nothing'] }, usable, none)
    expect(r.fallback).toBe(true)
    expect(r.list).toHaveLength(4)
    const all = applyRule(list.map((s) => ({ ...s, excluded: s.id === 'plasma' })), { includeTags: ['calm'] }, usable, none)
    expect(all.fallback).toBe(true)
  })
  it('曲の指定がプレイリストより優先', () => {
    expect(resolveRule({ fixed: 'a' }, { includeTags: ['calm'] }).from).toBe('track')
    expect(resolveRule({}, { includeTags: ['calm'] }).from).toBe('playlist')
    expect(resolveRule(null, null).rule).toBeNull()
  })
  it('今のシェーダーを出してよいか', () => {
    expect(allowedNow('tunnel', applyRule(list, { fixed: 'plasma' }, usable, none))).toBe(false)
    expect(allowedNow('plasma', applyRule(list, { fixed: 'plasma' }, usable, none))).toBe(true)
    expect(allowedNow('tunnel', applyRule(list, { excludeTags: ['intense'] }, usable, none))).toBe(false)
    expect(allowedNow('tunnel', applyRule(list, { includeTags: ['nothing'] }, usable, none))).toBe(true)
  })
  it('空の項目は落とし、何も無ければ null', () => {
    expect(normalizeRule({ includeTags: [], fixed: null })).toBeNull()
    expect(normalizeRule({ includeTags: ['calm', 'calm'] })).toEqual({ includeTags: ['calm'] })
    expect(sanitizeRule({ fixed: 3, includeTags: ['calm', 5] })).toEqual({ includeTags: ['calm'] })
    expect(sanitizeRule(null)).toBeNull()
    expect(sanitizeRule('x')).toBeUndefined()
  })
  it('説明', () => {
    expect(describeRule({ fixed: 'tunnel', excludeTags: ['calm'] }, (id) => id.toUpperCase())).toBe('固定：TUNNEL · calm を除く')
  })
})
