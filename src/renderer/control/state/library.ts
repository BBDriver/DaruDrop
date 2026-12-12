import { create } from 'zustand'
import {
  DEFAULT_SETTINGS,
  type ImportProgress,
  type ImportResult,
  type Playlist,
  type Settings,
  type Track,
} from '@shared/types'
import { transitionKey, type TransitionChoice, type TransitionRecord } from '@shared/transition'

export type LibraryView = { kind: 'playlist'; id: string } | { kind: 'all' }

interface LibraryState {
  loaded: boolean
  tracks: Record<string, Track>
  playlists: Playlist[]
  settings: Settings
  /** 曲の組（transitionKey）ごとのつなぎ */
  transitions: Record<string, TransitionRecord>
  view: LibraryView
  importProgress: ImportProgress | null
  lastImport: ImportResult | null
  error: string | null

  init(): Promise<void>
  setView(view: LibraryView): void
  createPlaylist(name?: string, trackIds?: string[]): string
  renamePlaylist(id: string, name: string): void
  deletePlaylist(id: string): void
  setPlaylistTracks(id: string, trackIds: string[]): void
  addTracksToPlaylist(id: string, trackIds: string[]): void
  removeTrackFromPlaylist(id: string, trackId: string): void
  setPlaylistShuffle(id: string, shuffle: boolean): void
  /** フォルダ選択→取り込み。プレイリストを開いていればそこへ追加 */
  importFolders(): Promise<void>
  /** ドロップされたパスを取り込む。targetPlaylistId があればそこへ追加 */
  importDropped(paths: string[], targetPlaylistId: string | null): Promise<void>
  rescan(): Promise<void>
  updateSettings(patch: Partial<Settings>): void
  /** 曲の組のつなぎを保存する。null で既定のつなぎ方に戻す */
  setTransition(fromId: string, toId: string, choice: TransitionChoice | null): void
  /**
   * 曲の組のつなぎを一部だけ変える（今の値に重ねる）。種類か長さを変えたら、編集した線は捨ててプリセットの線に戻す
   */
  updateTransition(fromId: string, toId: string, patch: Partial<TransitionChoice>, base?: TransitionChoice): void
  clearError(): void
}

function toTransitionMap(list: TransitionRecord[]): Record<string, TransitionRecord> {
  const m: Record<string, TransitionRecord> = {}
  for (const t of list) m[transitionKey(t.fromId, t.toId)] = t
  return m
}

/** 曲の組のつなぎ方：保存した設定があればそれ、なければ SETTINGS の既定 */
export function resolveTransition(
  fromId: string,
  toId: string,
  state: Pick<LibraryState, 'transitions' | 'settings'> = useLibrary.getState(),
): TransitionChoice & { saved: boolean; auto?: boolean } {
  const rec = state.transitions[transitionKey(fromId, toId)]
  if (rec) {
    const { fromId: _f, toId: _t, updatedAt: _u, ...choice } = rec
    return { ...choice, saved: true }
  }
  const def = state.settings.mixDefaultPreset
  // AUTO は再生側（player.ts）で曲を見て決める。ここでは仮の値
  if (def === 'auto') return { preset: 'fade', lengthBars: state.settings.mixDefaultBars, saved: false, auto: true }
  return { preset: def, lengthBars: state.settings.mixDefaultBars, saved: false }
}

const now = (): string => new Date().toISOString()
const newId = (): string => crypto.randomUUID()

function uniq(ids: string[]): string[] {
  return [...new Set(ids)]
}

