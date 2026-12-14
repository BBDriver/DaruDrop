import { describe, expect, it } from 'vitest'
import { effectiveLayers, isSceneKey, newScene, sanitizeScenes, sceneAsShader, sceneIdOf, sceneKey } from '../src/shared/scene'
import { newImageLayer, newTextLayer } from '../src/shared/layers'
import type { ShaderInfo } from '../src/shared/shader'

const img = (id: string, tex = -1) => ({ ...newImageLayer(id, `${id}.png`), tex })
const txt = (id: string) => newTextLayer(id)

describe('シーンの名前', () => {
  it('scene: を付け外しできる', () => {
    expect(sceneKey('a1')).toBe('scene:a1')
    expect(isSceneKey('scene:a1')).toBe(true)
    expect(isSceneKey('rings')).toBe(false)
    expect(isSceneKey(null)).toBe(false)
    expect(sceneIdOf('scene:a1')).toBe('a1')
  })
})

describe('effectiveLayers（出力に重ねるもの）', () => {
  const defaults = [txt('telop'), img('logo', 0)]
  it('シェーダーだけのときは既定の重ね', () => {
    expect(effectiveLayers('rings', [], defaults)).toBe(defaults)
    expect(effectiveLayers(null, [], defaults)).toBe(defaults)
  })
  it('消えたシーンは既定の重ね', () => {
    expect(effectiveLayers('scene:gone', [], defaults)).toBe(defaults)
  })
  it('既定の重ねを使わないシーンは、シーンのレイヤーだけ', () => {
    const sc = { ...newScene('s', 'rings', 'S'), withDefault: false, layers: [img('chara')] }
    expect(effectiveLayers('scene:s', [sc], defaults).map((l) => l.id)).toEqual(['chara'])
  })
  it('既定の重ねを使うシーンは、既定が手前・シーンが奥。同じ u_tex はシーンが使う', () => {
    const sc = { ...newScene('s', 'rings', 'S'), layers: [img('chara', 0)] }
    const out = effectiveLayers('scene:s', [sc], defaults)
    expect(out.map((l) => l.id)).toEqual(['telop', 'logo', 'chara'])
    expect(out.find((l) => l.id === 'logo')!.tex).toBe(-1)
    expect(out.find((l) => l.id === 'chara')!.tex).toBe(0)
    // 元の既定の重ねは書き換えない
    expect(defaults[1].tex).toBe(0)
  })
})

describe('sceneAsShader（一覧に並べるとき）', () => {
  const base = { id: 'rings', name: 'Rings', tags: ['calm'], energyRange: [0, 0.5], favorite: true, excluded: false, params: [], metaError: null } as unknown as ShaderInfo
  it('元のシェーダーのコードを使い、名前・タグ・盛り上がりはシーンのもの', () => {
    const sc = { ...newScene('s', 'rings', 'DROP'), tags: ['intense'], energyRange: [0.6, 1] as [number, number] }
    const sh = sceneAsShader(sc, base)!
    expect(sh.id).toBe('scene:s')
    expect(sh.name).toBe('DROP')
    expect(sh.tags).toEqual(['intense'])
    expect(sh.energyRange).toEqual([0.6, 1])
    expect(sh.favorite).toBe(false)
  })
  it('元のシェーダーが無ければ並べない', () => {
    expect(sceneAsShader(newScene('s', 'gone', 'X'), undefined)).toBeNull()
  })
})

describe('sanitizeScenes（保存の読み込み）', () => {
  it('壊れた値を直し、同じ id は1つだけ残す', () => {
    const out = sanitizeScenes([
      { id: 'a', shaderId: 'rings', name: '', energyRange: [0.9, 0.2], params: { x: 1, bad: 'no', c: [1, 0, 0] }, tags: ['  hot ', 3, ''] },
      { id: 'a', shaderId: 'rings' },
      { id: 'b' },
      null,
    ])
    expect(out).toHaveLength(1)
    expect(out[0].name).toBe('SCENE')
    expect(out[0].energyRange).toEqual([0.2, 0.9])
    expect(out[0].params).toEqual({ x: 1, c: [1, 0, 0] })
    expect(out[0].tags).toEqual(['hot'])
    expect(out[0].withDefault).toBe(true)
  })
  it('配列でなければ空', () => {
    expect(sanitizeScenes(undefined)).toEqual([])
  })
})
