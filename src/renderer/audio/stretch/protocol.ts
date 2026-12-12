import type { TempoPlan } from '@shared/tempoPlan'
import type { StretchEngineId } from './engines'

export interface StretchRequest {
  jobId: number
  engine: StretchEngineId
  /** 計画の範囲（＋押し出し用の続き）だけを切り出した音。plan の時刻はこの切り出しの頭が 0 */
  channels: Float32Array[]
  sampleRate: number
  plan: TempoPlan
}

export type StretchResponse =
  | { jobId: number; ok: true; channels: Float32Array[]; ms: number }
  | { jobId: number; ok: false; error: string }
