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
}

/** 計画の範囲を、計画どおりの長さで返す（チャンネルごと） */
export type StretchFn = (input: StretchInput) => Float32Array[]

function frames(sec: number, sr: number): number {
  return Math.round(sec * sr)
}

/** 出力を計画の長さにそろえる（頭の遅れを切り、足りなければ0で埋める） */
function fit(out: Float32Array[], skip: number, length: number): Float32Array[] {
  return out.map((ch) => {
    const r = new Float32Array(length)
    if (skip >= 0) r.set(ch.subarray(skip, skip + length))
    else r.set(ch.subarray(0, length + skip), -skip)
    return r
  })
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
  { channels, sampleRate, plan }: StretchInput,
  p: { sequenceMs: number; seekWindowMs: number; overlapMs: number; delayMs: number },
): Float32Array[] {
  const st = new SoundTouch()
  st.stretch.setParameters(sampleRate, p.sequenceMs, p.seekWindowMs, p.overlapMs)
  const L = channels[0]
  const R = channels[1] ?? channels[0]
  const outL: number[] = []
  const outR: number[] = []
  const pull = (): void => {
    const n = st.outputBuffer.frameCount
    if (n <= 0) return
    const tmp = new Float32Array(n * 2)
    st.outputBuffer.receiveSamples(tmp, n)
    for (let i = 0; i < n; i++) {
      outL.push(tmp[i * 2])
      outR.push(tmp[i * 2 + 1])
    }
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
  const want = frames(plan.outDuration, sampleRate)
  return fit([Float32Array.from(outL), Float32Array.from(outR)], Math.round((p.delayMs / 1000) * sampleRate), want)
}

// ---- Rubber Band（GPLv2、WASM） ----

/**
 * Rubber Band は区間ごとに時間の比（出力/入力 = 1/速さ）を変えられるリアルタイム方式で使う。
 * 頭に preferred start pad の無音を入れ、start delay の分だけ出力の頭を捨てると、入力と出力の時刻がそろう。
 */
export function makeRubberBandStretch(api: RubberBandInterface): StretchFn {
  return ({ channels, sampleRate, plan }) => {
    const nch = channels.length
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
    const out: number[][] = channels.map(() => [])
    const retrieve = (): void => {
      for (;;) {
        const avail = api.rubberband_available(state)
        if (avail <= 0) break
        const got = api.rubberband_retrieve(state, ptrArr, Math.min(BLOCK, avail))
        if (got <= 0) break
        for (let c = 0; c < nch; c++) {
          const d = api.memReadF32(bufs[c], got)
          for (let i = 0; i < got; i++) out[c].push(d[i])
        }
      }
    }
    const process = (get: (c: number, i: number) => number, n: number, final: boolean): void => {
      for (let a = 0; a < n; a += BLOCK) {
        const m = Math.min(BLOCK, n - a)
        for (let c = 0; c < nch; c++) {
          const blk = new Float32Array(m)
          for (let i = 0; i < m; i++) blk[i] = get(c, a + i)
          api.memWrite(bufs[c], blk)
        }
        api.rubberband_process(state, ptrArr, m, final && a + m >= n ? 1 : 0)
        retrieve()
      }
    }
    const pad = api.rubberband_get_preferred_start_pad(state)
    process(() => 0, pad, false)
    const delay = api.rubberband_get_start_delay(state)
    for (const s of plan.segments) {
      api.rubberband_set_time_ratio(state, 1 / s.tempo)
      const from = frames(s.inStart, sampleRate)
      const to = frames(s.inEnd, sampleRate)
      process((c, i) => channels[c][from + i] ?? 0, to - from, false)
    }
    // 遅れて出てくる分を押し出す（続きの音を元の速さで）
    api.rubberband_set_time_ratio(state, 1)
    const tailFrom = frames(plan.inEnd, sampleRate)
    process((c, i) => channels[c][tailFrom + i] ?? 0, frames(1, sampleRate), true)
    retrieve()
    for (const p of bufs) api.free(p)
    api.free(ptrArr)
    api.rubberband_delete(state)
    return fit(out.map((x) => Float32Array.from(x)), delay, frames(plan.outDuration, sampleRate))
  }
}
