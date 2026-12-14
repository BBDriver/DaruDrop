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
  /** 盛り上がり 0〜1（数十秒単位でならした値。u_energy） */
  energy: number
  /** 今の大きさ 0〜1（ならさない。曲の中で一番大きいところを1とする。オートVJが小節ごとに平均する） */
  loudness: number
  /** シェーダーに渡すスペクトラムと波形（V-1。512×2 のバイト列、@shared/spectrum） */
  spectrum?: Uint8Array
}

export const SILENT_FRAME: AnalysisFrame = { bass: 0, mid: 0, high: 0, level: 0, energy: 0, loudness: 0 }

/** 帯域の境目（Hz） */
export const BANDS = {
  bass: [20, 150],
  mid: [150, 2000],
  high: [2000, 16000],
} as const
