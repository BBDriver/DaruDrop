// シーン（シェーダー1本＋重ねるレイヤー＋パラメータの値を名前を付けて保存したもの）の、データの形と純粋な計算。
// シーンは settings.json に持つ（シェーダーフォルダには書かない）。オートVJ・出力では「scene:<id>」という
// シェーダーと同じ扱いの項目として並べるので、候補・曲の指定・前後の切り替えがそのまま使える
import { MAX_LAYER_TEX, sanitizeLayers, type Layer } from './layers'
import type { ShaderInfo } from './shader'

export type ParamValue = number | number[] | boolean

export interface Scene {
  id: string
  name: string
  /** 下に描くシェーダーの id */
  shaderId: string
  /** そのシェーダーのパラメータの値（書いていないものは JSON の初期値） */
  params: Record<string, ParamValue>
  /** 重ねるレイヤー（上ほど手前） */
  layers: Layer[]
  /** 既定の重ね（テロップ・ロゴ）も一緒に出す */
  withDefault: boolean
  tags: string[]
  energyRange: [number, number]
  favorite: boolean
  excluded: boolean
  updatedAt: string
}

export const SCENE_PREFIX = 'scene:'
export const sceneKey = (id: string): string => SCENE_PREFIX + id
export const isSceneKey = (key: string | null | undefined): key is string => !!key && key.startsWith(SCENE_PREFIX)
export const sceneIdOf = (key: string): string => key.slice(SCENE_PREFIX.length)

export function newScene(id: string, shaderId: string, name: string): Scene {
  return {
    id,
    name,
    shaderId,
    params: {},
    layers: [],
    withDefault: true,
    tags: [],
    energyRange: [0, 1],
    favorite: false,
    excluded: false,
    updatedAt: new Date().toISOString(),
  }
}

/** オートVJ・一覧・出力で、シェーダーと同じように扱うための項目にする（下のシェーダーが無ければ null） */
export function sceneAsShader(scene: Scene, base: ShaderInfo | undefined): ShaderInfo | null {
  if (!base) return null
  return {
    ...base,
    id: sceneKey(scene.id),
    name: scene.name,
    tags: scene.tags,
    energyRange: scene.energyRange,
    favorite: scene.favorite,
    excluded: scene.excluded,
    metaError: null,
  }
}

/**
 * 出力に重ねるレイヤー。シーンを出しているときはシーンのレイヤー（withDefault なら既定の重ねをその上に）、
 * シェーダーを出しているときは既定の重ね。u_tex0〜3 はシーンのものを優先する（既定の重ねの番号は外す）
 */
export function effectiveLayers(currentKey: string | null, scenes: Scene[], defaults: Layer[]): Layer[] {
  if (!isSceneKey(currentKey)) return defaults
  const sc = scenes.find((s) => s.id === sceneIdOf(currentKey))
  if (!sc) return defaults
  if (!sc.withDefault) return sc.layers
  const used = new Set(sc.layers.filter((l) => l.tex >= 0).map((l) => l.tex))
  const ids = new Set(sc.layers.map((l) => l.id))
  const top = defaults.filter((l) => !ids.has(l.id)).map((l) => (l.tex >= 0 && used.has(l.tex) ? { ...l, tex: -1 } : l))
  return [...top, ...sc.layers]
}

export function sanitizeScenes(raw: unknown): Scene[] {
  if (!Array.isArray(raw)) return []
  const out: Scene[] = []
  const seen = new Set<string>()
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue
    const o = r as Record<string, unknown>
    if (typeof o.id !== 'string' || !o.id || seen.has(o.id) || typeof o.shaderId !== 'string') continue
    seen.add(o.id)
    const er = Array.isArray(o.energyRange) && o.energyRange.length === 2 && o.energyRange.every((v) => typeof v === 'number') ? (o.energyRange as number[]) : [0, 1]
    const lo = Math.min(1, Math.max(0, Math.min(er[0], er[1])))
    const hi = Math.min(1, Math.max(0, Math.max(er[0], er[1])))
    const params: Record<string, ParamValue> = {}
    if (o.params && typeof o.params === 'object') {
      for (const [k, v] of Object.entries(o.params as Record<string, unknown>)) {
        if (typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || (Array.isArray(v) && v.every((x) => typeof x === 'number'))) params[k] = v as ParamValue
      }
    }
    out.push({
      id: o.id,
      name: typeof o.name === 'string' && o.name.trim() ? o.name : 'SCENE',
      shaderId: o.shaderId,
      params,
      layers: sanitizeLayers(o.layers).slice(0, 8),
      withDefault: o.withDefault !== false,
      tags: Array.isArray(o.tags) ? o.tags.filter((t): t is string => typeof t === 'string' && !!t.trim()).map((t) => t.trim()) : [],
      energyRange: [lo, hi],
      favorite: o.favorite === true,
      excluded: o.excluded === true,
      updatedAt: typeof o.updatedAt === 'string' ? o.updatedAt : new Date(0).toISOString(),
    })
  }
  return out
}

/** シェーダーに渡す番号の数（画面の選択肢に使う） */
export const SCENE_TEX = MAX_LAYER_TEX
