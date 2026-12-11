import type { AnalysisFrame } from './analysis'
import type { BeatClock } from './beatClock'

/** 操作画面 → 出力画面（MessagePort で直接送る） */
export type ToOutput =
  | { type: 'shader'; id: string; source: string }
  | ({ type: 'frame'; clock: BeatClock | null } & AnalysisFrame)
  /** avOffsetMs：音と映像のズレ補正（＋で映像を遅らせる） */
  | { type: 'config'; renderScale: number; avOffsetMs: number }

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
