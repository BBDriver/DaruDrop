// 伸縮をワーカーに頼み、結果を AudioBuffer にする。同じ頼み（曲・計画・エンジン）は使い回す
import type { TempoPlan } from '@shared/tempoPlan'
import type { StretchEngineId } from './engines'
import type { StretchRequest, StretchResponse } from './protocol'

let worker: Worker | null = null
let seq = 0
type FinalResponse = Exclude<StretchResponse, { chunk: true }>
const waiting = new Map<number, (r: FinalResponse) => void>()
/** 頼みを待っている間に、ワーカーからこれだけ何も返ってこなければ詰まったとみなす（ms。頼みは順に処理されるので、最後に返ってきた時刻から数える） */
const REQUEST_TIMEOUT_MS = 30000
let lastActivity = 0
let watchdog: number | null = null
function watchWorker(): void {
  if (watchdog !== null) return
  watchdog = window.setInterval(() => {
    if (waiting.size === 0) {
      window.clearInterval(watchdog!)
      watchdog = null
      return
    }
    if (performance.now() - lastActivity > REQUEST_TIMEOUT_MS) resetWorker(`伸縮が ${REQUEST_TIMEOUT_MS / 1000} 秒たっても返ってこない`)
  }, 2000)
}

/** 共有ワーカーを捨てる（待っている頼みはすべて失敗にする） */
function resetWorker(reason: string): void {
  console.warn('[stretch] 伸縮のワーカーを作り直します：' + reason)
  for (const [id, cb] of waiting) cb({ jobId: id, ok: false, error: reason })
  waiting.clear()
  worker?.terminate()
  worker = null
}

function getWorker(): Worker {
  if (!worker) {
    worker = new Worker(new URL('./stretch.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (ev: MessageEvent<StretchResponse>) => {
      lastActivity = performance.now()
      const d = ev.data
      if ('chunk' in d) return
      const cb = waiting.get(d.jobId)
      waiting.delete(d.jobId)
      cb?.(d)
    }
    worker.onerror = (ev) => resetWorker('ワーカーのエラー ' + (ev.message || ''))
    worker.onmessageerror = () => resetWorker('ワーカーからの受け取りに失敗')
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
    if (waiting.size === 0) lastActivity = performance.now()
    watchWorker()
    waiting.set(jobId, (r) => {
      if (!r.ok) return reject(new Error(r.error))
      try {
        const out = ctx.createBuffer(r.channels.length, r.channels[0].length, sr)
        r.channels.forEach((ch, i) => out.copyToChannel(ch as Float32Array<ArrayBuffer>, i))
        resolve({ buffer: out, ms: r.ms })
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)))
      }
    })
    const req: StretchRequest = { jobId, engine, channels, sampleRate: sr, plan: local }
    getWorker().postMessage(req, channels.map((c) => c.buffer))
  })
}

/** 曲の途中から伸縮を始めるとき、頼まれた位置のこれだけ手前から作る（秒。作り始めの音を鳴らさないため） */
const PRE_SEC = 1
/** 伸縮しながらのジョブ：これだけ続きが届かなければ詰まったとみなす（ms） */
const STALL_MS = 20000
/** 途中から作った音と、あとで頭から作った音をつなぐところ：PRE_SEC の手前側のこの範囲で重ねて切り替える（秒） */
const JOIN_FROM_SEC = 0.1
const JOIN_TO_SEC = 0.3

/**
 * 少しずつできていく伸縮の音（曲全体を一定の速さで伸縮するとき）。頼まれた位置から作り始め、できたらすぐ鳴らせる。
 * 途中から始めたときは、最後まで作ったあとで頭からその位置までを作り、つなぎ目は短く重ねる。
 * ジョブごとに専用のワーカーで作る（ほかの伸縮の後ろで待たない。やめるときはワーカーごと止める）
 */
