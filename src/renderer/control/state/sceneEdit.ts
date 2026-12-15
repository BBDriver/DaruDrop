// SCENES・OVERLAY 画面の下書き。編集はここだけで行い、SAVE するまで出力（settings.json）には触れない
import { create } from 'zustand'
import { wallMs } from '@shared/beatClock'
import { MAX_LAYERS, newImageLayer, newTextLayer, newMvLayer, newVideoLayer, type Layer, type MediaFile } from '@shared/layers'
import { isSceneKey, sceneIdOf, sceneKey, type Scene } from '@shared/scene'
import { useLibrary } from './library'
import { MANUAL_FADE_SEC, useShaders } from './shaders'
import { createScene, deleteScene, findScene, newSceneId, putScene } from './scenes'

export type EditTarget = 'scene' | 'overlay'

interface Draft {
  /** 編集中のシーン。overlay では layers だけを使う（shaderId はプレビューに使うシェーダー。保存しない） */
  scene: Scene
  /** 保存してある内容（未保存か見分ける） */
  saved: string
  /** まだ一度も保存していない新しいシーン */
  isNew: boolean
}

interface SceneEditState {
  scene: Draft | null
  overlay: Draft | null
  /** 画面ごとに選んでいるレイヤー */
  selected: Record<EditTarget, string | null>
  /** プレビューの「今出す」（出力には出ない） */
  cues: Record<string, number>
}

export const useSceneEdit = create<SceneEditState>(() => ({ scene: null, overlay: null, selected: { scene: null, overlay: null }, cues: {} }))

const keyOf = (s: Scene, target: EditTarget): string => JSON.stringify(target === 'overlay' ? s.layers : { ...s, updatedAt: '' })

export function isDirty(target: EditTarget): boolean {
  const d = useSceneEdit.getState()[target]
  return !!d && (d.isNew || keyOf(d.scene, target) !== d.saved)
}

/** 下書きのシェーダー（無ければ出力中のものかフォルダの最初） */
function defaultShaderId(): string {
  const sh = useShaders.getState()
  const cur = sh.currentId
  if (cur && !isSceneKey(cur)) return cur
  if (isSceneKey(cur)) {
    const sc = findScene(sceneIdOf(cur))
    if (sc) return sc.shaderId
  }
  return sh.base[0]?.id ?? ''
}

export function openScene(id: string): void {
  const sc = findScene(id)
  if (!sc) return
  useSceneEdit.setState((s) => ({ scene: { scene: sc, saved: keyOf(sc, 'scene'), isNew: false }, selected: { ...s.selected, scene: null } }))
}

export function newSceneDraft(): void {
  const n = useLibrary.getState().settings.scenes.length + 1
  const sc = createScene(defaultShaderId(), `SCENE ${String(n).padStart(2, '0')}`)
  useSceneEdit.setState((s) => ({ scene: { scene: sc, saved: keyOf(sc, 'scene'), isNew: true }, selected: { ...s.selected, scene: null } }))
}

/** OVERLAY を開く（下書きが無いとき・保存済みに戻すとき） */
export function openOverlay(): void {
  const layers = useLibrary.getState().settings.layers
  const prev = useSceneEdit.getState().overlay
  const sc = createScene(prev?.scene.shaderId ?? defaultShaderId(), 'OVERLAY')
  sc.layers = layers
  useSceneEdit.setState((s) => ({ overlay: { scene: sc, saved: keyOf(sc, 'overlay'), isNew: false }, selected: { ...s.selected, overlay: null } }))
}

export function patchDraft(target: EditTarget, patch: Partial<Scene>): void {
  useSceneEdit.setState((s) => {
    const d = s[target]
    return d ? { [target]: { ...d, scene: { ...d.scene, ...patch } } } : s
  })
}

const layersOf = (target: EditTarget): Layer[] => useSceneEdit.getState()[target]?.scene.layers ?? []
const setLayers = (target: EditTarget, layers: Layer[]): void => patchDraft(target, { layers })
const select = (target: EditTarget, id: string | null): void => useSceneEdit.setState((s) => ({ selected: { ...s.selected, [target]: id } }))
export const selectLayer = select

let seq = 0
const newLayerId = (): string => `l${Date.now().toString(36)}${(seq++).toString(36)}`

export function addImageLayer(target: EditTarget, file: string): void {
  const ls = layersOf(target)
  if (ls.length >= MAX_LAYERS) return
  const l = newImageLayer(newLayerId(), file)
  setLayers(target, [l, ...ls])
  select(target, l.id)
}

