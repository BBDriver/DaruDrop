import { inAtOut, tempoAtOut, type TempoPlan } from '@shared/tempoPlan'
import { LANES, sampleLane, type LaneName, type Lanes } from '@shared/transition'

export type DeckId = 'A' | 'B'

/** 線の値（0〜1 など）を AudioParam の値に直す */
interface LaneTarget {
  param: AudioParam
  map: (v: number) => number
}

const LP_OPEN = 22000
const HP_OPEN = 10

/** EQ：1 で 0dB、0 で -40dB（ほぼ消える） */
const eqDb = (v: number): number => 20 * Math.log10(Math.max(0.01, Math.min(1, v)))
/** フィルター：負でローパスを下げる（22kHz→80Hz）、正でハイパスを上げる（10Hz→8kHz）。どちらも対数で動かす */
const lowpassHz = (v: number): number => (v >= 0 ? LP_OPEN : LP_OPEN * Math.pow(80 / LP_OPEN, Math.min(1, -v)))
const highpassHz = (v: number): number => (v <= 0 ? HP_OPEN : HP_OPEN * Math.pow(8000 / HP_OPEN, Math.min(1, v)))

/**
 * 1台のデッキ：ソース → EQ（低・中・高）→ ハイパス → ローパス → 音量 → ミックス。
 * ソースは使い捨てなので、再生・シークのたびに作り直す。
 * つなぎの間は、EQ・フィルター・音量を AudioParam の予約で動かす（音声スレッドで正確に動く）。
 */
export class Deck {
  readonly volume: GainNode
  private readonly eqLow: BiquadFilterNode
  private readonly eqMid: BiquadFilterNode
  private readonly eqHigh: BiquadFilterNode
  private readonly hp: BiquadFilterNode
  private readonly lp: BiquadFilterNode
  private readonly input: AudioNode
  private readonly targets: Record<LaneName, LaneTarget[]>

  trackId: string | null = null
  buffer: AudioBuffer | null = null

  private source: AudioBufferSourceNode | null = null
  /** ソースが鳴り始める（鳴り始めた）AudioContext 時刻 */
  private startCtxTime = 0
  /** その時点での曲内位置（秒） */
  private startOffset = 0
  /** 止めているときの曲内位置（秒） */
  private heldPosition = 0
  /** 予約した停止時刻（つなぎで抜けていくとき） */
  private plannedStop = Infinity
  /**
   * ビートマッチング中：伸縮した音（stretched）を鳴らし、その後ろに元の音を続ける。
   * 位置は計画（plan）で伸縮後の時刻から曲内の位置へ直す
   */
  private stretch: { plan: TempoPlan; tail: AudioBufferSourceNode } | null = null

  constructor(
    readonly id: DeckId,
    private readonly ctx: AudioContext,
    destination: AudioNode,
  ) {
    this.eqLow = ctx.createBiquadFilter()
    this.eqLow.type = 'lowshelf'
    this.eqLow.frequency.value = 220
    this.eqMid = ctx.createBiquadFilter()
    this.eqMid.type = 'peaking'
    this.eqMid.frequency.value = 1000
    this.eqMid.Q.value = 0.7
    this.eqHigh = ctx.createBiquadFilter()
    this.eqHigh.type = 'highshelf'
    this.eqHigh.frequency.value = 3500
    this.hp = ctx.createBiquadFilter()
    this.hp.type = 'highpass'
    this.hp.frequency.value = HP_OPEN
    this.hp.Q.value = 0.9
    this.lp = ctx.createBiquadFilter()
    this.lp.type = 'lowpass'
    this.lp.frequency.value = LP_OPEN
    this.lp.Q.value = 0.9
    this.volume = ctx.createGain()

    this.eqLow.connect(this.eqMid).connect(this.eqHigh).connect(this.hp).connect(this.lp).connect(this.volume)
    this.volume.connect(destination)
    this.input = this.eqLow

    this.targets = {
      volume: [{ param: this.volume.gain, map: (v) => Math.max(0, v) }],
      eqLow: [{ param: this.eqLow.gain, map: eqDb }],
      eqMid: [{ param: this.eqMid.gain, map: eqDb }],
      eqHigh: [{ param: this.eqHigh.gain, map: eqDb }],
      filter: [
        { param: this.hp.frequency, map: highpassHz },
        { param: this.lp.frequency, map: lowpassHz },
      ],
    }
  }

  get isRunning(): boolean {
    return this.source !== null
  }

  get duration(): number {
    return this.buffer?.duration ?? 0
  }

  /** 鳴り終わる AudioContext 時刻（鳴っていなければ Infinity）。停止を予約していればその時刻 */
  get endCtxTime(): number {
    if (!this.source || !this.buffer) return Infinity
    return Math.min(this.plannedStop, this.naturalEndCtxTime)
  }

  /** 曲の最後まで流したときに終わる時刻 */
  get naturalEndCtxTime(): number {
    if (!this.source || !this.buffer) return Infinity
    if (this.stretch) return this.startCtxTime + this.stretch.plan.outDuration + (this.buffer.duration - this.stretch.plan.inEnd)
    return this.startCtxTime + (this.buffer.duration - this.startOffset)
  }

