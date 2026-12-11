export type DeckId = 'A' | 'B'

/**
 * 1台のデッキ：AudioBufferSourceNode → GainNode。
 * ソースは使い捨てなので、再生・シークのたびに作り直す。
 * ステップ3でこの GainNode の前に EQ・フィルターを挟む。
 */
export class Deck {
  readonly output: GainNode
  trackId: string | null = null
  buffer: AudioBuffer | null = null

  private source: AudioBufferSourceNode | null = null
  /** ソースが鳴り始める（鳴り始めた）AudioContext 時刻 */
  private startCtxTime = 0
  /** その時点での曲内位置（秒） */
  private startOffset = 0
  /** 止めているときの曲内位置（秒） */
  private heldPosition = 0

  constructor(
    readonly id: DeckId,
    private readonly ctx: AudioContext,
    destination: AudioNode,
  ) {
    this.output = ctx.createGain()
    this.output.connect(destination)
  }

  get isRunning(): boolean {
    return this.source !== null
  }

  get duration(): number {
    return this.buffer?.duration ?? 0
  }

  /** 鳴り終わる AudioContext 時刻（鳴っていなければ Infinity） */
  get endCtxTime(): number {
    if (!this.source || !this.buffer) return Infinity
    return this.startCtxTime + (this.buffer.duration - this.startOffset)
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
  }

  unload(): void {
    this.stop()
    this.trackId = null
    this.buffer = null
    this.heldPosition = 0
  }

  /** when（AudioContext 時刻）に offset 秒の位置から鳴らす */
  start(when: number, offset: number): void {
    if (!this.buffer) return
    this.stopSource()
    const src = this.ctx.createBufferSource()
    src.buffer = this.buffer
    src.connect(this.output)
    const off = clamp(offset, 0, Math.max(0, this.buffer.duration - 0.001))
    src.start(Math.max(when, this.ctx.currentTime), off)
    this.source = src
    this.startCtxTime = Math.max(when, this.ctx.currentTime)
    this.startOffset = off
  }

  /** 止めて、今の位置を覚えておく */
  stop(): void {
    if (this.source) this.heldPosition = this.position()
    this.stopSource()
  }

  /** 曲内の現在位置（秒） */
  position(now = this.ctx.currentTime): number {
    if (!this.source || !this.buffer) return this.heldPosition
    const p = this.startOffset + Math.max(0, now - this.startCtxTime)
    return Math.min(p, this.buffer.duration)
  }

  private stopSource(): void {
    if (!this.source) return
    const src = this.source
    this.source = null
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