export interface GrowingBuffer {
  readonly engine: StretchEngineId
  readonly sampleRate: number
  /** でき上がりの長さ（フレーム） */
  readonly length: number
  /** でき上がりの長さ（秒） */
  readonly duration: number
  readonly finished: boolean
  /** frame を含む、できている範囲 [from, to)（フレーム）。なければ null */
  rangeAt(frame: number): [number, number] | null
  /** frame を含む、できている範囲の音（start はその範囲の頭の秒）。でき上がっていれば全体 */
  window(frame: number): { buffer: AudioBuffer; start: number } | null
  /** frame から need フレーム先（曲の終わりまで）ができるのを待つ（失敗・取りやめで reject） */
  waitFor(frame: number, need: number): Promise<void>
  /** できた分が増えたら呼ぶ（戻り値で解除） */
  onProgress(cb: () => void): () => void
  readonly done: Promise<AudioBuffer>
  cancel(): void
}

/** 頭から作った音（head）を、途中から作った音（mid）の頭に重ねてつなぐ：[from, to) で head→mid へ直線で切り替える */
export function joinInto(mid: Float32Array, head: Float32Array, at: number, from: number, to: number): void {
  for (let i = 0; i < head.length; i++) {
    const k = at + i
    if (k >= mid.length) break
    if (k < from) mid[k] = head[i]
    else if (k < to) {
      const w = (k - from) / (to - from)
      mid[k] = head[i] * (1 - w) + mid[k] * w
    }
  }
}

