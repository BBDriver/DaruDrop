// シーンの保存・書き換え（settings.json の scenes）。画面の下書きは sceneEdit.ts が持つ
import { newScene, type Scene } from '@shared/scene'
import { useLibrary } from './library'

let seq = 0
export const newSceneId = (): string => `s${Date.now().toString(36)}${(seq++).toString(36)}`

export const scenesOf = (): Scene[] => useLibrary.getState().settings.scenes
export const findScene = (id: string): Scene | undefined => scenesOf().find((s) => s.id === id)

/** 保存する（同じ id があれば置き換え、無ければ末尾に足す） */
export function putScene(scene: Scene): void {
  const list = scenesOf()
  const next = { ...scene, updatedAt: new Date().toISOString() }
  const i = list.findIndex((s) => s.id === scene.id)
  useLibrary.getState().updateSettings({ scenes: i >= 0 ? list.map((s, k) => (k === i ? next : s)) : [...list, next] })
}

export function updateScene(id: string, patch: Partial<Scene>): void {
  const s = findScene(id)
  if (s) putScene({ ...s, ...patch })
}

export function deleteScene(id: string): void {
  useLibrary.getState().updateSettings({ scenes: scenesOf().filter((s) => s.id !== id) })
}

export function createScene(shaderId: string, name: string): Scene {
  return newScene(newSceneId(), shaderId, name)
}
