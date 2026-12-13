// テンポ伸縮のエンジン（未決事項：SoundTouch と Rubber Band を聞き比べて決める）。
// どちらも「計画（区間ごとの速さ）どおりに、音程を変えずに伸び縮みさせた音」を作る。
// 作った音の拍の位置が計画とずれないよう、エンジンの遅れ（出力の頭の余分）を切り、長さを計画に合わせる。
import { SoundTouch } from 'soundtouchjs'
import type { RubberBandInterface } from 'rubberband-wasm'
import type { TempoPlan } from '@shared/tempoPlan'

export type StretchEngineId = 'soundtouch' | 'rubberband'

export interface StretchInput {
  /** 元の曲の音（チャンネルごと） */
  channels: Float32Array[]
  sampleRate: number
  plan: TempoPlan
  /**
   * できた分から少しずつ受け取る（曲全体を伸縮するとき、頭ができたらすぐ鳴らすため）。
   * chunk は出力の at フレーム目からの続き。最後の chunk のあとに戻り値（全体）も返る
   */
  onChunk?: (chunk: Float32Array[], at: number) => void
}

/** 計画の範囲を、計画どおりの長さで返す（チャンネルごと） */
export type StretchFn = (input: StretchInput) => Float32Array[]

function frames(sec: number, sr: number): number {
  return Math.round(sec * sr)
}


/**
 * エンジンの出力をためて、頭の遅れ（skip）を除いた「計画どおりの出力」として少しずつ渡す。
 * skip が負なら、頭に無音を足す（fit と同じ並び）
 */
export class OutCollector {
  private raw: Float32Array[]
  private len = 0
  private emitted = 0
  skip = 0
  constructor(
    nch: number,
    private readonly want: number,
    private readonly onChunk?: (chunk: Float32Array[], at: number) => void,
    /** これだけたまったら渡す（フレーム） */
    private readonly every = 44100 * 2,
  ) {
    this.raw = Array.from({ length: nch }, () => new Float32Array(want + 44100))
  }

  /** エンジンから出てきた音を足す */
  push(chs: ArrayLike<number>[], n: number): void {
    if (this.len + n > this.raw[0].length) {
      const cap = Math.max(this.len + n, Math.ceil(this.raw[0].length * 1.5))
      this.raw = this.raw.map((r) => {
        const x = new Float32Array(cap)
        x.set(r.subarray(0, this.len))
        return x
      })
    }
    for (let c = 0; c < this.raw.length; c++) {
      const src = chs[c] ?? chs[0]
      const dst = this.raw[c]
      if (src instanceof Float32Array) dst.set(src.subarray(0, n), this.len)
      else for (let i = 0; i < n; i++) dst[this.len + i] = src[i]
    }
    this.len += n
    if (this.onChunk && this.ready() - this.emitted >= this.every) this.emit(this.ready())
  }

  /** 計画どおりの出力として、今そろっているフレーム数 */
  private ready(): number {
    return Math.max(0, Math.min(this.want, this.len - this.skip))
  }

  /** 出力の [emitted, upto) を渡す */
  private emit(upto: number): void {
    if (!this.onChunk || upto <= this.emitted) return
    const at = this.emitted
    this.onChunk(this.slice(at, upto), at)
    this.emitted = upto
  }

  private slice(from: number, to: number): Float32Array[] {
    return this.raw.map((r) => {
      const out = new Float32Array(to - from)
      // 出力 i ← raw[i + skip]（範囲外は無音）
      const a = Math.max(from, -this.skip)
      const b = Math.min(to, this.len - this.skip)
      if (b > a) out.set(r.subarray(a + this.skip, b + this.skip), a - from)
      return out
    })
  }

  /** 終わり：残りを渡して、計画の長さの全体を返す */
  finish(): Float32Array[] {
    if (this.onChunk) {
      this.emit(this.want)
      // 少しずつ受け取る側は全体を自分で組み立てるので、二重に持たない
      return []
    }
    return this.slice(0, this.want)
  }
}

// ---- SoundTouch（LGPL-2.1、JS） ----

/**
 * SoundTouch は2チャンネルを交互に並べた形で処理する。区間ごとに速さを変えて入力を流し込み、出てきた分を集める。
 * 遅れ：SoundTouch の出力は入力より少し遅れて出てくるので、計画の後ろに無音（実際は続きの音）を足して押し出す。
 */
export const stretchSoundTouch: StretchFn = (input) => stretchSoundTouchWith(input, SOUNDTOUCH_PARAMS)

/** SoundTouch の窓の長さ（ms）。sequence 0・seek 0 は速さから自動で決める */
// 窓を短めにすると拍の頭のずれが小さい（fixtures の測定：ばらつき約3.5ms）。delayMs は測った平均の遅れ（負＝早く出るので頭に無音を足す）
export const SOUNDTOUCH_PARAMS = { sequenceMs: 30, seekWindowMs: 10, overlapMs: 6, delayMs: -6 }

