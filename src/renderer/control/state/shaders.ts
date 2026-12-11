import { create } from 'zustand'
import type { ShaderLibrarySnapshot } from '@shared/ipc'
import type { OutputState } from '@shared/output'
import type { ShaderInfo } from '@shared/shader'
import { makeUniforms, ShaderRenderer } from '../../gfx/ShaderRenderer'
import { useLibrary } from './library'
import { msUntilNextBar } from './player'

export interface OutputStats {
  fps: number
  width: number
  height: number
}

interface ShadersState {
  loaded: boolean
  folder: string
  list: ShaderInfo[]
  /** 出力中のシェーダー */
  currentId: string | null
  /** コンパイルエラー（id → メッセージ）。サムネイル作成時と出力画面の両方から入る */
  errors: Record<string, string>
  /** サムネイル（id → dataURL） */
  thumbnails: Record<string, string>
  output: OutputState
  stats: OutputStats | null
  /** ビートロック中、次の小節の頭で切り替える予定のシェーダー */
  pendingId: string | null

  init(): Promise<void>
  /** 出力するシェーダーを変える。ビートロック中は次の小節の頭まで待つ（now で待たない） */
  select(id: string, now?: boolean): void
  /** 前後のシェーダーへ（コンパイルエラーのものは飛ばす） */
  step(dir: 1 | -1): void
  toggleFavorite(id: string): void
  toggleExcluded(id: string): void
}

let pendingTimer: number | null = null

export const useShaders = create<ShadersState>((set, get) => {
  const applySnapshot = (snap: ShaderLibrarySnapshot): void => {
    const prev = new Map(get().list.map((s) => [s.id, s]))
    set({ folder: snap.folder, list: snap.shaders })
    // 変わったシェーダーだけサムネイルとエラーを作り直す
    const changed = snap.shaders.filter((s) => prev.get(s.id)?.source !== s.source || !get().thumbnails[s.id])
    void renderThumbnails(changed)
    // 消えたシェーダーの情報を消す
    const alive = new Set(snap.shaders.map((s) => s.id))
    set((st) => ({
      thumbnails: Object.fromEntries(Object.entries(st.thumbnails).filter(([k]) => alive.has(k))),
      errors: Object.fromEntries(Object.entries(st.errors).filter(([k]) => alive.has(k))),
    }))
    const cur = get().currentId
    if (!cur || !alive.has(cur)) {
      const first = snap.shaders.find((s) => !s.excluded) ?? snap.shaders[0]
      get().select(first?.id ?? '')
    }
  }

  return {
    loaded: false,
    folder: '',
    list: [],
    currentId: null,
    errors: {},
    thumbnails: {},
    output: { open: false, fullscreen: false, displayId: null },
    stats: null,
    pendingId: null,

    async init() {
      window.daru.shaders.onChanged(applySnapshot)
      window.daru.output.onState((output) => set({ output, stats: output.open ? get().stats : null }))
      const [snap, output] = await Promise.all([window.daru.shaders.get(), window.daru.output.getState()])
      const last = useLibrary.getState().settings.lastShaderId
      if (last && snap.shaders.some((s) => s.id === last)) set({ currentId: last })
      set({ output, loaded: true })
      applySnapshot(snap)
    },

    select(id, now = false) {
      if (pendingTimer !== null) {
        window.clearTimeout(pendingTimer)
        pendingTimer = null
      }
      if (!id) {
        set({ currentId: null, pendingId: null })
        return
      }
      const apply = (): void => {
        pendingTimer = null
        set({ pendingId: null })
        if (get().currentId === id) return
        set({ currentId: id })
        useLibrary.getState().updateSettings({ lastShaderId: id })
      }
      const wait = !now && useLibrary.getState().settings.beatLock ? msUntilNextBar() : null
      if (wait === null || get().currentId === id) {
        apply()
        return
      }
      set({ pendingId: id })
      pendingTimer = window.setTimeout(apply, wait)
    },

    step(dir) {
      const { list, errors } = get()
      // 切り替え待ちがあれば、そこから数える
      const currentId = get().pendingId ?? get().currentId
      const usable = list.filter((s) => !errors[s.id])
      if (usable.length === 0) return
      const i = usable.findIndex((s) => s.id === currentId)
      const next = usable[(i + dir + usable.length) % usable.length]
      get().select(next.id)
    },

    toggleFavorite(id) {
      const s = get().list.find((x) => x.id === id)
      if (s) void window.daru.shaders.updateMeta(id, { favorite: !s.favorite })
    },

    toggleExcluded(id) {
      const s = get().list.find((x) => x.id === id)
      if (s) void window.daru.shaders.updateMeta(id, { excluded: !s.excluded })
    },
  }
})

export function setShaderError(id: string, error: string | null): void {
  useShaders.setState((st) => {
    const errors = { ...st.errors }
    if (error) errors[id] = error
    else delete errors[id]
    return { errors }
  })
}

// ---- サムネイル（隠した小さな canvas で1枚ずつ描く。ついでにコンパイルできるか確かめる） ----

let thumbRenderer: ShaderRenderer | null = null
const THUMB_W = 240
const THUMB_H = 135

async function renderThumbnails(shaders: ShaderInfo[]): Promise<void> {
  if (shaders.length === 0) return
  if (!thumbRenderer) {
    const c = document.createElement('canvas')
    c.width = THUMB_W
    c.height = THUMB_H
    thumbRenderer = new ShaderRenderer(c, { preserveDrawingBuffer: true })
  }
  const r = thumbRenderer
  for (const s of shaders) {
    const res = r.setShader(`thumb:${s.id}:${s.mtimeMs}`, s.source)
    if (!res.ok) {
      // サムネイルは直前に描けたものを残す（出力画面も直前のシェーダーを出し続ける）
      setShaderError(s.id, res.error)
      continue
    }
    setShaderError(s.id, null)
    r.render(makeUniforms(4.2, { bass: 0.7, mid: 0.5, high: 0.4, level: 0.6 }))
    const url = (r.canvas as HTMLCanvasElement).toDataURL('image/png')
    useShaders.setState((st) => ({ thumbnails: { ...st.thumbnails, [s.id]: url } }))
    // 一度にたくさん描いて操作が固まらないよう、1枚ごとに手を離す
    await new Promise((res2) => setTimeout(res2, 0))
  }
}
