// 取り込み時の解析（F-05）を裏で行うワーカー。
// モノラル 44.1kHz の音を受け取り、essentia.js で拍の候補・BPM・キーを出し、拍グリッドを決めて返す。
import { EssentiaWASM } from 'essentia.js/dist/essentia-wasm.es.js'
import Essentia from 'essentia.js/dist/essentia.js-core.es.js'
import { detectGrid, keyFromEssentia, onsetEnvelopes } from '@shared/beatDetect'
import type { AnalyzeRequest, AnalyzeResponse } from './protocol'

let essentia: Essentia | null = null

self.onmessage = (ev: MessageEvent<AnalyzeRequest>) => {
  const { jobId, samples, sampleRate } = ev.data
  try {
    essentia ??= new Essentia(EssentiaWASM)
    const e = essentia
    const durationSec = samples.length / sampleRate
    const vec = e.arrayToVector(samples)
    let ticks: number[] = []
    let bpm = 0
    let confidence = 0
    try {
      const r = e.RhythmExtractor2013(vec, 208, 'multifeature', 40)
      ticks = Array.from(e.vectorToArray(r.ticks))
      bpm = r.bpm
      confidence = r.confidence
      r.ticks.delete()
    } catch {
      // 拍が取れない曲（無音・短すぎる）は、下で立ち上がりだけから決める
    }
    let key: string | null = null
    try {
      const k = e.KeyExtractor(vec)
      key = keyFromEssentia(k.key, k.scale)
    } catch {
      key = null
    }
    vec.delete()
    const { low, full } = onsetEnvelopes(samples, sampleRate)
    const grid = detectGrid({ ticks, bpm, low, full, durationSec })
    const res: AnalyzeResponse = { jobId, ok: true, result: { ...grid, key, confidence } }
    self.postMessage(res)
  } catch (err) {
    const res: AnalyzeResponse = { jobId, ok: false, error: String(err instanceof Error ? err.message : err) }
    self.postMessage(res)
  }
}