export function stretchSoundTouchWith(
  { channels, sampleRate, plan, onChunk }: StretchInput,
  p: { sequenceMs: number; seekWindowMs: number; overlapMs: number; delayMs: number },
): Float32Array[] {
  const st = new SoundTouch()
  st.stretch.setParameters(sampleRate, p.sequenceMs, p.seekWindowMs, p.overlapMs)
  const L = channels[0]
  const R = channels[1] ?? channels[0]
  const want = frames(plan.outDuration, sampleRate)
  const out = new OutCollector(2, want, onChunk, sampleRate * 2)
  out.skip = Math.round((p.delayMs / 1000) * sampleRate)
  const pull = (): void => {
    const n = st.outputBuffer.frameCount
    if (n <= 0) return
    const tmp = new Float32Array(n * 2)
    st.outputBuffer.receiveSamples(tmp, n)
    const l = new Float32Array(n)
    const r = new Float32Array(n)
    for (let i = 0; i < n; i++) {
      l[i] = tmp[i * 2]
      r[i] = tmp[i * 2 + 1]
    }
    out.push([l, r], n)
  }
  const feed = (from: number, to: number, tempo: number): void => {
    st.tempo = tempo
    const CH = 4096
    for (let a = from; a < to; a += CH) {
      const b = Math.min(to, a + CH)
      const n = b - a
      const buf = new Float32Array(n * 2)
      for (let i = 0; i < n; i++) {
        buf[i * 2] = L[a + i] ?? 0
        buf[i * 2 + 1] = R[a + i] ?? 0
      }
      st.inputBuffer.putSamples(buf, 0, n)
      st.process()
      pull()
    }
  }
  for (const s of plan.segments) feed(frames(s.inStart, sampleRate), frames(s.inEnd, sampleRate), s.tempo)
  // 遅れて出てくる分を押し出すため、続きの音を元の速さで少し流す
  const tailFrom = frames(plan.inEnd, sampleRate)
  feed(tailFrom, tailFrom + frames(1, sampleRate), 1)
  return out.finish()
}

// ---- Rubber Band（GPLv2、WASM） ----

/**
 * Rubber Band は区間ごとに時間の比（出力/入力 = 1/速さ）を変えられるリアルタイム方式で使う。
 * 頭に preferred start pad の無音を入れ、start delay の分だけ出力の頭を捨てると、入力と出力の時刻がそろう。
 */
export function makeRubberBandStretch(api: RubberBandInterface): StretchFn {
  return ({ channels, sampleRate, plan, onChunk }) => {
    const nch = channels.length
    const out = new OutCollector(nch, frames(plan.outDuration, sampleRate), onChunk, sampleRate * 2)
    // RealTime(1) | EngineFiner(536870912) | PitchHighConsistency(67108864)
    const options = 1 | 536870912 | 67108864
    const state = api.rubberband_new(sampleRate, nch, options, 1, 1)
    const BLOCK = 1024
    api.rubberband_set_max_process_size(state, BLOCK)
    const ptrArr = api.malloc(nch * 4)
    const bufs: number[] = []
    for (let c = 0; c < nch; c++) {
      const p = api.malloc(BLOCK * 4)
      bufs.push(p)
      api.memWritePtr(ptrArr + c * 4, p)
    }
    const retrieve = (): void => {
      for (;;) {
        const avail = api.rubberband_available(state)
        if (avail <= 0) break
        const got = api.rubberband_retrieve(state, ptrArr, Math.min(BLOCK, avail))
        if (got <= 0) break
        const chs: Float32Array[] = []
        for (let c = 0; c < nch; c++) chs.push(api.memReadF32(bufs[c], got))
        out.push(chs, got)
      }
    }
    /** get(c, from, n)：チャンネル c の from から n フレーム */
    const process = (get: (c: number, from: number, n: number) => Float32Array, n: number, final: boolean): void => {
      for (let a = 0; a < n; a += BLOCK) {
        const m = Math.min(BLOCK, n - a)
        for (let c = 0; c < nch; c++) api.memWrite(bufs[c], get(c, a, m))
        api.rubberband_process(state, ptrArr, m, final && a + m >= n ? 1 : 0)
        retrieve()
      }
    }
    const pad = api.rubberband_get_preferred_start_pad(state)
    const silence = new Float32Array(BLOCK)
    process((_c, _a, m) => silence.subarray(0, m), pad, false)
    // 頭の遅れ：その分だけ出力の頭を捨てる（pad 中に出てきた分もここに含まれる）
    out.skip = api.rubberband_get_start_delay(state)
    for (const s of plan.segments) {
      api.rubberband_set_time_ratio(state, 1 / s.tempo)
      const from = frames(s.inStart, sampleRate)
      const to = frames(s.inEnd, sampleRate)
      process((c, a, m) => slicePadded(channels[c], from + a, m), to - from, false)
    }
    // 遅れて出てくる分を押し出す（続きの音を元の速さで）
    api.rubberband_set_time_ratio(state, 1)
    const tailFrom = frames(plan.inEnd, sampleRate)
    process((c, a, m) => slicePadded(channels[c], tailFrom + a, m), frames(1, sampleRate), true)
    retrieve()
    const result = out.finish()
    for (const p of bufs) api.free(p)
    api.free(ptrArr)
    api.rubberband_delete(state)
    return result
  }
}

/** x の from から n フレーム（範囲外は無音） */
function slicePadded(x: Float32Array, from: number, n: number): Float32Array {
  if (from >= 0 && from + n <= x.length) return x.subarray(from, from + n)
  const r = new Float32Array(n)
  const a = Math.max(0, from)
  const b = Math.min(x.length, from + n)
  if (b > a) r.set(x.subarray(a, b), a - from)
  return r
}

/**
 * 壊れた値（NaN・Infinity）を 0 にする。SoundTouch は区間の切り替わりなどで、まれに NaN を1サンプル出す。
 * NaN がフィルターやエコーの戻りに入ると、その後ずっと音が出なくなるため、ワーカーから返す前に必ず通す
 */
export function sanitize(channels: Float32Array[]): number {
  let bad = 0
  for (const x of channels) {
    for (let i = 0; i < x.length; i++) {
      if (!Number.isFinite(x[i])) {
        x[i] = 0
        bad++
      }
    }
  }
  return bad
}