/** 動画（L-3）。横の .json の BPM・小節を写す。シーンでは画面いっぱい、既定の重ねでは小さめ */
export function addVideoLayer(target: EditTarget, f: MediaFile): void {
  const ls = layersOf(target)
  if (ls.length >= MAX_LAYERS) return
  const meta: { bpm?: number; bars?: number } = {}
  if (f.bpm) meta.bpm = f.bpm
  if (f.bars) meta.bars = f.bars
  const l = newVideoLayer(newLayerId(), f.path, meta)
  setLayers(target, [target === 'scene' ? l : { ...l, scale: 0.35, x: 0.7, y: 0.65 }, ...ls])
  select(target, l.id)
}

export function addTextLayer(target: EditTarget): void {
  const ls = layersOf(target)
  if (ls.length >= MAX_LAYERS) return
  const l = newTextLayer(newLayerId())
  // シーンの文字は、曲の情報のテロップより決めの文字が多いので、真ん中に大きく出す
  const sl: Layer = target === 'scene' ? { ...l, text: 'SEVENTH HAVEN', name: '文字', show: 'always', alignLeft: false, bg: false, x: 0, y: 0, scale: 0.18 } : l
  setLayers(target, [sl, ...ls])
  select(target, sl.id)
}

/** 鳴っている曲の MV のレイヤー。いちばん奥に置く（上に文字・画像を重ねやすいように） */
export function addMvLayer(target: EditTarget): void {
  const ls = layersOf(target)
  if (ls.length >= MAX_LAYERS || ls.some((l) => l.kind === 'mv')) return
  const l = newMvLayer(newLayerId())
  setLayers(target, [...ls, l])
  select(target, l.id)
}

export function updateLayer(target: EditTarget, id: string, patch: Partial<Layer>): void {
  let ls = layersOf(target).map((l) => (l.id === id ? ({ ...l, ...patch } as Layer) : l))
  // シェーダーに渡す番号は1つのレイヤーだけ（同じ番号を選んだら、ほかのものは外す）
  if (patch.tex !== undefined && patch.tex >= 0) ls = ls.map((l) => (l.id !== id && l.tex === patch.tex ? { ...l, tex: -1 } : l))
  setLayers(target, ls)
}

export function removeLayer(target: EditTarget, id: string): void {
  setLayers(target, layersOf(target).filter((l) => l.id !== id))
  if (useSceneEdit.getState().selected[target] === id) select(target, null)
}

/** dir：-1 で手前へ、+1 で奥へ */
export function moveLayer(target: EditTarget, id: string, dir: -1 | 1): void {
  const ls = [...layersOf(target)]
  const i = ls.findIndex((l) => l.id === id)
  const j = i + dir
  if (i < 0 || j < 0 || j >= ls.length) return
  ;[ls[i], ls[j]] = [ls[j], ls[i]]
  setLayers(target, ls)
}

/** プレビューだけで文字を今出す */
export function cueDraftLayer(id: string): void {
  useSceneEdit.setState((s) => ({ cues: { ...s.cues, [id]: wallMs() } }))
}

export function saveDraft(target: EditTarget): void {
  const d = useSceneEdit.getState()[target]
  if (!d) return
  if (target === 'overlay') {
    useLibrary.getState().updateSettings({ layers: d.scene.layers })
  } else {
    putScene(d.scene)
  }
  useSceneEdit.setState({ [target]: { ...d, saved: keyOf(d.scene, target), isNew: false } })
}

export function revertDraft(target: EditTarget): void {
  const d = useSceneEdit.getState()[target]
  if (!d) return
  if (target === 'overlay') return openOverlay()
  if (d.isNew) {
    useSceneEdit.setState({ scene: null })
    return
  }
  openScene(d.scene.id)
}

/** 保存して出力に出す */
export function sceneOnAir(): void {
  const d = useSceneEdit.getState().scene
  if (!d) return
  saveDraft('scene')
  useShaders.getState().select(sceneKey(d.scene.id), true, MANUAL_FADE_SEC)
}

export function duplicateDraft(): void {
  const d = useSceneEdit.getState().scene
  if (!d) return
  const sc: Scene = { ...d.scene, id: newSceneId(), name: `${d.scene.name} COPY`, favorite: false }
  useSceneEdit.setState({ scene: { scene: sc, saved: keyOf(sc, 'scene'), isNew: true } })
}

export function deleteDraft(): void {
  const d = useSceneEdit.getState().scene
  if (!d) return
  if (!d.isNew) deleteScene(d.scene.id)
  useSceneEdit.setState({ scene: null })
}
