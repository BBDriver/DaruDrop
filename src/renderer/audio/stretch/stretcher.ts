// 伸縮をワーカーに頼み、結果を AudioBuffer にする。同じ頼み（曲・計画・エンジン）は使い回す
import type { TempoPlan } from '@shared/tempoPlan'
import type { StretchEngineId } from './engines'
import type { StretchRequest, StretchResponse } from './protocol'

let worker: Worker | null = null
let seq = 0
type FinalResponse = Exclude<StretchResponse, { chunk: true }>
const waiting = new Map<number, (r: FinalResponse) => void>()

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./stretch.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (ev: MessageEvent<StretchResponse>) => {
      const d = ev.data
      if ('chunk' in d) return
      const cb = waiting.get(d.jobId)
      waiting.delete(d.jobId)
      cb?.(d)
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

/** 計画の範囲（＋押し出し用の続き）を切り出し、計画の時刻を切り出しの頭からに直す */
function cutOut(buffer: AudioBuffer, plan: TempoPlan): { channels: Float32Array[]; local: TempoPlan } {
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
  return { channels, local }
}

/** buffer の計画の範囲を伸縮した AudioBuffer を作る。plan の時刻は元の曲の中の秒 */
export function stretchBuffer(ctx: BaseAudioContext, buffer: AudioBuffer, plan: TempoPlan, engine: StretchEngineId): Promise<StretchResult> {
  const sr = buffer.sampleRate
  const { channels, local } = cutOut(buffer, plan)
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

/**
 * 少しずつできていく伸縮の音（曲全体を伸縮するとき）。頭ができたらすぐ鳴らし、続きは鳴らしながら作る。
 * ジョブごとに専用のワーカーで作る（ほかの伸縮の後ろで待たない。やめるときはワーカーごと止める）
 */
export interface GrowingBuffer {
  readonly sampleRate: number
  /** でき上がりの長さ（フレーム） */
  readonly length: number
  /** でき上がりの長さ（秒） */
  readonly duration: number
  /** できているフレーム数 */
  readonly available: number
  readonly finished: boolean
  /** できている頭の部分（でき上がっていれば全体） */
  prefix(): AudioBuffer
  /** frames フレームまでできるのを待つ（失敗・取りやめで reject） */
  waitFor(frames: number): Promise<void>
  /** できた分が増えたら呼ぶ（戻り値で解除） */
  onProgress(cb: () => void): () => void
  readonly done: Promise<AudioBuffer>
  cancel(): void
}

export function stretchGrowing(ctx: BaseAudioContext, buffer: AudioBuffer, plan: TempoPlan, engine: StretchEngineId): GrowingBuffer {
  const sr = buffer.sampleRate
  const { channels, local } = cutOut(buffer, plan)
  const nch = channels.length
  const length = Math.round(plan.outDuration * sr)
  let master: Float32Array[] | null = Array.from({ length: nch }, () => new Float32Array(length))
  let available = 0
  let full: AudioBuffer | null = null
  let error: Error | null = null
  const listeners = new Set<() => void>()
  let waiters: { frames: number; resolve: () => void; reject: (e: Error) => void }[] = []
  let resolveDone!: (b: AudioBuffer) => void
  let rejectDone!: (e: Error) => void
  const done = new Promise<AudioBuffer>((res, rej) => {
    resolveDone = res
    rejectDone = rej
  })
  done.catch(() => {})
  const t0 = performance.now()
  const w = new Worker(new URL('./stretch.worker.ts', import.meta.url), { type: 'module' })

  const notify = (): void => {
    waiters = waiters.filter((x) => {
      if (available < Math.min(x.frames, length)) return true
      x.resolve()
      return false
    })
    for (const cb of [...listeners]) cb()
  }
  const fail = (e: Error): void => {
    if (full || error) return
    error = e
    w.terminate()
    master = null
    for (const x of waiters) x.reject(e)
    waiters = []
    rejectDone(e)
    listeners.clear()
  }

  w.onmessage = (ev: MessageEvent<StretchResponse>) => {
    const d = ev.data
    if (error || full || !master) return
    if ('chunk' in d) {
      d.channels.forEach((c, i) => master![i].set(c.subarray(0, Math.max(0, length - d.at)), d.at))
      available = Math.min(length, d.at + d.channels[0].length)
      notify()
      return
    }
    w.terminate()
    if (!d.ok) return fail(new Error(d.error))
    const out = ctx.createBuffer(nch, length, sr)
    master.forEach((c, i) => out.copyToChannel(c as Float32Array<ArrayBuffer>, i))
    master = null
    full = out
    available = length
    console.info(`[stretch] 曲全体 ${(length / sr).toFixed(1)} 秒を ${engine} で ${Math.round(performance.now() - t0)} ms`)
    resolveDone(out)
    notify()
    listeners.clear()
  }
  w.onerror = (ev) => fail(new Error(ev.message || 'worker error'))
  const req: StretchRequest = { jobId: ++seq, engine, channels, sampleRate: sr, plan: local, progressive: true }
  w.postMessage(req, channels.map((c) => c.buffer))

  return {
    sampleRate: sr,
    length,
    duration: length / sr,
    get available() {
      return available
    },
    get finished() {
      return full !== null
    },
    prefix() {
      if (full) return full
      if (!master || available === 0) throw error ?? new Error('まだできていない')
      const b = ctx.createBuffer(nch, available, sr)
      master.forEach((c, i) => b.copyToChannel(c.subarray(0, available) as Float32Array<ArrayBuffer>, i))
      return b
    },
    waitFor(frames) {
      if (error) return Promise.reject(error)
      if (available >= Math.min(frames, length)) return Promise.resolve()
      return new Promise((resolve, reject) => waiters.push({ frames, resolve, reject }))
    },
    onProgress(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    done,
    cancel() {
      fail(new Error('取りやめ'))
    },
  }
}
