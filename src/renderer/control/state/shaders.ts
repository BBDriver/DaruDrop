import { create } from 'zustand'
import { cleanTags, costAt1080 } from '@shared/shaderInfo'
import type { ShaderFade } from '../../gfx/ShaderRenderer'
import type { ShaderLibrarySnapshot } from '@shared/ipc'
import type { OutputState } from '@shared/output'
import { shaderCode, type ShaderInfo } from '@shared/shader'
import { makeUniforms, ShaderRenderer, type ParamMods, type ParamValues } from '../../gfx/ShaderRenderer'
import { useLibrary } from './library'
import { msUntilNextBar } from './player'
import { isSceneKey, sceneAsShader, sceneIdOf } from '@shared/scene'
import { findScene, updateScene } from './scenes'

export interface OutputStats {
  fps: number
  width: number
  height: number
  /** いま描いている解像度の倍率と、AUTO で下げているか（G-1） */
  scale: number
  auto: boolean
}

interface ShadersState {
  loaded: boolean
  folder: string
  /** シェーダーフォルダのシェーダーだけ */
  base: ShaderInfo[]
  /** シェーダーと、保存したシーン（id は scene:<id>）を並べたもの。オートVJ・出力はこれを使う */
  list: ShaderInfo[]
  /** 出力中のシェーダー */
  currentId: string | null
  /** コンパイルエラー（id → メッセージ）。サムネイル作成時と出力画面の両方から入る */
  errors: Record<string, string>
  /** サムネイル（id → dataURL） */
  thumbnails: Record<string, string>
  /** 1080p で描いたときの 1 フレームの時間の見込み（ms、S-7） */
  costs: Record<string, number>
  output: OutputState
  stats: OutputStats | null
  /** ビートロック中、次の小節の頭で切り替える予定のシェーダー */
  pendingId: string | null
  /** 最後の切り替えのクロスフェードの秒数（出力画面とプレビューが使う） */
  fadeSec: number
  /** 最後の切り替えの切り替え方（V-7） */
  fadeStyle: ShaderFade
  /** オートVJが一時的に動かしたパラメータ（保存しない。シェーダーが変わると消す） */
  paramShift: Record<string, ParamValues>
  /** オートVJの見た目の調整（色相のずれ・時間の速さ） */
  look: { hue: number; speed: number }
  /** LIVE CODE（G-7）で出力に送ったシェーダー。id は live:<元の id>。オートVJの候補にはしない */
  live: ShaderInfo | null
  /** LIVE CODE のシェーダーを置き換える（null で消す。出力中なら次に切り替わるまで残す） */
  setLive(info: ShaderInfo | null): void

  init(): Promise<void>
  /**
   * 出力するシェーダーを変える。ビートロック中は次の小節の頭まで待つ（now で待たない）。
   * fadeSec 秒かけてクロスフェードする（F-20）
   */
  select(id: string, now?: boolean, fadeSec?: number, fadeStyle?: ShaderFade): void
  /** パラメータの値を変えて保存する（F-18） */
  setParam(id: string, name: string, value: number | number[] | boolean): void
  /** パラメータを初期値に戻す */
  resetParams(id: string): void
  /** 盛り上がりの範囲を保存する */
  setEnergyRange(id: string, range: [number, number]): void
  /** 前後のシェーダーへ（コンパイルエラーのものは飛ばす） */
  step(dir: 1 | -1): void
  toggleFavorite(id: string): void
  toggleExcluded(id: string): void
  /** タグ（S-4）。シェーダーは同名の JSON、シーンは scenes に書く */
  setTags(id: string, tags: string[]): void
}

let pendingTimer: number | null = null

