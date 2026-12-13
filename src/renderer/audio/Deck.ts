import { inAtOut, outAtIn, tempoAtOut, type TempoPlan } from '@shared/tempoPlan'
import { LANES, sampleLane, type LaneName, type Lanes } from '@shared/transition'

export type DeckId = 'A' | 'B'

/** 差し替えで重ねる長さ（秒） */
const XFADE_SEC = 0.03

/** 鳴らしている音1つ（ソースと、その音量） */
interface Voice {
  node: AudioBufferSourceNode
  gain: GainNode
  disconnect: () => void
}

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
  // 音の通り道の部品は作り直すことがある（壊れた値 NaN が入って音が出なくなったとき。rebuild）
  volume!: GainNode
  private eqLow!: BiquadFilterNode
  private eqMid!: BiquadFilterNode
  private eqHigh!: BiquadFilterNode
  private hp!: BiquadFilterNode
  private lp!: BiquadFilterNode
  private input!: AudioNode
  private targets!: Record<LaneName, LaneTarget[]>
  /** エコー（F-14）：送り → ディレイ（拍に合わせた長さ）→ 帯域を絞って戻す */
  private echoSend!: GainNode
  private echoDelay!: DelayNode
  private reverbSend!: GainNode
  /** 作り直すときに外す部品 */
  private chain: AudioNode[] = []
  /** 最後に予約した線（作り直したあとに予約し直す） */
  private lastLanes: { lanes: Lanes; startTime: number; secPerBeat: number } | null = null
  /** ループ（F-14）：曲の中の秒で [from, to) をくり返す */
  private loop: { from: number; to: number } | null = null

  trackId: string | null = null
  buffer: AudioBuffer | null = null
  /**
   * 伸縮しながら鳴らしている曲：載せている音（buffer）は頭の部分だけで、でき上がりはこの長さ（秒）。
   * 続きができたら grow で差し替える
   */
  private fullDuration: number | null = null
  /** 載せている音（buffer）の頭が、曲の中のどの位置か（秒）。曲の途中から伸縮した音を載せたとき 0 以外 */
  private bufStart = 0

  /** 鳴らしている音（音ごとに音量をつけ、差し替えるときに短く重ねて切り替える） */
  private source: Voice | null = null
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
  /** ビートマッチングで伸縮した音を鳴らしている間の状態。tail は伸縮の範囲の後ろを鳴らす元の音（tailAt に鳴り始める） */
  private stretch: { plan: TempoPlan; tail: Voice; tailAt: number; preCtx: number; preOffset: number } | null = null

  constructor(
    readonly id: DeckId,
    private readonly ctx: AudioContext,
    private readonly destination: AudioNode,
  ) {
    this.build()
  }

  /** 音の通り道（EQ・フィルター・音量・エコー・リバーブ）を作る */
  private build(): void {
    const ctx = this.ctx
    const destination = this.destination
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

    // エコー・リバーブは音量の手前から送り、音量とは別に出す（抜ける曲の音量を下げても響きが残る）
    this.echoSend = ctx.createGain()
    this.echoSend.gain.value = 0
    this.echoDelay = ctx.createDelay(4)
    this.echoDelay.delayTime.value = 0.375
    const echoFb = ctx.createGain()
    echoFb.gain.value = 0.55
    const echoLp = ctx.createBiquadFilter()
    echoLp.type = 'lowpass'
    echoLp.frequency.value = 5000
    const echoHp = ctx.createBiquadFilter()
    echoHp.type = 'highpass'
    echoHp.frequency.value = 250
    this.lp.connect(this.echoSend).connect(this.echoDelay).connect(echoLp).connect(echoHp)
    echoHp.connect(echoFb).connect(this.echoDelay)
    echoHp.connect(destination)

    this.reverbSend = ctx.createGain()
    this.reverbSend.gain.value = 0
    const conv = ctx.createConvolver()
    conv.buffer = reverbImpulse(ctx)
    const reverbOut = ctx.createGain()
    reverbOut.gain.value = 0.8
    this.lp.connect(this.reverbSend).connect(conv).connect(reverbOut).connect(destination)
    this.chain = [this.eqLow, this.eqMid, this.eqHigh, this.hp, this.lp, this.volume, this.echoSend, this.echoDelay, echoFb, echoLp, echoHp, this.reverbSend, conv, reverbOut]

    this.targets = {
      volume: [{ param: this.volume.gain, map: (v) => Math.max(0, v) }],
      eqLow: [{ param: this.eqLow.gain, map: eqDb }],
      eqMid: [{ param: this.eqMid.gain, map: eqDb }],
      eqHigh: [{ param: this.eqHigh.gain, map: eqDb }],
      filter: [
        { param: this.hp.frequency, map: highpassHz },
        { param: this.lp.frequency, map: lowpassHz },
      ],
      echo: [{ param: this.echoSend.gain, map: (v) => clamp(v, 0, 1) }],
      reverb: [{ param: this.reverbSend.gain, map: (v) => clamp(v, 0, 1) }],
    }
  }

  /**
   * 音の通り道を作り直す。フィルターやエコーの戻りに壊れた値（NaN）が入ると、その後ずっと NaN を出し続けて
   * 音が出なくなるため。鳴らしている音はそのまま新しい通り道につなぎ替え、線は予約し直す
   */
  rebuild(): void {
    const old = this.chain
    const oldInput = this.input
    this.build()
    for (const v of [this.source, this.stretch?.tail]) {
      if (!v) continue
      try {
        v.gain.disconnect(oldInput)
      } catch {
        // つながっていない
      }
      v.gain.connect(this.input)
    }
    for (const n of old) n.disconnect()
    this.taps = null
    const l = this.lastLanes
    if (l) this.scheduleLanes(l.lanes, l.startTime, l.secPerBeat)
  }

  /** 音が消えた場所を探すための測定：鳴らした音そのもの（pre）と、線・フィルターを通った後（post）の音量（dB） */
  private taps: { pre: AnalyserNode; post: AnalyserNode } | null = null
  levels(): { pre: number; post: number; voices: number; gain: number; hp: number; lp: number } {
    if (!this.taps) {
      const pre = this.ctx.createAnalyser()
      const post = this.ctx.createAnalyser()
      pre.fftSize = post.fftSize = 2048
      this.input.connect(pre)
      this.volume.connect(post)
      this.taps = { pre, post }
    }
    return {
      pre: rmsDb(this.taps.pre),
      post: rmsDb(this.taps.post),
      voices: (this.source ? 1 : 0) + (this.stretch ? 1 : 0),
      gain: +this.volume.gain.value.toFixed(3),
      hp: Math.round(this.hp.frequency.value),
      lp: Math.round(this.lp.frequency.value),
    }
  }

  get isRunning(): boolean {
    return this.source !== null
  }

  /** 曲の長さ（伸縮しながら鳴らしている曲は、でき上がりの長さ） */
  get duration(): number {
    return this.fullDuration ?? (this.buffer ? this.bufStart + this.buffer.duration : 0)
  }

  /** 載せている音で鳴らせる範囲の終わり（曲の中の秒） */
  get available(): number {
    return this.buffer ? this.bufStart + this.buffer.duration : 0
  }

  /** 載せている音で鳴らせる範囲の始め（曲の中の秒） */
  get availableFrom(): number {
    return this.bufStart
  }

  /** 伸縮しながら鳴らしていて、まだ続きを待っている */
  get growing(): boolean {
    return this.fullDuration !== null
  }

  /** 鳴り終わる AudioContext 時刻（鳴っていなければ Infinity）。停止を予約していればその時刻 */
  get endCtxTime(): number {
    if (!this.source || !this.buffer) return Infinity
    return Math.min(this.plannedStop, this.naturalEndCtxTime)
  }

  /** 曲の最後まで流したときに終わる時刻 */
  get naturalEndCtxTime(): number {
    if (!this.source || !this.buffer || this.loop) return Infinity
    if (this.stretch) return this.startCtxTime + this.stretch.plan.outDuration + (this.duration - this.stretch.plan.inEnd)
    return this.startCtxTime + (this.duration - this.startOffset)
  }

  /** 鳴り始める AudioContext 時刻（予約中なら未来） */
  get startTime(): number {
    return this.startCtxTime
  }

  /** 今の再生の速さ（ビートマッチングで伸縮している間だけ 1 以外） */
  tempoAt(now = this.ctx.currentTime): number {
    if (!this.stretch || !this.source || now < this.startCtxTime) return 1
    return tempoAtOut(this.stretch.plan, now - this.startCtxTime)
  }

  /**
   * 曲の中の [from, to) をくり返す（F-14 のループアウト）。再生がまだ from より前なら、to に来たところからくり返す。
   * ビートマッチングで伸縮している間は、伸縮した音の中の [from, to)（伸縮後の時刻）をくり返す
   */
  setLoop(from: number, to: number): boolean {
    if (!this.source || !this.buffer || to <= from) return false
    if (this.stretch) {
      // from・to は曲の中の位置。伸縮した音の中の時刻に直す
      const a = outAtIn(this.stretch.plan, from)
      const b = outAtIn(this.stretch.plan, to)
      if (a === null || b === null || b > this.source.node.buffer!.duration) return false
      this.source.node.loopStart = a
      this.source.node.loopEnd = b
      this.source.node.loop = true
      this.loop = { from: a, to: b }
      return true
    }
    if (from < this.bufStart || to > this.available) return false
    this.source.node.loopStart = from - this.bufStart
    this.source.node.loopEnd = to - this.bufStart
    this.source.node.loop = true
    this.loop = { from, to }
    return true
  }

  /** ループをやめる（その位置から続きを鳴らす） */
  clearLoop(): void {
    if (!this.loop) return
    if (this.source) this.source.node.loop = false
    // くり返しに入っていたら、今の位置から続くように数え直す
    if (!this.stretch && this.source) {
      const now = this.ctx.currentTime
      const pos = this.position(now)
      this.startOffset = pos
      this.startCtxTime = now
    }
    this.loop = null
  }

  /**
   * ビートマッチング（F-12）：入る曲を、when に伸縮した音から鳴らし始める（つなぎの間は抜ける曲の BPM、そのあと元のテンポへ戻す）。
   * 伸縮の範囲（plan の頭から inEnd まで）が終わったら、元の音を続きの位置から鳴らす。
   */
  /*
   * ビートマッチング（F-12）：抜ける曲を、at（AudioContext 時刻）から伸縮した音に切り替える。
   * at の時点の曲内の位置は plan の頭（segments[0].inStart）。伸縮の範囲が終わったら、元の音を続きの位置から鳴らす。
   * 切り替えは短く重ねて行う（伸縮した音と元の音は細かいところが違うので、ぶつっと切り替えない）
   */
  startStretched(when: number, stretched: AudioBuffer, plan: TempoPlan): boolean {
    if (!this.buffer) return false
    const tailOff = plan.inEnd - this.bufStart
    if (tailOff < 0 || tailOff > this.buffer.duration) return false
    this.stopSource()
    const at = this.frameTime(Math.max(when, this.ctx.currentTime))
    const head = this.voice(stretched, at, 0, 0)
    const tailAt = this.frameTime(at + stretched.length / stretched.sampleRate)
    const tail = this.voice(this.buffer, tailAt, Math.min(tailOff, this.buffer.duration - 0.001), 0)
    const from = plan.segments[0]?.inStart ?? 0
    this.source = head
    this.stretch = { plan, tail, tailAt, preCtx: at, preOffset: from }
    this.loop = null
    this.startCtxTime = at
    this.startOffset = from
    this.plannedStop = Infinity
    return true
  }

  /**
   * ビートマッチング（F-12）：抜ける曲を、at（AudioContext 時刻）から伸縮した音に切り替える（今は使っていない。入る曲を合わせる）。
   */
  switchStretched(at: number, stretched: AudioBuffer, plan: TempoPlan): boolean {
    if (!this.buffer || !this.source || this.stretch) return false
    at = this.frameTime(Math.max(at, this.ctx.currentTime + 0.02))
    if (at >= this.plannedStop) return false
    const old = this.source
    const head = this.voice(stretched, at, 0, XFADE_SEC)
    const tailAt = this.frameTime(at + stretched.length / stretched.sampleRate)
    const tailOff = plan.inEnd - this.bufStart
    const tail = this.voice(this.buffer, tailAt, Math.max(0, Math.min(tailOff, this.buffer.duration - 0.001)), 0)
    this.fadeOut(old, at)
    if (Number.isFinite(this.plannedStop)) {
      head.node.stop(this.plannedStop)
      tail.node.stop(this.plannedStop)
    }
    this.source = head
    // 切り替えるまでは、今までどおりの位置の数え方を使う
    this.stretch = { plan, tail, tailAt, preCtx: this.startCtxTime, preOffset: this.startOffset }
    this.loop = null
    this.startCtxTime = at
    this.startOffset = plan.segments[0]?.inStart ?? 0
    return true
  }

  load(trackId: string, buffer: AudioBuffer, fullDuration?: number, bufStart = 0): void {
    this.stop()
    this.trackId = trackId
    this.buffer = buffer
    this.bufStart = bufStart
    const end = bufStart + buffer.duration
    this.fullDuration = fullDuration !== undefined && (fullDuration > end + 1e-3 || bufStart > 0) ? fullDuration : null
    this.heldPosition = bufStart
    this.resetLanes()
  }

  unload(): void {
    this.stop()
    this.trackId = null
    this.buffer = null
    this.bufStart = 0
    this.fullDuration = null
    this.heldPosition = 0
    this.resetLanes()
  }

  /** when（AudioContext 時刻）に offset 秒（曲の中の位置）から鳴らす */
  start(when: number, offset: number): void {
    if (!this.buffer) return
    this.stopSource()
    const off = this.frameOffset(clamp(offset, this.bufStart, Math.max(this.bufStart, this.available - 0.001)))
    const at = this.frameTime(Math.max(when, this.ctx.currentTime))
    this.source = this.voice(this.buffer, at, off - this.bufStart, 0)
    this.stretch = null
    this.loop = null
    this.startCtxTime = at
    this.startOffset = off
    this.plannedStop = Infinity
  }

  /** when に止まるよう予約する（つなぎで抜けていく曲） */
  stopAt(when: number): void {
    if (!this.source) return
    this.plannedStop = when
    for (const v of [this.source, this.stretch?.tail]) {
      try {
        v?.node.stop(Math.max(when, this.ctx.currentTime))
      } catch {
        // すでに止まっている
      }
    }
  }

  /** stopAt の予約を取り消して、曲の最後まで流す（後から呼んだ stop の時刻が使われる） */
  clearStop(): void {
    if (!this.source || !this.buffer) return
    this.plannedStop = Infinity
    for (const v of [this.source, this.stretch?.tail]) {
      try {
        v?.node.stop(this.naturalEndCtxTime + 1)
      } catch {
        // すでに止まっている
      }
    }
  }

  /** ビートマッチングの伸縮をやめて、元の音を今の位置から鳴らす（つなぎを取り消したとき） */
  unstretch(): void {
    if (!this.stretch || !this.source || !this.buffer) return
    const at = this.frameTime(this.ctx.currentTime + 0.05)
    const pos = this.frameOffset(this.position(at))
    const { tail } = this.stretch
    const old = this.source
    this.stretch = null
    this.loop = null
    this.fadeOut(old, at)
    this.fadeOut(tail, at)
    this.source = this.voice(this.buffer, at, clamp(pos - this.bufStart, 0, this.buffer.duration - 0.001), XFADE_SEC)
    this.startCtxTime = at
    this.startOffset = pos
    this.plannedStop = Infinity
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
    if (this.stretch && now < this.startCtxTime) return Math.min(this.stretch.preOffset + Math.max(0, now - this.stretch.preCtx), this.duration)
    if (this.stretch) {
      // ループ中は伸縮した音の中でくり返す
      const l = this.loop
      const e = l && elapsed >= l.to ? l.from + ((elapsed - l.from) % (l.to - l.from)) : elapsed
      return Math.min(inAtOut(this.stretch.plan, e), this.duration)
    }
    const p = this.startOffset + elapsed
    return Math.min(this.wrapLoop(p), this.duration)
  }

  /** ループ中なら、くり返している位置に直す */
  private wrapLoop(p: number): number {
    const l = this.loop
    if (!l || p < l.to) return p
    return l.from + ((p - l.from) % (l.to - l.from))
  }

  /**
   * 伸縮しながら鳴らしている曲の、続きのできた音に差し替える。
   * 同じ伸縮の続き（crossfade なし）なら頭は同じ音なので、同じ時刻・同じ位置で切り替えれば継ぎ目は出ない。
   * 別のエンジンで作り直した音（crossfade あり）は、短く重ねて切り替える
   */
  grow(next: AudioBuffer, nextStart: number, finished: boolean, crossfade = false): boolean {
    if (!this.buffer) return false
    const old = this.source
    const replace = (): void => {
      this.buffer = next
      this.bufStart = nextStart
      if (finished && nextStart === 0) this.fullDuration = null
    }
    if (!old) {
      // 鳴っていない：載せる音だけ替える
      replace()
      this.heldPosition = clamp(this.heldPosition, nextStart, this.available)
      return true
    }
    if (this.stretch) return this.growTail(next, nextStart, replace, crossfade)
    const at = this.frameTime(Math.max(this.ctx.currentTime + 0.1, this.startCtxTime))
    if (at >= this.plannedStop) return false
    // 鳴らし始めも位置もサンプルちょうどなので、差し替えの位置もサンプルちょうどになる（丸めの誤差だけ消す）
    const pos = this.frameOffset(this.position(at))
    if (pos < nextStart || pos >= nextStart + next.duration) return false
    replace()
    const v = this.voice(next, at, pos - nextStart, crossfade ? XFADE_SEC : 0)
    if (this.loop) {
      v.node.loopStart = this.loop.from - nextStart
      v.node.loopEnd = this.loop.to - nextStart
      v.node.loop = true
    }
    if (Number.isFinite(this.plannedStop)) v.node.stop(this.plannedStop)
    if (crossfade) this.fadeOut(old, at)
    else {
      old.node.onended = () => old.disconnect()
      try {
        old.node.stop(at)
      } catch {
        // すでに止まっている
      }
    }
    this.source = v
    this.startCtxTime = at
    this.startOffset = pos
    return true
  }

  /**
   * ビートマッチングで伸縮した音を鳴らしている間の差し替え：伸縮の後ろを鳴らす元の音（tail）を新しい音で作り直す。
   * tail がまだ鳴っていなければ同じ時刻に新しい音で予約し直し、鳴っていれば今の位置から新しい音に切り替える
   */
  private growTail(next: AudioBuffer, nextStart: number, replace: () => void, crossfade: boolean): boolean {
    const st = this.stretch!
    const now = this.ctx.currentTime
    const tailPos = st.plan.inEnd
    if (st.tailAt > now + 0.1) {
      if (tailPos < nextStart || tailPos >= nextStart + next.duration) return false
      replace()
      const v = this.voice(next, st.tailAt, tailPos - nextStart, 0)
      if (Number.isFinite(this.plannedStop)) v.node.stop(this.plannedStop)
      const old = st.tail
      old.node.onended = () => old.disconnect()
      try {
        old.node.stop()
      } catch {
        // すでに止まっている
      }
      st.tail = v
      return true
    }
    const at = this.frameTime(now + 0.1)
    if (at >= this.plannedStop) return false
    const pos = this.frameOffset(tailPos + (at - st.tailAt))
    if (pos < nextStart || pos >= nextStart + next.duration) return false
    replace()
    const v = this.voice(next, at, pos - nextStart, crossfade ? XFADE_SEC : 0)
    if (Number.isFinite(this.plannedStop)) v.node.stop(this.plannedStop)
    const old = st.tail
    if (crossfade) this.fadeOut(old, at)
    else {
      old.node.onended = () => old.disconnect()
      try {
        old.node.stop(at)
      } catch {
        // すでに止まっている
      }
    }
    st.tail = v
    st.tailAt = at
    return true
  }

  /** 音を1つ鳴らす：at に、音の中の off 秒から。fadeIn 秒かけて大きくする（0 ならそのまま） */
  private voice(buffer: AudioBuffer, at: number, off: number, fadeIn: number): Voice {
    const node = this.ctx.createBufferSource()
    node.buffer = buffer
    const gain = this.ctx.createGain()
    if (fadeIn > 0) {
      gain.gain.setValueAtTime(0, at)
      gain.gain.linearRampToValueAtTime(1, at + fadeIn)
    }
    node.connect(gain).connect(this.input)
    node.start(at, off)
    return {
      node,
      gain,
      disconnect: () => {
        node.disconnect()
        gain.disconnect()
      },
    }
  }

  /** at から短く小さくして止める */
  private fadeOut(v: Voice, at: number): void {
    v.gain.gain.cancelScheduledValues(at)
    v.gain.gain.setValueAtTime(1, at)
    v.gain.gain.linearRampToValueAtTime(0, at + XFADE_SEC)
    v.node.onended = () => v.disconnect()
    try {
      v.node.stop(at + XFADE_SEC + 0.01)
    } catch {
      // すでに止まっている
    }
  }

  /**
   * 時刻をサンプルの境目に合わせる（切り上げ）。サンプルの途中から鳴らすと、あとで音を差し替えたときに
   * 新しい音の位置が半端になって継ぎ目が出るので、鳴らし始めはいつもサンプルちょうどにする
   */
  private frameTime(t: number): number {
    const sr = this.ctx.sampleRate
    return Math.ceil(t * sr - 1e-6) / sr
  }

  /** 曲の中の位置をサンプルちょうどに丸める */
  private frameOffset(sec: number): number {
    const sr = this.buffer?.sampleRate ?? this.ctx.sampleRate
    return Math.round(sec * sr) / sr
  }

  /**
   * 線を予約する。startTime（AudioContext 時刻）が拍0。
   * 予約より前の今の時点で、線の最初の値にしておく（入ってくる曲が音量0で待つなど）。
   */
  scheduleLanes(lanes: Lanes, startTime: number, secPerBeat: number): void {
    this.lastLanes = { lanes, startTime, secPerBeat }
    const now = this.ctx.currentTime
    // エコーの間隔は付点8分（3/4拍）
    this.echoDelay.delayTime.setValueAtTime(Math.min(4, secPerBeat * 0.75), now)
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
    this.lastLanes = null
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
    this.loop = null
    if (tail) {
      try {
        tail.node.stop()
      } catch {
        // まだ start 前などは無視してよい
      }
      tail.disconnect()
    }
    if (!this.source) return
    const v = this.source
    this.source = null
    this.plannedStop = Infinity
    v.node.onended = null
    try {
      v.node.stop()
    } catch {
      // まだ start 前などは無視してよい
    }
    v.disconnect()
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v))
}

/** リバーブの響き（約 2.8 秒で減っていく雑音）。AudioContext ごとに1つ作って使い回す */
const impulses = new WeakMap<BaseAudioContext, AudioBuffer>()
function reverbImpulse(ctx: BaseAudioContext): AudioBuffer {
  const have = impulses.get(ctx)
  if (have) return have
  const sec = 2.8
  const n = Math.round(ctx.sampleRate * sec)
  const buf = ctx.createBuffer(2, n, ctx.sampleRate)
  let seed = 7
  const rnd = (): number => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c)
    for (let i = 0; i < n; i++) d[i] = rnd() * Math.pow(1 - i / n, 3) * 0.5
  }
  impulses.set(ctx, buf)
  return buf
}

/** 測った音の大きさ（dB。無音は -120） */
export function rmsDb(a: AnalyserNode): number {
  const x = new Float32Array(a.fftSize)
  a.getFloatTimeDomainData(x)
  let q = 0
  for (let i = 0; i < x.length; i++) q += x[i] * x[i]
  return Math.max(-120, Math.round(20 * Math.log10(Math.sqrt(q / x.length) + 1e-12)))
}
