/** 1フレーム分の解析値（F-04）。シェーダーの uniform にそのまま渡す */
export interface AnalysisFrame {
  /** 低音の強さ 0〜1 */
  bass: number
  /** 中音の強さ 0〜1 */
  mid: number
  /** 高音の強さ 0〜1 */
  high: number
  /** 全体音量 0〜1 */
  level: number
}

export const SILENT_FRAME: AnalysisFrame = { bass: 0, mid: 0, high: 0, level: 0 }

/** 帯域の境目（Hz） */
export const BANDS = {
  bass: [20, 150],
  mid: [150, 2000],
  high: [2000, 16000],
} as const
