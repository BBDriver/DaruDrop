import type {
  ImportProgress,
  ImportResult,
  LibrarySnapshot,
  Playlist,
  Settings,
  Track,
  TrackPatch,
} from './types'

export const IPC = {
  getSnapshot: 'library:getSnapshot',
  pickAndImportFolders: 'library:pickAndImportFolders',
  importPaths: 'library:importPaths',
  rescanFolders: 'library:rescanFolders',
  importProgress: 'library:importProgress',
  tracksChanged: 'library:tracksChanged',
  settingsChanged: 'settings:changed',
  updateTrack: 'tracks:update',
  savePlaylists: 'playlists:save',
  saveSettings: 'settings:save',
} as const

/** 音源ファイルを読むURL。パスではなく曲IDで引くので、取り込み済みの曲しか読めない */
export const MEDIA_SCHEME = 'daru-media'
export const mediaUrl = (trackId: string): string => `${MEDIA_SCHEME}://track/${trackId}`

/** プリロードが window.daru として公開するAPI */
export interface DaruApi {
  getSnapshot(): Promise<LibrarySnapshot>
  /** フォルダ選択ダイアログを開いて取り込む。キャンセル時は null */
  pickAndImportFolders(): Promise<ImportResult | null>
  /** ファイル・フォルダのパスを取り込む（ドラッグ＆ドロップ用） */
  importPaths(paths: string[]): Promise<ImportResult>
  /** 登録済みの音源フォルダを再スキャンする */
  rescanFolders(): Promise<ImportResult>
  updateTrack(id: string, patch: TrackPatch): Promise<Track | null>
  savePlaylists(playlists: Playlist[]): Promise<void>
  saveSettings(patch: Partial<Settings>): Promise<Settings>
  /** ドロップされた File の実パス */
  getPathForFile(file: File): string
  onImportProgress(cb: (p: ImportProgress) => void): () => void
  onTracksChanged(cb: (tracks: Track[]) => void): () => void
  onSettingsChanged(cb: (settings: Settings) => void): () => void
}
