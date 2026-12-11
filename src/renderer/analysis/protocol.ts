import type { BeatGridSection } from '@shared/types'

export interface AnalyzeRequest {
  jobId: number
  samples: Float32Array
  sampleRate: number
}

export interface AnalysisResult {
  bpm: number
  beatOffsetMs: number
  beatGrid: BeatGridSection[]
  key: string | null
  /** essentia の拍の確からしさ（0〜5くらい。目安） */
  confidence: number
}

export type AnalyzeResponse =
  | { jobId: number; ok: true; result: AnalysisResult }
  | { jobId: number; ok: false; error: string }
