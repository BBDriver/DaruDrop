import type { AnalysisFrame } from './analysis'
import type { MvState } from './mv'
import type { BeatClock } from './beatClock'
import type { FxState, Layer, NowPlaying } from './layers'
import type { ShaderCode } from './passes'
import type { ParamMod } from './paramMod'

/** LIVE CODE で出力に重ねるコード（G-7） */
export interface LiveCodeOverlay {
  text: string
  /** 送るたびに光らせる行（0 始まり） */
  changed: number[]
  /** 見せたい行（カーソルのある行、0 始まり）。長いコードはこの行のあたりを出す */
  focusLine: number
  opacity: number
  /** 1080p のときの文字の大きさ（px） */
  fontPx: number
}

/** 操作画面 → 出力画面（MessagePort で直接送る） */
export type ToOutput =
  /** fadeSec：前のシェーダーからクロスフェードする秒数（0 は一瞬で切り替える）。params：パラメータの値 */
  | {
      type: 'shader'
      id: string
      code: ShaderCode
      fadeSec: number
      /** 切り替え方（V-7）。省略はクロスフェード */
      fadeStyle?: 'fade' | 'zoom' | 'glitch' | 'flash'
      params: Record<string, number | number[] | boolean>
      /** 拍で動かすパラメータ（G-6） */
      mods: Record<string, { mod: ParamMod; min: number; max: number }>
      /** このシェーダーの描く解像度の倍率と引き伸ばし方（G-1） */
      renderScale: number
      upscale: 'linear' | 'nearest'
    }
  /** 見た目の調整（オートVJ）。hue：色相のずれ（u_hue）、speed：時間の進む速さ（u_time） */
  | { type: 'look'; hue: number; speed: number }
  | ({ type: 'frame'; clock: BeatClock | null } & AnalysisFrame)
  /** 鳴っている曲の MV と聞こえている位置（毎フレーム） */
  | { type: 'mv'; state: MvState }
  /** avOffsetMs：音と映像のズレ補正（＋で映像を遅らせる） */
  | { type: 'config'; renderScale: number; avOffsetMs: number; renderAuto: boolean; renderAutoMin: number }
  /** LIVE CODE で重ねるコード。null で消す */
  | { type: 'liveCode'; overlay: LiveCodeOverlay | null }
  /** 重ねるレイヤー（上ほど手前）と、「手で」出した時刻（L-1・L-2） */
  | { type: 'layers'; layers: Layer[]; cues: Record<string, number>; appear: Record<string, number> }
  /** 鳴っている曲の情報（文字の {title} など・テロップ） */
  | { type: 'nowPlaying'; np: NowPlaying }
  /** 全体の仕上げ（V-5） */
  | { type: 'fx'; fx: FxState }
  /** 聞こえている曲のキーの 3 色（V-6。9 個の数） */
  | { type: 'keyColor'; colors: number[] }
  /** 素材を読み直す（素材フォルダが変わった） */
  | { type: 'mediaReload' }
  /** 素材の入れ替え（L-7） */
  | { type: 'layerSwap'; reason: 'switch' | 'rise' }

/** 出力画面 → 操作画面 */
export type FromOutput =
  | { type: 'ready' }
  /** scale：いま描いている解像度の倍率（全体の設定・シェーダーの指定・AUTO をかけたもの） */
  | { type: 'stats'; fps: number; width: number; height: number; scale: number; auto: boolean; time: number; speed: number }
  /** いまの時間（u_time）と進む速さ。LIVE CODE 中のエディタのプレビューが合わせる（0.25 秒ごと） */
  | { type: 'clock'; time: number; speed: number }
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
