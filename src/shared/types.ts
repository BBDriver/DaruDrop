import type { VisualRule } from './visualRule'
import type { TrackMv } from './mv'
import type { ShaderUsage } from './shaderInfo'
import type { VjSet } from './vjSet'
import type { Layer } from './layers'
import type { Scene } from './scene'
import type { TimelineSegment } from './timeline'
import type { PresetId, TransitionRecord } from './transition'

/** テンポ伸縮のエンジン（未決事項：聞き比べて決める） */
/** テンポ伸縮のやり方。auto：すぐ要るときは SoundTouch、時間があれば Rubber Band で作り直して差し替える */
export type TempoEngine = 'auto' | 'soundtouch' | 'rubberband'

// 要件定義「データ設計」に対応する型。ステップ1で使わない項目も先に枠だけ持っておく。

export type BpmSource = 'manual' | 'tap' | 'detected'
export type BeatOffsetSource = 'auto' | 'manual'

/** 拍子やテンポが変わる区間（F-23）。空配列なら曲全体を bpm・4拍子で扱う */
export interface BeatGridSection {
  startMs: number
  bpm: number
  beatsPerBar: number
}

/** tracks.json の1曲 */
export interface Track {
  /** ファイルサイズ＋先頭1MB＋末尾1MBのSHA-1。移動しても同じ曲と分かる */
  id: string
  filePath: string
  title: string
  artist: string
  album: string
  durationMs: number
  bpm: number | null
  bpmSource: BpmSource | null
  detectedBpm: number | null
  /** 確定したキー（手入力）。null なら detectedKey を仮の値として使う */
  key: string | null
  /** 自動判定したキーの候補 */
  detectedKey: string | null
  beatOffsetMs: number | null
  beatOffsetSource: BeatOffsetSource | null
  mixInBar: number | null
  mixOutBar: number | null
  /** 使っていない（初期の設計の名残）。曲ごとのシェーダーは visual */
  preferredShaders: string[]
  /** この曲で使うシェーダーの指定（固定・タグで絞る・除外）。無ければプレイリストの指定、それも無ければ全部 */
  visual?: VisualRule | null
  /** タイムライン：小節ごとに出すシェーダー・シーン（無い所はオートVJ） */
  timeline?: TimelineSegment[]
  /** この曲の MV（素材フォルダの動画）。曲の再生位置に合わせて流す */
  mv?: TrackMv | null
  beatGrid: BeatGridSection[]
  /** 取り込み時の解析が終わった日時（失敗も含む）。null は未解析。終わった曲は再解析しない */
  analyzedAt: string | null
  /** 解析に失敗したときの理由 */
  analysisError: string | null
  addedAt: string
  updatedAt: string
}

/** playlists.json の1件 */
export interface Playlist {
  id: string
  name: string
  trackIds: string[]
  shuffle: boolean
  /** このプレイリストで鳴らす BPM（曲 ID → BPM）。曲そのものの BPM は変えない。無ければ元のまま */
  bpmOverrides?: Record<string, number>
  /** このプレイリストの曲で使うシェーダーの既定（曲に指定があれば曲が優先） */
  visual?: VisualRule | null
  updatedAt: string
}

