// シェーダーのセット（A-6）の書き換え。セットは settings.json の vjSets に入る
import type { VjSet } from '@shared/vjSet'
import { useLibrary } from './library'

const sets = (): VjSet[] => useLibrary.getState().settings.vjSets
const save = (vjSets: VjSet[], extra: { vjSetActive?: string | null } = {}): void => useLibrary.getState().updateSettings({ vjSets, ...extra })

/** 新しいセットを作って、使うセットにする */
export function newVjSet(): string {
  const id = `set${Date.now().toString(36)}`
  const n = sets().length + 1
  save([...sets(), { id, name: `SET ${n}`, ids: [] }], { vjSetActive: id })
  return id
}

export function renameVjSet(id: string, name: string): void {
  save(sets().map((s) => (s.id === id ? { ...s, name: name.slice(0, 40) } : s)))
}

export function deleteVjSet(id: string): void {
  const active = useLibrary.getState().settings.vjSetActive
  save(
    sets().filter((s) => s.id !== id),
    active === id ? { vjSetActive: null } : {},
  )
}

export function toggleInVjSet(setId: string, shaderId: string): void {
  save(sets().map((s) => (s.id !== setId ? s : { ...s, ids: s.ids.includes(shaderId) ? s.ids.filter((x) => x !== shaderId) : [...s.ids, shaderId] })))
}

export function setActiveVjSet(id: string | null): void {
  useLibrary.getState().updateSettings({ vjSetActive: id })
}