export const useShaders = create<ShadersState>((set, get) => {
  /** シェーダーとシーンを並べ直す（シェーダーフォルダが変わった・シーンを保存した） */
  const rebuild = (): void => {
    const base = get().base
    const byId = new Map(base.map((s) => [s.id, s]))
    const scenes = useLibrary.getState().settings.scenes
    const live = get().live
    const list = [...base, ...scenes.map((sc) => sceneAsShader(sc, byId.get(sc.shaderId))).filter((x): x is ShaderInfo => !!x), ...(live ? [live] : [])]
    const prev = new Map(get().list.map((s) => [s.id, s]))
    set({ list })
    // 変わったものだけサムネイルとエラーを作り直す
    const changed = list.filter((s) => !isLiveKey(s.id) && (prev.get(s.id)?.source !== s.source || !get().thumbnails[s.id]))
    void renderThumbnails(changed)
    // 消えたものの情報を消す
    const alive = new Set(list.map((s) => s.id))
    set((st) => ({
      thumbnails: Object.fromEntries(Object.entries(st.thumbnails).filter(([k]) => alive.has(k))),
      errors: Object.fromEntries(Object.entries(st.errors).filter(([k]) => alive.has(k))),
      costs: Object.fromEntries(Object.entries(st.costs).filter(([k]) => alive.has(k))),
    }))
    const cur = get().currentId
    if (!cur || !alive.has(cur)) {
      const first = list.find((s) => !s.excluded) ?? list[0]
      get().select(first?.id ?? '')
    }
  }

  const applySnapshot = (snap: ShaderLibrarySnapshot): void => {
    set({ folder: snap.folder, base: snap.shaders })
    rebuild()
  }

  return {
    loaded: false,
    folder: '',
    base: [],
    list: [],
    currentId: null,
    errors: {},
    thumbnails: {},
    costs: {},
    output: { open: false, fullscreen: false, displayId: null },
    stats: null,
    pendingId: null,
    fadeSec: 0,
    fadeStyle: 'fade',
    paramShift: {},
    look: { hue: 0, speed: 1 },
    live: null,

    setLive(info) {
      set({ live: info ? { ...info, excluded: true } : null })
      if (get().loaded) rebuild()
    },

    async init() {
      window.daru.shaders.onChanged(applySnapshot)
      useLibrary.subscribe((s, prev) => {
        if (s.settings.scenes !== prev.settings.scenes && get().loaded) rebuild()
      })
      window.daru.output.onState((output) => set({ output, stats: output.open ? get().stats : null }))
      const [snap, output] = await Promise.all([window.daru.shaders.get(), window.daru.output.getState()])
      const last = useLibrary.getState().settings.lastShaderId
      if (last && (snap.shaders.some((s) => s.id === last) || (isSceneKey(last) && findScene(sceneIdOf(last))))) set({ currentId: last })
      set({ output, loaded: true })
      applySnapshot(snap)
    },

    select(id, now = false, fadeSec = MANUAL_FADE_SEC, fadeStyle = 'fade') {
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
        set({ currentId: id, fadeSec, fadeStyle, paramShift: {} })
        if (!isLiveKey(id)) useLibrary.getState().updateSettings({ lastShaderId: id })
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
      const usable = list.filter((s) => !errors[s.id] && !isLiveKey(s.id))
      if (usable.length === 0) return
      const i = usable.findIndex((s) => s.id === currentId)
      const next = usable[(i + dir + usable.length) % usable.length]
      get().select(next.id)
    },

    setParam(id, name, value) {
      if (isSceneKey(id)) {
        const sc = findScene(sceneIdOf(id))
        if (sc) updateScene(sc.id, { params: { ...sc.params, [name]: value } })
        set((x) => ({ paramShift: Object.fromEntries(Object.entries(x.paramShift).filter(([k]) => k !== id)) }))
        return
      }
      const st = useLibrary.getState().settings
      const cur = st.shaderParams[id] ?? {}
      useLibrary.getState().updateSettings({ shaderParams: { ...st.shaderParams, [id]: { ...cur, [name]: value } } })
      // 手で動かしたら、オートVJのずらしは捨てる
      set((x) => ({ paramShift: Object.fromEntries(Object.entries(x.paramShift).filter(([k]) => k !== id)) }))
    },

    resetParams(id) {
      if (isSceneKey(id)) {
        updateScene(sceneIdOf(id), { params: {} })
        set((x) => ({ paramShift: Object.fromEntries(Object.entries(x.paramShift).filter(([k]) => k !== id)) }))
        return
      }
      const st = useLibrary.getState().settings
      const rest = { ...st.shaderParams }
      delete rest[id]
      useLibrary.getState().updateSettings({ shaderParams: rest })
      set((x) => ({ paramShift: Object.fromEntries(Object.entries(x.paramShift).filter(([k]) => k !== id)) }))
    },

    setEnergyRange(id, range) {
      if (isSceneKey(id)) return updateScene(sceneIdOf(id), { energyRange: range })
      void window.daru.shaders.updateMeta(id, { energyRange: range })
    },

    toggleFavorite(id) {
      const s = get().list.find((x) => x.id === id)
      if (s && isSceneKey(id)) return updateScene(sceneIdOf(id), { favorite: !s.favorite })
      if (s) void window.daru.shaders.updateMeta(id, { favorite: !s.favorite })
    },

    toggleExcluded(id) {
      const s = get().list.find((x) => x.id === id)
      if (s && isSceneKey(id)) return updateScene(sceneIdOf(id), { excluded: !s.excluded })
      if (s) void window.daru.shaders.updateMeta(id, { excluded: !s.excluded })
    },

    setTags(id, tags) {
      const clean = cleanTags(tags)
      if (isSceneKey(id)) return updateScene(sceneIdOf(id), { tags: clean })
      void window.daru.shaders.updateMeta(id, { tags: clean })
    },
  }
})