export const useLibrary = create<LibraryState>((set, get) => {
  /** プレイリストを書き換えて保存する */
  const commitPlaylists = (playlists: Playlist[]): void => {
    set({ playlists })
    void window.daru.savePlaylists(playlists)
  }
  const patchPlaylist = (id: string, fn: (p: Playlist) => Playlist): void => {
    commitPlaylists(get().playlists.map((p) => (p.id === id ? { ...fn(p), updatedAt: now() } : p)))
  }

  /** 取り込み結果を受け取って、必要ならプレイリストへ追加する */
  const afterImport = (result: ImportResult, target: string | null, folderName?: string): void => {
    set({ lastImport: result })
    if (result.trackIds.length === 0) return
    if (target) {
      get().addTracksToPlaylist(target, result.trackIds)
    } else if (get().playlists.length === 0) {
      // まだプレイリストが無いなら、取り込んだ曲で1つ作る
      const id = get().createPlaylist(folderName ?? 'Playlist 1', result.trackIds)
      get().setView({ kind: 'playlist', id })
    }
  }

  const currentPlaylistTarget = (): string | null => {
    const v = get().view
    return v.kind === 'playlist' ? v.id : null
  }

  return {
    loaded: false,
    tracks: {},
    playlists: [],
    settings: DEFAULT_SETTINGS,
    transitions: {},
    view: { kind: 'all' },
    importProgress: null,
    lastImport: null,
    error: null,

    async init() {
      const snap = await window.daru.getSnapshot()
      const tracks: Record<string, Track> = {}
      for (const t of snap.tracks) tracks[t.id] = t
      const last = snap.settings.lastPlaylistId
      const view: LibraryView =
        last && snap.playlists.some((p) => p.id === last)
          ? { kind: 'playlist', id: last }
          : snap.playlists[0]
            ? { kind: 'playlist', id: snap.playlists[0].id }
            : { kind: 'all' }
      set({
        loaded: true,
        tracks,
        playlists: snap.playlists,
        settings: snap.settings,
        transitions: toTransitionMap(snap.transitions),
        view,
      })

      window.daru.onTracksChanged((changed) => {
        set((s) => {
          const next = { ...s.tracks }
          for (const t of changed) next[t.id] = t
          return { tracks: next }
        })
      })
      window.daru.onImportProgress((p) => set({ importProgress: p.finished ? null : p }))
      window.daru.onSettingsChanged((settings) => set({ settings }))
    },

    setView(view) {
      set({ view })
      if (view.kind === 'playlist') get().updateSettings({ lastPlaylistId: view.id })
    },

    createPlaylist(name, trackIds = []) {
      const n = get().playlists.length + 1
      const p: Playlist = {
        id: newId(),
        name: name?.trim() || `Playlist ${n}`,
        trackIds: uniq(trackIds),
        shuffle: false,
        updatedAt: now(),
      }
      commitPlaylists([...get().playlists, p])
      return p.id
    },

    renamePlaylist(id, name) {
      const trimmed = name.trim()
      if (!trimmed) return
      patchPlaylist(id, (p) => ({ ...p, name: trimmed }))
    },

    deletePlaylist(id) {
      const rest = get().playlists.filter((p) => p.id !== id)
      commitPlaylists(rest)
      const v = get().view
      if (v.kind === 'playlist' && v.id === id) {
        get().setView(rest[0] ? { kind: 'playlist', id: rest[0].id } : { kind: 'all' })
      }
    },

    setPlaylistTracks(id, trackIds) {
      patchPlaylist(id, (p) => ({ ...p, trackIds: uniq(trackIds) }))
    },

    addTracksToPlaylist(id, trackIds) {
      patchPlaylist(id, (p) => ({ ...p, trackIds: uniq([...p.trackIds, ...trackIds]) }))
    },

    removeTrackFromPlaylist(id, trackId) {
      patchPlaylist(id, (p) => ({ ...p, trackIds: p.trackIds.filter((t) => t !== trackId) }))
    },

    setPlaylistShuffle(id, shuffle) {
      patchPlaylist(id, (p) => ({ ...p, shuffle }))
    },

    async importFolders() {
      try {
        const target = currentPlaylistTarget()
        const result = await window.daru.pickAndImportFolders()
        if (result) afterImport(result, target, 'Playlist 1')
      } catch (e) {
        set({ error: `取り込みに失敗しました：${(e as Error).message}`, importProgress: null })
      }
    },

    async importDropped(paths, targetPlaylistId) {
      if (paths.length === 0) return
      try {
        const result = await window.daru.importPaths(paths)
        afterImport(result, targetPlaylistId)
      } catch (e) {
        set({ error: `取り込みに失敗しました：${(e as Error).message}`, importProgress: null })
      }
    },

    async rescan() {
      try {
        const result = await window.daru.rescanFolders()
        set({ lastImport: result })
      } catch (e) {
        set({ error: `再スキャンに失敗しました：${(e as Error).message}`, importProgress: null })
      }
    },

    updateTransition(fromId, toId, patch, base) {
      // base：画面に出ている今の値（AUTO で選んだものなど）。無ければ保存した値か既定
      const { saved: _s, auto: _a, ...fallback } = resolveTransition(fromId, toId, get())
      const cur: TransitionChoice = base ?? fallback
      const next: TransitionChoice = { ...cur, ...patch }
      if ((patch.preset !== undefined && patch.preset !== cur.preset) || (patch.lengthBars !== undefined && patch.lengthBars !== cur.lengthBars)) {
        if (!('custom' in patch)) delete next.custom
      }
      get().setTransition(fromId, toId, next)
    },

    setTransition(fromId, toId, choice) {
      const key = transitionKey(fromId, toId)
      const next = { ...get().transitions }
      if (choice) {
        next[key] = { ...choice, fromId, toId, updatedAt: now() }
      } else {
        delete next[key]
      }
      set({ transitions: next })
      void window.daru
        .saveTransition(fromId, toId, choice)
        .then((all) => set({ transitions: toTransitionMap(all) }))
        .catch((e) => set({ error: `つなぎを保存できませんでした: ${String(e)}` }))
    },

    updateSettings(patch) {
      set({ settings: { ...get().settings, ...patch } })
      void window.daru.saveSettings(patch)
    },

    clearError() {
      set({ error: null })
    },
  }
})

export function playlistDurationMs(p: Playlist, tracks: Record<string, Track>): number {
  return p.trackIds.reduce((sum, id) => sum + (tracks[id]?.durationMs ?? 0), 0)
}