  /** 今の再生の速さ（ビートマッチングで伸縮している間だけ 1 以外） */
  tempoAt(now = this.ctx.currentTime): number {
    if (!this.stretch || !this.source) return 1
    return tempoAtOut(this.stretch.plan, now - this.startCtxTime)
  }

  /**
   * ビートマッチングして鳴らす：when に伸縮した音（計画の最初の位置から）を鳴らし始め、
   * 伸縮の範囲が終わったら、元の音を続きの位置から鳴らす（サンプル単位でつながる）
   */
  startStretched(when: number, stretched: AudioBuffer, plan: TempoPlan): void {
    if (!this.buffer) return
    this.stopSource()
    const at = Math.max(when, this.ctx.currentTime)
    const head = this.ctx.createBufferSource()
    head.buffer = stretched
    head.connect(this.input)
    head.start(at)
    const tail = this.ctx.createBufferSource()
    tail.buffer = this.buffer
    tail.connect(this.input)
    tail.start(at + stretched.length / stretched.sampleRate, plan.inEnd)
    this.source = head
    this.stretch = { plan, tail }
    this.startCtxTime = at
    this.startOffset = plan.segments[0]?.inStart ?? 0
    this.plannedStop = Infinity
  }

  /** 鳴り始める AudioContext 時刻（予約中なら未来） */
  get startTime(): number {
    return this.startCtxTime
  }

  load(trackId: string, buffer: AudioBuffer): void {
    this.stop()
    this.trackId = trackId
    this.buffer = buffer
    this.heldPosition = 0
    this.resetLanes()
  }

  unload(): void {
    this.stop()
    this.trackId = null
    this.buffer = null
    this.heldPosition = 0
    this.resetLanes()
  }

  /** when（AudioContext 時刻）に offset 秒の位置から鳴らす */
  start(when: number, offset: number): void {
    if (!this.buffer) return
    this.stopSource()
    const src = this.ctx.createBufferSource()
    src.buffer = this.buffer
    src.connect(this.input)
    const off = clamp(offset, 0, Math.max(0, this.buffer.duration - 0.001))
    const at = Math.max(when, this.ctx.currentTime)
    src.start(at, off)
    this.source = src
    this.stretch = null
    this.startCtxTime = at
    this.startOffset = off
    this.plannedStop = Infinity
  }

  /** when に止まるよう予約する（つなぎで抜けていく曲） */
  stopAt(when: number): void {
    if (!this.source) return
    this.plannedStop = when
    for (const src of [this.source, this.stretch?.tail]) {
      try {
        src?.stop(Math.max(when, this.ctx.currentTime))
      } catch {
        // すでに止まっている
      }
    }
  }

  /** stopAt の予約を取り消して、曲の最後まで流す（後から呼んだ stop の時刻が使われる） */
  clearStop(): void {
    if (!this.source || !this.buffer) return
    this.plannedStop = Infinity
    for (const src of [this.source, this.stretch?.tail]) {
      try {
        src?.stop(this.naturalEndCtxTime + 1)
      } catch {
        // すでに止まっている
      }
    }
  }

  /** 止めて、今の位置を覚えておく */
  stop(): void {
    if (this.source) this.heldPosition = this.position()
    this.stopSource()
  }

  /** 曲内の現在位置（秒） */
  position(now = this.ctx.currentTime): number {
    if (!this.source || !this.buffer) return this.heldPosition
    const elapsed = Math.max(0, Math.min(now, this.plannedStop) - this.startCtxTime)
    if (this.stretch) return Math.min(inAtOut(this.stretch.plan, elapsed), this.buffer.duration)
    const p = this.startOffset + elapsed
    return Math.min(p, this.buffer.duration)
  }

  /**
   * 線を予約する。startTime（AudioContext 時刻）が拍0。
   * 予約より前の今の時点で、線の最初の値にしておく（入ってくる曲が音量0で待つなど）。
   */
  scheduleLanes(lanes: Lanes, startTime: number, secPerBeat: number): void {
    const now = this.ctx.currentTime
    for (const name of Object.keys(LANES) as LaneName[]) {
      const points = lanes[name]
      if (!points || points.length === 0) continue
      const samples = sampleLane(points)
      for (const { param, map } of this.targets[name]) {
        param.cancelScheduledValues(now)
        param.setValueAtTime(map(samples[0].value), now)
        for (const s of samples) {
          const t = Math.max(now, startTime + s.beat * secPerBeat)
          if (s.jump) param.setValueAtTime(map(s.value), t)
          else param.linearRampToValueAtTime(map(s.value), t)
        }
      }
    }
  }

  /** すべての線を、予約を消して元の値（何もかからない状態）に戻す */
  resetLanes(): void {
    const now = this.ctx.currentTime
    for (const name of Object.keys(LANES) as LaneName[]) {
      for (const { param, map } of this.targets[name]) {
        param.cancelScheduledValues(0)
        param.setValueAtTime(map(LANES[name].neutral), now)
      }
    }
  }

  private stopSource(): void {
    const tail = this.stretch?.tail
    this.stretch = null
    if (tail) {
      try {
        tail.stop()
      } catch {
        // まだ start 前などは無視してよい
      }
      tail.disconnect()
    }
    if (!this.source) return
    const src = this.source
    this.source = null
    this.plannedStop = Infinity
    src.onended = null
    try {
      src.stop()
    } catch {
      // まだ start 前などは無視してよい
    }
    src.disconnect()
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v))
}