export const isLiveKey = (id: string | null | undefined): boolean => !!id && id.startsWith('live:')

/** 拍で動かすパラメータ（G-6） */
export function paramMods(s: ShaderInfo | undefined): ParamMods {
  const out: ParamMods = {}
  for (const p of s?.params ?? []) if (p.type === 'float' && p.mod) out[p.name] = { mod: p.mod, min: p.min ?? 0, max: p.max ?? 1 }
  return out
}

/** 出力・プレビューに渡すもの（コード・拍で動くパラメータ・解像度） */
export function renderSpec(s: ShaderInfo) {
  return { code: shaderCode(s), mods: paramMods(s), renderScale: s.renderScale ?? 1, upscale: s.upscale ?? ('linear' as const) }
}

/** 手で切り替えたときのクロスフェード（秒） */
export const MANUAL_FADE_SEC = 0.4

/** シェーダーのパラメータの値：JSON の初期値 → 保存した値 → オートVJのずらし、の順に上書き */
export function paramValues(id: string): ParamValues {
  const s = useShaders.getState().list.find((x) => x.id === id)
  if (!s) return {}
  const out: ParamValues = {}
  for (const p of s.params) out[p.name] = p.default
  Object.assign(out, savedParams(id) ?? {}, useShaders.getState().paramShift[id] ?? {})
  return out
}

/** 手で決めて保存したパラメータの値（シーンはシーンの値、シェーダーは settings.json の値） */
export function savedParams(id: string): ParamValues | undefined {
  if (isSceneKey(id)) {
    const sc = findScene(sceneIdOf(id))
    return sc && Object.keys(sc.params).length > 0 ? sc.params : undefined
  }
  return useLibrary.getState().settings.shaderParams[id]
}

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
/** 重さを測るときの大きさ（S-7） */
const COST_W = 640
const COST_H = 360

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
    const res = r.setShader(`thumb:${s.id}:${s.mtimeMs}`, shaderCode(s), 0, Object.fromEntries(s.params.map((p) => [p.name, p.default])), paramMods(s))
    if (!res.ok) {
      // サムネイルは直前に描けたものを残す（出力画面も直前のシェーダーを出し続ける）
      setShaderError(s.id, res.error)
      continue
    }
    setShaderError(s.id, null)
    const u = makeUniforms(4.2, { bass: 0.7, mid: 0.5, high: 0.4, level: 0.6 })
    // 重さ（S-7）：サムネイルより大きめに描いて測り、1080p の見込みにする
    r.resize(COST_W, COST_H)
    const cost = costAt1080(r.timeFrames(u), COST_W, COST_H)
    r.resize(THUMB_W, THUMB_H)
    r.render(u)
    const url = (r.canvas as HTMLCanvasElement).toDataURL('image/png')
    useShaders.setState((st) => ({ thumbnails: { ...st.thumbnails, [s.id]: url }, costs: { ...st.costs, [s.id]: Math.round(cost * 10) / 10 } }))
    // 一度にたくさん描いて操作が固まらないよう、1枚ごとに手を離す
    await new Promise((res2) => setTimeout(res2, 0))
  }
}
