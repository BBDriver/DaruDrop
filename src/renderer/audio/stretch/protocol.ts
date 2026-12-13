import type { TempoPlan } from '@shared/tempoPlan'
import type { StretchEngineId } from './engines'

export interface StretchRequest {
  jobId: number
  engine: StretchEngineId
  /** 計画の範囲（＋押し出し用の続き）だけを切り出した音。plan の時刻はこの切り出しの頭が 0 */
  channels: Float32Array[]
  sampleRate: number
  plan: TempoPlan
  /** できた分から少しずつ返す（chunk のメッセージ）。最後の ok には channels を付けない */
  progressive?: boolean
}

export type StretchResponse =
  | { jobId: number; ok: true; channels: Float32Array[]; ms: number }
  | { jobId: number; ok: false; error: string }
  /** 少しずつ返すとき：出力の at フレーム目からの続き */
  | { jobId: number; chunk: true; channels: Float32Array[]; at: number }
