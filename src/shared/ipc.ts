import type { ShaderVersion } from './shaderEdit'
import type { DisplayInfo, OutputState } from './output'
import type { ShaderInfo, ShaderMeta, ShaderParam } from './shader'
import type { BufferName, ChannelMap, ExtraPasses } from './passes'
import type { MediaSnapshot } from './layers'
import type { VideoCacheStatus, VideoVariant } from './videoCache'
import type { RecordMark, RecordStatus } from './recording'
import type { TransitionChoice, TransitionRecord } from './transition'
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
  /** 曲をまとめたとき（同じファイルの ID が変わった）：曲・プレイリスト・つなぎを丸ごと送り直す */
  libraryReplaced: 'library:replaced',
  settingsChanged: 'settings:changed',
  updateTrack: 'tracks:update',
  savePlaylists: 'playlists:save',
  saveSettings: 'settings:save',
  saveTransition: 'transitions:save',

  shadersGet: 'shaders:get',
  shadersChanged: 'shaders:changed',
  shadersUpdateMeta: 'shaders:updateMeta',
  shadersOpenFile: 'shaders:openFile',
  shadersOpenFolder: 'shaders:openFolder',
  shadersPickFolder: 'shaders:pickFolder',
  shadersSave: 'shaders:save',
  shadersCreate: 'shaders:create',
  shadersVersions: 'shaders:versions',
  shadersReadVersion: 'shaders:readVersion',
  shadersAddBundled: 'shaders:addBundled',

  recordStart: 'record:start',
  recordAppend: 'record:append',
  recordMark: 'record:mark',
  recordStop: 'record:stop',
  recordStatusGet: 'record:statusGet',
  /** メイン → 画面：録音の状態が変わった（止まったときなど） */
  recordStatus: 'record:status',
  recordOpenFolder: 'record:openFolder',
  recordDefaultFolder: 'record:defaultFolder',
  recordPickFolder: 'record:pickFolder',
  systemStats: 'system:stats',
  resumeSave: 'resume:save',
  resumeGet: 'resume:get',

  mediaList: 'media:list',
  mediaOpenFolder: 'media:openFolder',
  mediaPickFolder: 'media:pickFolder',
  videoCacheStatus: 'videoCache:status',
  videoCacheBegin: 'videoCache:begin',
  videoCacheAppend: 'videoCache:append',
  videoCacheFinish: 'videoCache:finish',
  videoCacheAbort: 'videoCache:abort',
  videoCacheUsage: 'videoCache:usage',
  videoCacheClear: 'videoCache:clear',
  /** 作り直しが1つ終わった（素材の相対パス） */
  videoCacheChanged: 'videoCache:changed',

  outputConnect: 'output:connect',
  outputClose: 'output:close',
  outputFullscreen: 'output:fullscreen',
  outputGetState: 'output:getState',
  outputDisplays: 'output:displays',
  outputState: 'output:state',
  /** メイン → 各画面：MessagePort の受け渡し */
  outputPort: 'output:port',

  // 画面の中に描いたタイトルバーのボタン（押した画面のウィンドウを動かす）
  windowMinimize: 'window:minimize',
  windowToggleMaximize: 'window:toggleMaximize',
  windowClose: 'window:close',
  windowIsMaximized: 'window:isMaximized',
  /** メイン → 画面：最大化の状態が変わった */
  windowMaximized: 'window:maximized',
} as const

/** 音源ファイルを読むURL。パスではなく曲IDで引くので、取り込み済みの曲しか読めない */
export const MEDIA_SCHEME = 'daru-media'
export const mediaUrl = (trackId: string): string => `${MEDIA_SCHEME}://track/${trackId}`
/** 素材フォルダのファイルを読むURL（L-1・L-2）。素材フォルダの中しか読めない */
export const assetUrl = (relPath: string): string => `${MEDIA_SCHEME}://asset/${relPath.split('/').map(encodeURIComponent).join('/')}`

