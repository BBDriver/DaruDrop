// 伸縮をワーカーに頼み、結果を AudioBuffer にする。同じ頼み（曲・計画・エンジン）は使い回す
import type { TempoPlan } from '@shared/tempoPlan'
import type { StretchEngineId } from './engines'
import type { StretchRequest, StretchResponse } from './protocol'

let worker: Worker | null = null
let seq = 0
const waiting = new Map<number, (r: StretchResponse) => void>()

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./stretch.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (ev: MessageEvent<StretchResponse>) => {
      const cb = waiting.get(ev.data.jobId)
      waiting.delete(ev.data.jobId)
      cb?.(ev.data)
    }
    worker.onerror = (ev) => {
      console.warn('[stretch] ワーカーのエラー', ev.message)
      for (const [id, cb] of waiting) cb({ jobId: id, ok: false, error: ev.message || 'worker error' })
      waiting.clear()
      worker?.terminate()
      worker = null
    }
  }
  return worker
}

/** 押し出し用に、計画の後ろにも少し音を付けて渡す（秒） */
const TAIL_SEC = 1.5

export interface StretchResult {
  buffer: AudioBuffer
  ms: number
}

/** buffer の計画の範囲を伸縮した AudioBuffer を作る。plan の時刻は元の曲の中の秒 */
export function stretchBuffer(ctx: BaseAudioContext, buffer: AudioBuffer, plan: TempoPlan, engine: StretchEngineId): Promise<StretchResult> {
  const sr = buffer.sampleRate
  const from = plan.segments[0]?.inStart ?? 0
  const a = Math.max(0, Math.floor(from * sr))
  const b = Math.min(buffer.length, Math.ceil((plan.inEnd + TAIL_SEC) * sr))
  const channels: Float32Array[] = []
  for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c).slice(a, b))
  const shift = a / sr
  const local: TempoPlan = {
    outDuration: plan.outDuration,
    inEnd: plan.inEnd - shift,
    segments: plan.segments.map((s) => ({ ...s, inStart: s.inStart - shift, inEnd: s.inEnd - shift })),
  }
  const jobId = ++seq
  return new Promise((resolve, reject) => {
    waiting.set(jobId, (r) => {
      if (!r.ok) return reject(new Error(r.error))
      const out = ctx.createBuffer(r.channels.length, r.channels[0].length, sr)
      r.channels.forEach((ch, i) => out.copyToChannel(ch as Float32Array<ArrayBuffer>, i))
      resolve({ buffer: out, ms: r.ms })
    })
    const req: StretchRequest = { jobId, engine, channels, sampleRate: sr, plan: local }
    getWorker().postMessage(req, channels.map((c) => c.buffer))
  })
}