/** settings.json */
export interface Settings {
  /** 空文字は既定の出力デバイス */
  audioOutputDeviceId: string
  /** 0〜1 */
  masterVolume: number
  /** プレイリストの最後まで行ったら頭に戻る */
  repeat: boolean
  /** 取り込んだ音源フォルダ（再スキャン用） */
  musicFolders: string[]
  lastPlaylistId: string | null
  /** シェーダーフォルダ。空文字はアプリのデータフォルダ内の shaders */
  shaderFolder: string
  /** シェーダーファイルの保存を見て自動で読み直す */
  hotReload: boolean
  /** 出力画面を全画面にするモニター（null は操作画面と別のモニターを自動で選ぶ） */
  outputDisplayId: number | null
  /** 出力の描画解像度の倍率（重いシェーダー用に下げられる） */
  renderScale: number
  /** FPS が落ちたら自動で解像度を下げる（G-1） */
  renderAuto: boolean
  /** 自動で下げるときの下げ止まり（0.35〜1） */
  renderAutoMin: number
  /** LIVE CODE 中に、出力の映像にコードを重ねる（G-7） */
  liveCodeOverlay: boolean
  /** 重ねるコードの濃さ（0.1〜0.8） */
  liveCodeOpacity: number
  /** 重ねるコードの文字の大きさ（1080p のときの px。画面の高さに合わせて変わる） */
  liveCodeFontPx: number
  /** LIVE CODE を抜けても、次に切り替わるまでコードを残す */
  liveCodeKeep: boolean
  /** 出力画面の FPS を操作画面に表示する */
  showFps: boolean
  lastShaderId: string | null
  /** 曲の組ごとに設定していないつなぎで使うプリセット */
  /** 編集していないつなぎの種類。auto は曲に合わせて選ぶ（F-11） */
  mixDefaultPreset: PresetId | 'auto'
  /** つなぎの既定の長さ（小節） */
  mixDefaultBars: number
  /** 音と映像のズレ補正（ms）。出力デバイスの遅延に足す。＋で映像を遅らせる */
  avOffsetMs: number
  /** ビートロック（F-08） */
  beatLock: boolean
  /** ビートマッチングするテンポ差の上限（%） */
  beatMatchMaxPct: number
  /** テンポ伸縮のエンジン */
  stretchMode: TempoEngine
  /** オートVJ（F-19） */
  autoVj: boolean
  /** オートVJ：安定しているときの切り替え間隔（小節） */
  autoVjIntervalBars: number
  /** オートVJ：盛り上がりの変化とみなす割合（%） */
  autoVjChangePct: number
  /** オートVJ：静かな区間とみなす energy（0〜1） */
  autoVjQuietEnergy: number
  /** オートVJ：同じシェーダーを避ける回数 */
  autoVjAvoidRecent: number
  /** シェーダーごとのパラメータの値（F-18。シェーダーフォルダには書かない） */
  shaderParams: Record<string, Record<string, number | number[] | boolean>>
  /** マスターのイコライザ（SETTINGS › AUDIO） */
  eqEnabled: boolean
  /** 帯域ごとの dB（60Hz・150Hz・400Hz・1kHz・2.4kHz・15kHz） */
  eqGains: number[]
  /** 自分で保存したプリセット */
  eqUserPresets: { name: string; gains: number[] }[]
  /** 素材フォルダ（L-1・L-2。画像とフォント）。空文字はアプリのデータフォルダ内の media。アプリは読むだけ */
  mediaFolder: string
  /** シェーダーの上に重ねるレイヤー（上ほど手前。全曲で共通の1組） */
  layers: Layer[]
  /** 全体の仕上げ（V-5）をオートVJに任せる：ドロップでフラッシュとグリッチ、拍で少し RGB */
  fxAuto: boolean
  /** オートの仕上げの強さ 0〜1 */
  fxAutoAmount: number
  /** 保存したシーン（シェーダー＋レイヤー＋パラメータ） */
  scenes: Scene[]
  /** 映像の切り替え方（V-7）。auto は切り替えの理由に合わせて選ぶ */
  vjTransition: 'auto' | 'fade' | 'zoom' | 'glitch' | 'flash'
  /** 録音の保存先（F-1）。空文字はミュージック\DaruDrop */
  recordFolder: string
  /** 録音の WAV のビット数 */
  recordBits: 16 | 24
  /** シェーダーのセット（A-6） */
  vjSets: VjSet[]
  /** 今使っているセット。null は全部 */
  vjSetActive: string | null
  /** シェーダーを出した時刻と回数（S-9 の並べ方） */
  shaderUsage: ShaderUsage
}

export const DEFAULT_SETTINGS: Settings = {
  audioOutputDeviceId: '',
  masterVolume: 0.8,
  repeat: true,
  musicFolders: [],
  lastPlaylistId: null,
  shaderFolder: '',
  hotReload: true,
  outputDisplayId: null,
  renderScale: 1,
  renderAuto: true,
  renderAutoMin: 0.5,
  liveCodeOverlay: true,
  liveCodeOpacity: 0.35,
  liveCodeFontPx: 16,
  liveCodeKeep: false,
  showFps: true,
  lastShaderId: null,
  mixDefaultPreset: 'auto',
  mixDefaultBars: 8,
  avOffsetMs: 0,
  beatLock: false,
  beatMatchMaxPct: 8,
  stretchMode: 'auto',
  autoVj: false,
  autoVjIntervalBars: 16,
  autoVjChangePct: 30,
  autoVjQuietEnergy: 0.3,
  autoVjAvoidRecent: 3,
  shaderParams: {},
  eqEnabled: false,
  eqGains: [0, 0, 0, 0, 0, 0],
  eqUserPresets: [],
  mediaFolder: '',
  layers: [],
  fxAuto: true,
  fxAutoAmount: 0.7,
  scenes: [],
  vjTransition: 'auto',
  recordFolder: '',
  recordBits: 24,
  vjSets: [],
  vjSetActive: null,
  shaderUsage: {},
}

export interface LibrarySnapshot {
  tracks: Track[]
  playlists: Playlist[]
  settings: Settings
  transitions: TransitionRecord[]
}

/** 取り込みの進み具合 */
export interface ImportProgress {
  /** 見つかった音源ファイル数 */
  total: number
  /** 処理済み数 */
  done: number
  /** 現在処理中のファイル名 */
  current: string | null
  finished: boolean
}

export interface ImportResult {
  /** 指定したパス順に並んだ取り込み済み曲ID（重複なし） */
  trackIds: string[]
  added: number
  updated: number
  failed: { filePath: string; reason: string }[]
  /** 指定したフォルダごとの曲（プレイリストをフォルダ名で作る用）。name はフォルダ名 */
  folders: { path: string; name: string; trackIds: string[] }[]
}

/** レンダラーから書き換えてよい曲の項目 */
export type TrackPatch = Partial<
  Pick<
    Track,
    | 'title'
    | 'artist'
    | 'durationMs'
    | 'mv'
    | 'bpm'
    | 'bpmSource'
    | 'detectedBpm'
    | 'key'
    | 'detectedKey'
    | 'beatOffsetMs'
    | 'beatOffsetSource'
    | 'beatGrid'
    | 'analyzedAt'
    | 'analysisError'
    | 'visual'
    | 'timeline'
  >
>

export const AUDIO_EXTENSIONS = ['.mp3', '.flac', '.wav', '.aac', '.m4a', '.ogg', '.opus'] as const