export interface ShaderLibrarySnapshot {
  folder: string
  shaders: ShaderInfo[]
}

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
  /** 曲の組のつなぎを保存する。null で設定を消す。保存後の全件を返す */
  saveTransition(
    fromId: string,
    toId: string,
    choice: TransitionChoice | null,
  ): Promise<TransitionRecord[]>
  /** ドロップされた File の実パス */
  getPathForFile(file: File): string
  onImportProgress(cb: (p: ImportProgress) => void): () => void
  onTracksChanged(cb: (tracks: Track[]) => void): () => void
  onLibraryReplaced(cb: (snap: LibrarySnapshot) => void): () => void
  onSettingsChanged(cb: (settings: Settings) => void): () => void

  shaders: {
    get(): Promise<ShaderLibrarySnapshot>
    updateMeta(id: string, patch: Pick<ShaderMeta, 'favorite' | 'excluded' | 'energyRange' | 'tags'>): Promise<ShaderInfo | null>
    /** シェーダーファイルを既定のエディタで開く */
    openFile(id: string): Promise<void>
    openFolder(): Promise<void>
    /** フォルダを選んで切り替える。キャンセル時は null */
    pickFolder(): Promise<string | null>
    onChanged(cb: (snap: ShaderLibrarySnapshot) => void): () => void
    /** エディタで保存する。書く前に今のファイルを前の版として残す（E-1・E-5）。params を渡したら JSON の params も書く */
    /** passes：Image 以外のパス（null はファイルを消す）。channels：JSON の "passes"（null は消す、undefined は変えない） */
    save(id: string, source: string, params?: ShaderParam[], passes?: Partial<Record<BufferName | 'common', string | null>>, channels?: ChannelMap | null): Promise<ShaderInfo | null>
    /** 新しいシェーダーを作る（名前は英小文字・数字・- _） */
    create(name: string, source: string, meta: { name?: string; params?: ShaderParam[]; tags?: string[]; passes?: ExtraPasses; channels?: ChannelMap }): Promise<ShaderInfo>
    /** 前の版の一覧（新しい順） */
    versions(id: string): Promise<ShaderVersion[]>
    readVersion(id: string, stamp: string): Promise<{ source: string; params: ShaderParam[] | null; passes: ExtraPasses; channels: ChannelMap | null }>
    /** 同梱のシェーダーのうち、フォルダに無いものだけコピーする。コピーした数 */
    addBundled(): Promise<number>
  }

  /** 素材フォルダ（画像・フォント。アプリは読むだけ） */
  /** アプリ全体（全プロセス）のメモリ（MB）（F-7） */
  systemStats(): Promise<{ memoryMb: number; processes: number }>
  /** 続きから（F-2）：鳴らしている所を覚える（resume.json。返事は待たない） */
  saveResume(json: string): void
  getResume(): Promise<string | null>
  /** MIX の録音（F-1） */
  record: {
    start(opts: { sampleRate: number; playlistName: string | null }): Promise<RecordStatus>
    /** PCM（WAV の音の部分）を足す。返事は待たない */
    append(chunk: Uint8Array): void
    mark(m: RecordMark): Promise<void>
    stop(): Promise<RecordStatus>
    status(): Promise<RecordStatus>
    onStatus(cb: (s: RecordStatus) => void): () => void
    openFolder(): Promise<void>
    defaultFolder(): Promise<string>
    /** 保存先を選ぶ。キャンセル時は null */
    pickFolder(): Promise<string | null>
  }
  media: {
    list(): Promise<MediaSnapshot>
    openFolder(): Promise<void>
    /** フォルダを選んで切り替える。キャンセル時は null */
    pickFolder(): Promise<string | null>
  }

  /** VJ 用に作り直した動画（アプリのデータフォルダ） */
  videoCache: {
    status(file: string): Promise<VideoCacheStatus | null>
    begin(file: string, variant: VideoVariant): Promise<string>
    append(token: string, data: Uint8Array): Promise<void>
    finish(token: string, file: string, indexJson: string): Promise<void>
    abort(token: string): Promise<void>
    /** 置いてあるものの大きさ（バイト）と本数 */
    usage(): Promise<{ bytes: number; videos: number }>
    /** すべて消す（流している動画は先に元のファイルへ切り替えてから消す） */
    clear(): Promise<{ deleted: number; failed: number }>
    /** 作り直しが終わった・消した（file が '*' ならすべて） */
    onChanged(cb: (file: string) => void): () => void
  }

  output: {
    /** 出力ウィンドウを開き（開いていればそのまま）、操作画面とつなぐ */
    connect(): Promise<void>
    close(): Promise<void>
    /** on を省略すると切り替え */
    setFullscreen(on?: boolean): Promise<void>
    getState(): Promise<OutputState>
    listDisplays(): Promise<DisplayInfo[]>
    onState(cb: (s: OutputState) => void): () => void
  }

  /** このウィンドウ（OS のタイトルバーを消しているので、画面のバーから動かす） */
  window: {
    minimize(): Promise<void>
    toggleMaximize(): Promise<void>
    close(): Promise<void>
    isMaximized(): Promise<boolean>
    onMaximized(cb: (maximized: boolean) => void): () => void
  }
}