export function stretchGrowing(ctx: BaseAudioContext, buffer: AudioBuffer, tempo: number, engine: StretchEngineId, startSec = 0): GrowingBuffer {
  const sr = buffer.sampleRate
  const nch = buffer.numberOfChannels
  const srcDur = buffer.duration
  const length = Math.round((srcDur / tempo) * sr)
  // 途中から始めるときの、作り始めの位置（出力のフレーム）
  const fa = startSec > PRE_SEC + 1 ? Math.min(length - 1, Math.round((startSec - PRE_SEC) * sr)) : 0
  const joinFrom = fa + Math.round(JOIN_FROM_SEC * sr)
  const joinTo = fa + Math.round(JOIN_TO_SEC * sr)
  let master: Float32Array[] | null = Array.from({ length: nch }, () => new Float32Array(length))
  /** 頭からできている長さ */
  let head = 0
  /** 途中から作った範囲の終わり（fa > 0 のとき） */
  let midTo = fa
  /** 頭から作る2回目が終わったか（fa = 0 なら1回目で終わり） */
  let full: AudioBuffer | null = null
  let error: Error | null = null
  const listeners = new Set<() => void>()
  let waiters: { frame: number; need: number; resolve: () => void; reject: (e: Error) => void }[] = []
  let resolveDone!: (b: AudioBuffer) => void
  let rejectDone!: (e: Error) => void
  const done = new Promise<AudioBuffer>((res, rej) => {
    resolveDone = res
    rejectDone = rej
  })
  done.catch(() => {})
  const t0 = performance.now()
  /** 最後に続きが届いた時刻。STALL_MS 進まなければ詰まったとみなして失敗にする（作り直せるように） */
  let lastProgress = t0
  const stallTimer = window.setInterval(() => {
    if (!full && !error && performance.now() - lastProgress > STALL_MS) fail(new Error(`伸縮が ${STALL_MS / 1000} 秒進まない（${engine}）`))
  }, 2000)
  const w = new Worker(new URL('./stretch.worker.ts', import.meta.url), { type: 'module' })

  const rangeAt = (frame: number): [number, number] | null => {
    if (full) return [0, length]
    if (frame < head) return [0, head]
    if (fa > 0 && frame >= fa && frame < midTo) return [fa, midTo]
    return null
  }
  const covered = (frame: number, need: number): boolean => {
    const r = rangeAt(Math.min(frame, length - 1))
    return r !== null && r[1] >= Math.min(length, frame + need)
  }
  const notify = (): void => {
    waiters = waiters.filter((x) => {
      if (!covered(x.frame, x.need)) return true
      x.resolve()
      return false
    })
    for (const cb of [...listeners]) cb()
  }
  const fail = (e: Error): void => {
    if (full || error) return
    window.clearInterval(stallTimer)
    if (e.message !== '取りやめ') console.warn('[stretch] 曲全体の伸縮に失敗：' + e.message)
    error = e
    w.terminate()
    master = null
    for (const x of waiters) x.reject(e)
    waiters = []
    rejectDone(e)
    listeners.clear()
  }
  const finish = (): void => {
    let out: AudioBuffer
    try {
      out = ctx.createBuffer(nch, length, sr)
      master!.forEach((c, i) => out.copyToChannel(c as Float32Array<ArrayBuffer>, i))
    } catch (e) {
      return fail(new Error('でき上がりの音を作れない：' + (e instanceof Error ? e.message : String(e))))
    }
    window.clearInterval(stallTimer)
    w.terminate()
    master = null
    full = out
    head = length
    console.info(`[stretch] 曲全体 ${(length / sr).toFixed(1)} 秒を ${engine} で ${Math.round(performance.now() - t0)} ms`)
    resolveDone(out)
    notify()
    listeners.clear()
  }

  /** 1回分を頼む：元の曲の [inFrom, 終わり) を伸縮し、出力の outAt フレーム目から outLen フレーム書く */
  let phase: 'mid' | 'head' = fa > 0 ? 'mid' : 'head'
  const request = (inFrom: number, outLen: number): void => {
    const plan: TempoPlan = {
      segments: [{ inStart: inFrom, inEnd: Math.min(srcDur, inFrom + (outLen / sr) * tempo), tempo, outStart: 0, outEnd: outLen / sr }],
      outDuration: outLen / sr,
      inEnd: Math.min(srcDur, inFrom + (outLen / sr) * tempo),
    }
    const { channels, local } = cutOut(buffer, plan)
    const req: StretchRequest = { jobId: ++seq, engine, channels, sampleRate: sr, plan: local, progressive: true }
    w.postMessage(req, channels.map((c) => c.buffer))
  }

  w.onmessage = (ev: MessageEvent<StretchResponse>) => {
    const d = ev.data
    if (error || full || !master) return
    lastProgress = performance.now()
    if ('chunk' in d) {
      const n = d.channels[0].length
      if (phase === 'mid') {
        d.channels.forEach((c, i) => master![i].set(c.subarray(0, Math.max(0, length - fa - d.at)), fa + d.at))
        midTo = Math.min(length, fa + d.at + n)
      } else if (fa === 0) {
        d.channels.forEach((c, i) => master![i].set(c.subarray(0, Math.max(0, length - d.at)), d.at))
        head = Math.min(length, d.at + n)
      } else {
        d.channels.forEach((c, i) => joinInto(master![i], c, d.at, joinFrom, joinTo))
        // つなぎ目の手前までは頭から続けて鳴らせる。つなぎ目を越えたら途中からの分とつながる
        head = d.at + n >= joinTo ? midTo : Math.min(d.at + n, fa)
      }
      notify()
      return
    }
    if (!d.ok) return fail(new Error(d.error))
    if (phase === 'mid') {
      // 途中から最後まで終わった：頭からつなぎ目までを作る
      midTo = length
      phase = 'head'
      notify()
      request(0, joinTo)
      return
    }
    finish()
  }
  w.onerror = (ev) => fail(new Error('ワーカーのエラー ' + (ev.message || '')))
  w.onmessageerror = () => fail(new Error('ワーカーからの受け取りに失敗'))
  if (fa > 0) request((fa / sr) * tempo, length - fa)
  else request(0, length)

  return {
    engine,
    sampleRate: sr,
    length,
    duration: length / sr,
    get finished() {
      return full !== null
    },
    rangeAt,
    window(frame) {
      if (full) return { buffer: full, start: 0 }
      const r = rangeAt(frame)
      if (!r || !master) return null
      try {
        const b = ctx.createBuffer(nch, r[1] - r[0], sr)
        master.forEach((c, i) => b.copyToChannel(c.subarray(r[0], r[1]) as Float32Array<ArrayBuffer>, i))
        return { buffer: b, start: r[0] / sr }
      } catch (e) {
        console.warn('[stretch] 鳴らす音を作れない', e)
        return null
      }
    },
    waitFor(frame, need) {
      if (error) return Promise.reject(error)
      if (covered(frame, need)) return Promise.resolve()
      return new Promise((resolve, reject) => waiters.push({ frame, need, resolve, reject }))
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
