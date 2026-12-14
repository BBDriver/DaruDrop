import type { AnalysisFrame } from './analysis'
import type { BeatClock } from './beatClock'
import type { FxState, Layer, NowPlaying } from './layers'

/** 操作画面 → 出力画面（MessagePort で直接送る） */
export type ToOutput =
  /** fadeSec：前のシェーダーからクロスフェードする秒数（0 は一瞬で切り替える）。params：パラメータの値 */
  | { type: 'shader'; id: string; source: string; fadeSec: number; params: Record<string, number | number[] | boolean> }
  /** 見た目の調整（オートVJ）。hue：色相のずれ（u_hue）、speed：時間の進む速さ（u_time） */
  | { type: 'look'; hue: number; speed: number }
  | ({ type: 'frame'; clock: BeatClock | null } & AnalysisFrame)
  /** avOffsetMs：音と映像のズレ補正（＋で映像を遅らせる） */
  | { type: 'config'; renderScale: number; avOffsetMs: number }
  /** 重ねるレイヤー（上ほど手前）と、「手で」出した時刻（L-1・L-2） */
  | { type: 'layers'; layers: Layer[]; cues: Record<string, number> }
  /** 鳴っている曲の情報（文字の {title} など・テロップ） */
  | { type: 'nowPlaying'; np: NowPlaying }
  /** 全体の仕上げ（V-5） */
  | { type: 'fx'; fx: FxState }
  /** 素材を読み直す（素材フォルダが変わった） */
  | { type: 'mediaReload' }

/** 出力画面 → 操作画面 */
export type FromOutput =
  | { type: 'ready' }
  | { type: 'stats'; fps: number; width: number; height: number }
  | { type: 'compiled'; id: string }
  | { type: 'compileError'; id: string; error: string }

/** 出力ウィンドウの状態（メインプロセスが持つ） */
export interface OutputState {
  open: boolean
  fullscreen: boolean
  /** いま出力ウィンドウがいるモニター */
  displayId: number | null
}

export interface DisplayInfo {
  id: number
  label: string
  width: number
  height: number
  scaleFactor: number
  primary: boolean
  /** 操作画面があるモニター */
  hasControl: boolean
}

/** プリロードが MessagePort を画面側へ渡すときの目印 */
export const OUTPUT_PORT_MESSAGE = 'daru:output-port'
