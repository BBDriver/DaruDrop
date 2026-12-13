import { barAtMs, beatAtMs, msAtBar, msAtBeat, nextBeatMs, scaleGridTime, type BeatGrid } from '@shared/beatgrid'
import { EQ_BANDS, FLAT_GAINS, headroomDb, solveFilterGains } from '@shared/eq'
import { mediaUrl } from '@shared/ipc'
import { barLoudness, overallRms } from '@shared/autoMix'
import { beatMatchAllowed, buildTempoPlan, type TempoPlan } from '@shared/tempoPlan'
import { buildPreset, FALLBACK_BPM, fitLengthBars, outShiftBeats, type PresetId, type TransitionChoice, type TransitionSpec } from '@shared/transition'
import { inStartSecOf, outStartSec } from '@shared/transitionEdit'
import type { TempoEngine } from '@shared/types'
import { stretchBuffer, stretchGrowing, type GrowingBuffer } from './stretch/stretcher'
import { Deck, type DeckId } from './Deck'
import { PlaybackQueue } from './PlaybackQueue'
import { Analyzer } from './analysis'
import { computeWaveform, type WaveformData } from './waveform'

export type PlayerStatus = 'stopped' | 'loading' | 'playing' | 'paused'

export interface PlayerState {
  status: PlayerStatus
  playlistId: string | null
  /** 今鳴っている（鳴らそうとしている）曲 */
  currentTrackId: string | null
  /** 次に鳴る曲 */
  nextTrackId: string | null
  /** 今の曲が乗っているデッキ */
  activeDeck: DeckId
  deckTracks: Record<DeckId, string | null>
  upcoming: string[]
  shuffle: boolean
  repeat: boolean
  /** 読めなかった曲（飛ばした曲） */
  failedTrackIds: string[]
  /** 予約済み・進行中のつなぎ */
  mix: MixInfo | null
  /** 拍ごとのクリック */
  metronome: boolean
  /** ズレの測定中 */
  syncTest: boolean
}

/** 画面に出すつなぎの情報 */
export interface MixInfo {
  fromId: string
  toId: string
  preset: PresetId
  lengthBars: number
  overlapBars: number
  /** つなぎが始まる AudioContext 時刻 */
  startCtx: number
  /** つなぎが終わる（抜ける曲が止まる）時刻 */
  endCtx: number
  secPerBar: number
  /** デッキに予約済みか（false はまだ計画だけ） */
  scheduled: boolean
  beatMatch: BeatMatchInfo
  autoReason: string | null
}

/** ビートマッチングの状態（画面に出す） */
export interface BeatMatchInfo {
  /** off：しない（理由は reason）、same：テンポが同じで伸縮しない、pending：伸縮を作っている、ready：作り終えた、late：間に合わず伸縮なしでつないだ */
  state: 'off' | 'same' | 'pending' | 'ready' | 'late'
  /** 入る曲の速さの倍率（出る曲の BPM ÷ 入る曲の BPM） */
  tempo: number
  reason: string | null
  engine: TempoEngine
  /** 伸縮にかかった時間（ms） */
  renderMs: number | null
}

/** 今聞こえている位置の拍（LIVE の拍の表示・映像の u_beat 用） */
export interface BeatInfo {
  trackId: string
  deck: DeckId
  playing: boolean
  /** 聞こえている位置（秒）。出力デバイスの遅延を引いてある */
  positionSec: number
  bpm: number
  /** 曲全体で通した拍番号（端数あり） */
  beat: number
  bar: number
  /** 小節の中の拍（0 始まり、端数あり） */
  beatInBar: number
  beatsPerBar: number
}

/** 曲の組ごとに、どのつなぎ方を使うか（保存した設定か既定値） */
export type TransitionResolver = (fromId: string, toId: string) => TransitionChoice & { autoReason?: string }

interface MixPlan {
  fromId: string
  toId: string
  spec: TransitionSpec
  secPerBeat: number
  secPerBar: number
  startCtx: number
  endCtx: number
  /** 入る曲をどの位置（秒）から鳴らすか。拍グリッドがあれば最初の1拍目 */
  inOffsetSec: number
  /** オートトランジションで選んだ理由（AUTO でなければ null） */
  autoReason: string | null
  /** ビートマッチングで入る曲を伸縮する計画（しないなら null） */
  tempoPlan: TempoPlan | null
  /** 伸縮の結果を使い回すための鍵 */
  stretchKey: string | null
  beatMatch: BeatMatchInfo
}

interface ActiveMix extends MixPlan {
  outDeck: DeckId
  inDeck: DeckId
}

/** つなぎをデッキに予約するのは、つなぎの開始がこの秒数先に来たとき */
const SCHEDULE_AHEAD_SEC = 3
/** 曲の先読みを始めるのは、残りがこの秒数を切ったとき */
const PRELOAD_AHEAD_SEC = 45
/** 速さを変えた曲：鳴らし始める位置から、これだけ伸縮できたら鳴らし始める（秒） */
const START_READY_SEC = 4
/** 伸縮しながら鳴らしている曲：できている分の残りがこれより少なくなったら、続きに差し替える（秒） */
const GROW_MARGIN_SEC = 3
const TICK_MS = 50
/** ビートマッチングのあと、元のテンポへ戻すのにかける小節数（つなぎが終わってから） */
const RAMP_BARS = 8
/** MIX NOW で伸縮ができるのを待つ上限（ms） */
const MIX_NOW_WAIT_MS = 2500
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * 再生エンジン。AudioContext・マスター音量・デッキA/Bを持つ。
 * 曲の終わりが近づくと、次の曲をもう片方のデッキに載せ、つなぎ（F-09/F-10）を予約する。
 * つなぎの線（音量・EQ・フィルター）は AudioParam の予約で動かすので、音声スレッド上で正確に進む。
 * 流れ：計画（毎tick）→ 予約（開始の数秒前）→ 進行 → 完了（抜けた曲のデッキを空ける）
 */
export class Player {
  readonly ctx: AudioContext
  readonly master: GainNode
  /** 2台のデッキを足し合わせた音（解析の入力） */
  readonly mixBus: GainNode
  private readonly eqFilters: BiquadFilterNode[]
  /** EQ で持ち上げた分だけ全体を下げる（音割れ防止） */
  private readonly eqTrim: GainNode
  readonly decks: Record<DeckId, Deck>
  readonly analyzer: Analyzer

  private active: DeckId = 'A'
  private status: PlayerStatus = 'stopped'
  private queue: PlaybackQueue | null = null
  private playlistId: string | null = null
  private currentTrackId: string | null = null
  /** 予約済み・進行中のつなぎ */
  private mix: ActiveMix | null = null
  private repeat = true
  private failed = new Set<string>()
  /** 曲ごとのデコード結果（今の曲と次の曲だけ残す） */
  private buffers = new Map<string, Promise<AudioBuffer>>()
  private waveforms = new Map<string, WaveformData>()
  private listeners = new Set<(s: PlayerState) => void>()
  private timer: number | null = null
  /** playTrack の呼び出しが重なったとき、古い方を捨てるための番号 */
  private playToken = 0

  /** デコードで分かった曲の長さ（タグに長さが無かった曲の補完用） */
  onDecoded: ((trackId: string, durationSec: number) => void) | null = null
  /** 曲の組ごとのつなぎ方（画面側の設定から決める） */
  resolveTransition: TransitionResolver = () => ({ preset: 'fade', lengthBars: 8 })

  /** 伸縮の結果（鍵 → 作っている途中・でき上がり）。最近のものだけ残す */
  private stretches = new Map<string, { state: 'pending' | 'ready' | 'failed'; buffer?: AudioBuffer; ms?: number; done?: Promise<void> }>()

  /** 伸縮を頼む（同じ鍵は1回だけ）。でき上がるか失敗したら解決する */
  private requestStretch(key: string, buf: AudioBuffer, plan: TempoPlan, engine: TempoEngine): Promise<void> {
    const have = this.stretches.get(key)
    if (have) return have.done ?? Promise.resolve()
    const entry: { state: 'pending' | 'ready' | 'failed'; done?: Promise<void> } = { state: 'pending' }
    this.stretches.set(key, entry)
    while (this.stretches.size > 4) this.stretches.delete(this.stretches.keys().next().value!)
    entry.done = stretchBuffer(this.ctx, buf, plan, engine)
      .then((r) => {
        if (this.stretches.has(key)) this.stretches.set(key, { state: 'ready', buffer: r.buffer, ms: r.ms })
        this.emit()
      })
      .catch((e) => {
        console.warn('[beatmatch] 伸縮に失敗', e)
        if (this.stretches.has(key)) this.stretches.set(key, { state: 'failed' })
        this.emit()
      })
    return entry.done
  }
  /** ビートマッチングの設定（テンポ差の上限 %・伸縮のエンジン） */
  getBeatMatchSettings: () => { maxPct: number; engine: TempoEngine } = () => ({ maxPct: 8, engine: 'soundtouch' })
  /** 曲の拍グリッド（BPM が分からなければ null）。元の曲の時刻のもの */
  getTrackGrid: (trackId: string) => BeatGrid | null = () => null
  /**
   * プレイリストで変えた曲の速さ（1 = 元のまま。画面側の設定から決める）。
   * 1 でない曲は、曲全体を伸縮した音を作って鳴らす。プレイヤーの中の時刻・拍グリッドはすべて伸縮後のもの
   */
  getTrackTempo: (trackId: string) => number = () => 1
  /** デッキに載せた音の速さ（載せたあとに設定が変わっても、鳴っている音に合わせる） */
  private deckTempo: Record<DeckId, number> = { A: 1, B: 1 }
  /** 伸縮した音の速さ */
  private bufferTempo = new WeakMap<AudioBuffer, number>()
  /** 縮めた拍グリッドの使い回し（毎回作ると、拍グリッドごとに覚えている計算がやり直しになる） */
  private scaledGrids = new WeakMap<BeatGrid, { tempo: number; grid: BeatGrid }>()

  /** 曲の速さ：デッキに載っていればその音の速さ、なければ今の設定 */
  tempoOf(trackId: string): number {
    for (const id of ['A', 'B'] as DeckId[]) if (this.decks[id].trackId === trackId) return this.deckTempo[id]
    return this.getTrackTempo(trackId)
  }

  /** プレイヤーの中で使う拍グリッド（速さを変えた曲は、伸縮後の時刻に直したもの） */
  gridOf(trackId: string): BeatGrid | null {
    const g = this.getTrackGrid(trackId)
    if (!g) return null
    const tempo = this.tempoOf(trackId)
    if (Math.abs(tempo - 1) < 1e-6) return g
    const have = this.scaledGrids.get(g)
    if (have && have.tempo === tempo) return have.grid
    const grid = scaleGridTime(g, tempo)
    this.scaledGrids.set(g, { tempo, grid })
    return grid
  }

  /** デッキに曲を載せる（載せた音の速さを覚える）。growing：伸縮しながら鳴らす曲の、作っている途中の音 */
  private loadDeck(id: DeckId, trackId: string, buf: AudioBuffer, growing?: GrowingBuffer): void {
    const g = growing && !growing.finished ? growing : null
    this.decks[id].load(trackId, buf, g ? g.duration : undefined)
    this.deckTempo[id] = this.bufferTempo.get(buf) ?? 1
    this.deckGrowing[id] = g
    if (g) this.followGrowth(id, trackId, g)
  }

  /** デッキに載せている、作っている途中の音 */
  private deckGrowing: Record<DeckId, GrowingBuffer | null> = { A: null, B: null }

  /**
   * 伸縮しながら鳴らしている曲：続きができるたびに、鳴らしている音を差し替える。
   * 差し替えのたびに音を作り直すので、長さが倍になるか、残りが少なくなったら差し替える（でき上がったら必ず）
   */
  private followGrowth(id: DeckId, trackId: string, g: GrowingBuffer): void {
    const deck = this.decks[id]
    const tempo = this.deckTempo[id]
    const off = g.onProgress(() => {
      if (this.deckGrowing[id] !== g || deck.trackId !== trackId || !deck.buffer) {
        off()
        return
      }
      const have = deck.buffer.length
      const starving = deck.position() > deck.available - GROW_MARGIN_SEC
      if (!g.finished && !(g.available >= have * 2 || (starving && g.available > have))) return
      const next = g.prefix()
      this.bufferTempo.set(next, tempo)
      deck.grow(next, g.finished)
      if (g.finished) {
        this.deckGrowing[id] = null
        off()
        this.emit()
      }
    })
  }

  /** 曲全体を伸縮するジョブ（鍵ごと）。でき上がったら消す */
  private growingJobs = new Map<string, Promise<GrowingBuffer>>()

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'playback' })
    // デッキ → ミックス → マスター音量 → 出力。解析はマスター音量の手前から取り、
    // 音量つまみを下げても映像の反応が変わらないようにする
    // イコライザはミックスとマスター音量のあいだ（解析には入れない：EQ で映像の反応が変わらないように）
    this.mixBus = this.ctx.createGain()
    this.master = this.ctx.createGain()
    this.eqFilters = EQ_BANDS.map((b) => {
      const f = this.ctx.createBiquadFilter()
      f.type = b.type
      f.frequency.value = b.corner ?? b.freq
      f.Q.value = b.q
      f.gain.value = 0
      return f
    })
    this.eqTrim = this.ctx.createGain()
    let node: AudioNode = this.mixBus
    for (const f of this.eqFilters) {
      node.connect(f)
      node = f
    }
    node.connect(this.eqTrim)
    this.eqTrim.connect(this.master)
    this.master.connect(this.ctx.destination)
    this.decks = {
      A: new Deck('A', this.ctx, this.mixBus),
      B: new Deck('B', this.ctx, this.mixBus),
    }
    this.analyzer = new Analyzer(this.ctx, this.mixBus)
    this.analyzer.start()
    this.timer = window.setInterval(() => this.tick(), TICK_MS)
  }

  // ---- 購読 ----

  subscribe(fn: (s: PlayerState) => void): () => void {
    this.listeners.add(fn)
    fn(this.getState())
    return () => this.listeners.delete(fn)
  }

  /** 鳴らしているプレイリスト */
  get currentPlaylistId(): string | null {
    return this.playlistId
  }

  getState(): PlayerState {
    return {
      status: this.status,
      playlistId: this.playlistId,
      currentTrackId: this.currentTrackId,
      nextTrackId: this.mix?.toId ?? this.queue?.peekNext(this.repeat) ?? null,
      activeDeck: this.active,
      deckTracks: { A: this.decks.A.trackId, B: this.decks.B.trackId },
      upcoming: this.queue?.upcoming() ?? [],
      shuffle: this.queue?.isShuffle ?? false,
      repeat: this.repeat,
      metronome: this.metronome,
      syncTest: this.syncTestStart !== null,
      failedTrackIds: [...this.failed],
      mix: this.mix ? this.toInfo(this.mix, true) : null,
    }
  }

  private emit(): void {
    const s = this.getState()
    for (const fn of this.listeners) fn(s)
  }

  // ---- 位置・波形 ----

  /** 今の曲の位置と長さ（秒） */
  getPosition(): { position: number; duration: number } {
    const d = this.decks[this.active]
    return { position: d.position(), duration: d.duration }
  }

  getDeckPosition(id: DeckId): { position: number; duration: number } {
    const d = this.decks[id]
    return { position: d.position(), duration: d.duration }
  }

  /** 出力デバイスの遅延（秒）。鳴らした音が耳に届くまで */
  outputLatencySec(): number {
    const c = this.ctx as AudioContext & { outputLatency?: number }
    return (c.outputLatency || 0) + (c.baseLatency || 0)
  }

  /**
   * 今聞こえている位置の拍。つなぎの途中は、後半に入ったら入ってくる曲の拍にする。
   * 拍グリッドが無い曲・何も鳴っていなければ null
   */
  getBeat(): BeatInfo | null {
    if (this.syncTestStart !== null) return this.syncTestBeat()
    let deckId = this.active
    const m = this.mix
    const now = this.ctx.currentTime
    if (m && now >= (m.startCtx + m.endCtx) / 2) deckId = m.inDeck
    const deck = this.decks[deckId]
    const trackId = deck.trackId
    if (!trackId) return null
    const g = this.gridOf(trackId)
    if (!g) return null
    const heard = deck.isRunning ? deck.position(now - this.outputLatencySec()) : deck.position()
    const p = barAtMs(g, heard * 1000)
    return {
      trackId,
      deck: deckId,
      playing: this.status === 'playing' && deck.isRunning,
      positionSec: heard,
      bpm: p.bpm * deck.tempoAt(now),
      beat: p.beat,
      bar: p.bar,
      beatInBar: p.beatInBar,
      beatsPerBar: p.beatsPerBar,
    }
  }

  /** デッキの「聞こえている」位置を、元の曲の中の秒にしたもの（速さを変えて鳴らしている曲でも、曲データの拍グリッドと合う） */
  getSourcePosition(id: DeckId): number {
    return this.getHeardPosition(id) * this.deckTempo[id]
  }

  /** デッキの「聞こえている」位置（秒）。出力デバイスの遅延を引く */
  getHeardPosition(id: DeckId): number {
    const d = this.decks[id]
    return d.isRunning ? d.position(this.ctx.currentTime - this.outputLatencySec()) : d.position()
  }

  /** 曲をデコードする（TRACKS の細かい波形用。再生用と同じ置き場を使う） */
  loadTrackBuffer(trackId: string): Promise<AudioBuffer> {
    return this.loadOriginal(trackId)
  }

  // ---- ズレの測定（SETTINGS） ----

  /** 測定用のクリックの拍0の AudioContext 時刻（測定中でなければ null） */
  private syncTestStart: number | null = null
  private syncClickedUpTo = -1
  private static readonly SYNC_BPM = 120

  get syncTestOn(): boolean {
    return this.syncTestStart !== null
  }

  /**
   * 音と映像のズレを測る：曲を止めている間、120BPM のクリックを鳴らし、拍の時計もそれに合わせる。
   * 出力画面（Beat Bars など）や SETTINGS の点滅とクリックが同時になるよう、ズレ補正を動かして合わせる
   */
  async setSyncTest(on: boolean): Promise<void> {
    if (on) {
      if (this.status !== 'stopped') return
      await this.ctx.resume()
      this.syncTestStart = this.ctx.currentTime + 0.2
      this.syncClickedUpTo = -1
    } else {
      this.syncTestStart = null
    }
    this.emit()
  }

  private syncTestBeat(): BeatInfo {
    const bps = Player.SYNC_BPM / 60
    const heard = this.ctx.currentTime - this.outputLatencySec() - (this.syncTestStart ?? 0)
    const beat = heard * bps
    return {
      trackId: '',
      deck: this.active,
      playing: heard >= 0,
      positionSec: heard,
      bpm: Player.SYNC_BPM,
      beat,
      bar: Math.floor(beat / 4),
      beatInBar: ((beat % 4) + 4) % 4,
      beatsPerBar: 4,
    }
  }

  private scheduleSyncClicks(now: number): void {
    const start = this.syncTestStart
    if (start === null) return
    const period = 60 / Player.SYNC_BPM
    const to = Math.floor((now + 0.25 - start) / period)
    for (let k = Math.max(this.syncClickedUpTo + 1, Math.ceil((now - start) / period)); k <= to; k++) {
      this.click(start + k * period, k % 4 === 0)
      this.syncClickedUpTo = k
    }
  }

  // ---- クリック（拍の確認用） ----

  private metronome = false
  /** 予約済みのクリックの、曲内の拍番号（デッキと曲ごと） */
  private clickedUpTo = new Map<string, number>()

  get metronomeOn(): boolean {
    return this.metronome
  }

  /** 拍ごとにクリックを鳴らす（小節の頭は高い音）。今聞こえている曲の拍グリッドで鳴る */
  setMetronome(on: boolean): void {
    this.metronome = on
    this.clickedUpTo.clear()
    this.emit()
  }

  private scheduleClicks(now: number): void {
    const AHEAD = 0.25
    // つなぎの途中は、聞こえている方（getBeat と同じ決め方）のデッキで鳴らす
    let deckId = this.active
    const m = this.mix
    if (m && now >= (m.startCtx + m.endCtx) / 2) deckId = m.inDeck
    const deck = this.decks[deckId]
    if (!deck.trackId || !deck.isRunning) return
    const g = this.gridOf(deck.trackId)
    if (!g) return
    const key = deckId + ':' + deck.trackId
    const posNow = deck.position(now)
    const from = Math.ceil(beatAtMs(g, posNow * 1000) - 1e-6)
    const to = beatAtMs(g, (posNow + AHEAD) * 1000)
    // 後ろへシークしたら、予約済みの印を捨てる
    const done = this.clickedUpTo.get(key)
    if (done !== undefined && done > to + 1) this.clickedUpTo.delete(key)
    let k = Math.max(from, (this.clickedUpTo.get(key) ?? -Infinity) + 1)
    for (; k <= to; k++) {
      const ms = msAtBeat(g, k)
      const when = now + (ms / 1000 - posNow) / deck.tempoAt(now)
      const down = barAtMs(g, ms + 0.01).beatInBar < 0.01
      this.click(when, down)
      this.clickedUpTo.set(key, k)
    }
  }

  private click(when: number, accent: boolean): void {
    const osc = this.ctx.createOscillator()
    const gain = this.ctx.createGain()
    osc.frequency.value = accent ? 1760 : 1100
    gain.gain.setValueAtTime(0, when)
    gain.gain.linearRampToValueAtTime(0.5, when + 0.001)
    gain.gain.exponentialRampToValueAtTime(0.001, when + 0.05)
    osc.connect(gain)
    // 解析（映像）には入れないよう、マスター音量の後ろへ直接つなぐ
    gain.connect(this.ctx.destination)
    osc.start(when)
    osc.stop(when + 0.06)
  }

  /**
   * オートトランジション用：曲の頭（最初の1拍目から 16 小節）と終わり（最後の 16 小節）の、小節ごとの音の大きさ。
   * 音を読み込み済みの曲だけ（まだなら null）。曲と拍グリッドごとに覚えておく
   */
  loudnessProfile(trackId: string): { head: number[]; tail: number[] } | null {
    const buf = this.readyBuffer(trackId)
    const grid = this.gridOf(trackId)
    if (!buf || !grid) return null
    const have = this.loudness.get(trackId)
    if (have && have.grid === grid) return have.value
    const x = buf.getChannelData(0)
    const rms = overallRms(x)
    const bars = (from: number, n: number): number[] => {
      const t: number[] = []
      for (let k = 0; k <= n; k++) t.push(msAtBar(grid, from + k) / 1000)
      return t
    }
    const last = barAtMs(grid, buf.duration * 1000).bar
    const head = barLoudness(x, buf.sampleRate, bars(0, 16), rms)
    const tail = barLoudness(x, buf.sampleRate, bars(Math.max(0, last - 16), Math.min(16, last)), rms)
    const value = { head, tail }
    this.loudness.set(trackId, { grid, value })
    while (this.loudness.size > 8) this.loudness.delete(this.loudness.keys().next().value!)
    return value
  }
  private loudness = new Map<string, { grid: BeatGrid; value: { head: number[]; tail: number[] } }>()

  getWaveform(trackId: string | null): WaveformData | null {
    return trackId ? (this.waveforms.get(trackId) ?? null) : null
  }

  // ---- 操作 ----

  /** プレイリストを読み込み、startTrackId（省略時は先頭）から再生する */
  async playPlaylist(
    playlistId: string,
    trackIds: string[],
    shuffle: boolean,
    startTrackId?: string,
    /** 最初の曲をどこから鳴らすか（秒） */
    startAt = 0,
  ): Promise<void> {
    this.playlistId = playlistId
    this.queue = new PlaybackQueue(trackIds, shuffle)
    this.failed.clear()
    let first: string | null
    if (startTrackId && this.queue.jumpTo(startTrackId)) {
      first = this.queue.current
    } else {
      first = this.queue.advance(false)
    }
    if (!first) {
      this.stop()
      return
    }
    await this.playTrack(first, Math.max(0, startAt))
  }

  /** 再生中のプレイリストが編集されたとき */
  updatePlaylist(playlistId: string, trackIds: string[], shuffle: boolean): void {
    if (!this.queue || playlistId !== this.playlistId) return
    this.queue.setShuffle(shuffle)
    this.queue.setTrackIds(trackIds)
    // まだ始まっていないつなぎの相手がリストから消えた・順番が変わったら予約し直す
    if (this.mix && this.mix.toId !== this.queue.peekNext(this.repeat)) this.cancelPendingMix()
    this.emit()
  }

  setRepeat(repeat: boolean): void {
    this.repeat = repeat
    if (this.mix && this.mix.toId !== this.queue?.peekNext(repeat)) this.cancelPendingMix()
    this.emit()
  }

  async togglePlay(): Promise<void> {
    if (this.status === 'playing') await this.pause()
    else if (this.status === 'paused') await this.resume()
  }

  async pause(): Promise<void> {
    if (this.status !== 'playing') return
    // AudioContext ごと止めると、予約済みの次の曲もそのまま一緒に止まる
    await this.ctx.suspend()
    this.status = 'paused'
    this.emit()
  }

  async resume(): Promise<void> {
    if (this.status !== 'paused') return
    await this.ctx.resume()
    this.status = 'playing'
    this.emit()
  }

  stop(): void {
    this.playToken++
    this.decks.A.unload()
    this.decks.B.unload()
    this.mix = null
    this.currentTrackId = null
    this.status = 'stopped'
    // キューは残す（次に play() を押すと、止めた曲の頭から始まる）
    void this.ctx.resume()
    this.emit()
  }

  /** 一時停止中なら再開、停止中ならキューの今の曲を頭から。キューが無ければ false */
  async play(): Promise<boolean> {
    if (this.status === 'paused') {
      await this.resume()
      return true
    }
    if (this.status !== 'stopped') return true
    const id = this.queue?.current ?? this.queue?.advance(this.repeat) ?? null
    if (!id) return false
    await this.playTrack(id, 0)
    return true
  }

  get hasQueue(): boolean {
    return this.queue !== null
  }

  async next(): Promise<void> {
    if (!this.queue) return
    // つなぎの途中なら、入ってくる曲をそのまま残してつなぎを終える
    if (this.mix && this.ctx.currentTime >= this.mix.startCtx) {
      this.decks[this.mix.inDeck].resetLanes()
      this.finishMix()
      return
    }
    const id = this.queue.advance(this.repeat)
    if (!id) {
      this.stop()
      return
    }
    await this.playTrack(id, 0)
  }

  /** 3秒以上進んでいれば頭へ、そうでなければ前の曲へ */
  async previous(): Promise<void> {
    if (!this.queue) return
    if (this.getPosition().position > 3 || !this.queue.peekPrev()) {
      this.seek(0)
      return
    }
    const id = this.queue.back()
    if (id) await this.playTrack(id, 0)
  }

  /** キューの中の曲へ飛ぶ */
  async jumpTo(trackId: string): Promise<void> {
    if (!this.queue || !this.queue.jumpTo(trackId)) return
    await this.playTrack(trackId, 0)
  }

  seek(positionSec: number): void {
    const d = this.decks[this.active]
    if (!d.buffer) return
    this.abortMix()
    const g = this.deckGrowing[this.active]
    if (g && d.growing && positionSec > d.available - GROW_MARGIN_SEC) {
      // まだ伸縮できていないところへ飛ぶ：そこまでできるのを待ってから鳴らす
      const token = ++this.playToken
      const id = this.active
      d.stop()
      this.status = 'loading'
      this.emit()
      g.waitFor(Math.round((positionSec + START_READY_SEC) * g.sampleRate))
        .then(() => {
          if (token !== this.playToken || this.deckGrowing[id] !== g) return
          const next = g.prefix()
          this.bufferTempo.set(next, this.deckTempo[id])
          d.grow(next, g.finished)
          if (g.finished) this.deckGrowing[id] = null
          d.start(this.ctx.currentTime + 0.05, positionSec)
          this.status = 'playing'
          this.emit()
        })
        .catch(() => {})
      return
    }
    d.start(this.ctx.currentTime, positionSec)
    this.emit()
  }

  /**
   * 今すぐ次の曲へつなぎ始める（MIX NOW / Enter）。つなぎ方は曲の組の設定に従い、
   * 残りが足りなければ小節数を縮める。すでにつなぎが始まっていれば何もしない。
   */
  async mixNow(): Promise<void> {
    if (this.status !== 'playing' || !this.queue || !this.currentTrackId) return
    if (this.mix && this.ctx.currentTime >= this.mix.startCtx) return
    const nextId = this.queue.peekNext(this.repeat)
    if (!nextId || this.failed.has(nextId)) return
    const token = this.playToken
    let buf: AudioBuffer
    try {
      buf = await this.loadBuffer(nextId)
    } catch {
      this.failed.add(nextId)
      this.emit()
      return
    }
    if (token !== this.playToken || this.status !== 'playing') return
    if (this.mix && this.ctx.currentTime >= this.mix.startCtx) return
    // ビートマッチングするなら、伸縮ができるのを少し待ってから始める（間に合わなければ伸縮なし）
    const draft = this.planMix(nextId, buf.duration, this.ctx.currentTime + 0.1)
    if (draft?.tempoPlan && draft.stretchKey) {
      await Promise.race([this.requestStretch(draft.stretchKey, buf, draft.tempoPlan, draft.beatMatch.engine), sleep(MIX_NOW_WAIT_MS)])
      if (token !== this.playToken || this.status !== 'playing') return
      if (this.mix && this.ctx.currentTime >= this.mix.startCtx) return
    }
    this.cancelPendingMix()
    const plan = this.planMix(nextId, buf.duration, this.ctx.currentTime + 0.1)
    if (plan) this.scheduleMix(plan, buf)
  }

  /** 次のつなぎの予定（予約前なら計画だけ）。画面のカウントダウン用 */
  getNextMix(): MixInfo | null {
    if (this.mix) return this.toInfo(this.mix, true)
    if (this.status !== 'playing' && this.status !== 'paused') return null
    const nextId = this.queue?.peekNext(this.repeat)
    if (!nextId || !this.currentTrackId) return null
    const buf = this.readyBuffer(nextId)
    const plan = this.planMix(nextId, buf?.duration ?? Infinity)
    return plan ? this.toInfo(plan, false) : null
  }

  /** つなぎの設定が変わった：まだ始まっていないつなぎを取り消し、次の tick で立て直す */
  replanMix(): void {
    this.cancelPendingMix()
    this.emit()
  }

  /** 今つなぎの途中か（予約だけで始まっていなければ false） */
  get isMixing(): boolean {
    return !!this.mix && this.ctx.currentTime >= this.mix.startCtx
  }

  /** イコライザ（enabled が false なら全部 0dB）。値は 50ms ほどかけて動かし、プツッと鳴らないようにする */
  setEq(enabled: boolean, gains: number[]): void {
    // 画面の点の値 → 曲線が点を通るようにしたフィルターの値
    const g = enabled ? solveFilterGains(gains, this.ctx.sampleRate) : FLAT_GAINS
    const t = this.ctx.currentTime
    this.eqFilters.forEach((f, i) => f.gain.setTargetAtTime(g[i] ?? 0, t, 0.015))
    this.eqTrim.gain.setTargetAtTime(Math.pow(10, headroomDb(g, this.ctx.sampleRate) / 20), t, 0.015)
  }

  setVolume(v: number): void {
    this.master.gain.setTargetAtTime(Math.max(0, Math.min(1, v)), this.ctx.currentTime, 0.02)
  }

  async setOutputDevice(deviceId: string): Promise<void> {
    const ctx = this.ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> }
    if (!ctx.setSinkId) throw new Error('この環境では出力デバイスを切り替えられません')
    await ctx.setSinkId(deviceId)
  }

  dispose(): void {
    if (this.timer !== null) window.clearInterval(this.timer)
    this.timer = null
    this.analyzer.stop()
    void this.ctx.close()
  }

  // ---- 内部 ----

  /** 曲を今のデッキで頭から（offset 秒から）鳴らす。読めなければ次の曲へ飛ばす */
  private async playTrack(trackId: string, offset: number): Promise<void> {
    // 曲を鳴らすなら、ズレの測定はやめる
    this.syncTestStart = null
    const token = ++this.playToken
    this.mix = null
    const otherId: DeckId = this.active === 'A' ? 'B' : 'A'
    this.decks[otherId].unload()
    this.decks[this.active].stop()
    this.currentTrackId = trackId
    this.status = 'loading'
    this.emit()

    let buffer: AudioBuffer
    let growing: GrowingBuffer | undefined
    try {
      const ready = this.readyBuffer(trackId)
      if (ready || Math.abs(this.getTrackTempo(trackId) - 1) < 1e-6) buffer = ready ?? (await this.loadBuffer(trackId))
      else {
        // 速さを変えた曲：曲全体の伸縮を待たず、頭ができたら鳴らし始める（続きは鳴らしながら作る）
        const done = this.loadBuffer(trackId)
        done.catch(() => {})
        const g = await this.growingJob(trackId)
        await g.waitFor(Math.round((offset + START_READY_SEC) * g.sampleRate))
        buffer = g.prefix()
        this.bufferTempo.set(buffer, this.getTrackTempo(trackId))
        growing = g
      }
    } catch (e) {
      if (token !== this.playToken) return
      console.warn('[player] 読めない曲を飛ばします', trackId, e)
      this.failed.add(trackId)
      await this.skipAfterFailure()
      return
    }
    if (token !== this.playToken) return

    if (this.ctx.state === 'suspended') await this.ctx.resume()
    const deck = this.decks[this.active]
    this.loadDeck(this.active, trackId, buffer, growing)
    deck.start(this.ctx.currentTime + 0.05, offset)
    this.status = 'playing'
    this.pruneBuffers()
    this.emit()
  }

  /** 読めない曲のあと：まだ試していない曲があれば次へ、全部だめなら止める */
  private async skipAfterFailure(): Promise<void> {
    if (!this.queue) return this.stop()
    const total = this.queue.upcoming().length + 1
    for (let i = 0; i < total; i++) {
      const id = this.queue.advance(this.repeat)
      if (!id) break
      if (!this.failed.has(id)) {
        await this.playTrack(id, 0)
        return
      }
    }
    this.stop()
  }

  private tick(): void {
    if (this.syncTestStart !== null) this.scheduleSyncClicks(this.ctx.currentTime)
    if (this.status !== 'playing' || !this.queue) return
    const now = this.ctx.currentTime
    if (this.metronome) this.scheduleClicks(now)

    // つなぎの最中：終わったら入ってきた曲を今の曲にする
    if (this.mix) {
      if (now >= this.mix.endCtx) this.finishMix()
      return
    }

    const cur = this.decks[this.active]
    if (!cur.isRunning) return
    const remaining = cur.naturalEndCtxTime - now
    const nextId = this.queue.peekNext(this.repeat)

    // 先読み（長いつなぎでも間に合うよう早めに）
    if (nextId && !this.failed.has(nextId) && remaining < PRELOAD_AHEAD_SEC + 75) {
      void this.loadBuffer(nextId).catch(() => {
        this.failed.add(nextId)
        this.emit()
      })
    }

    // つなぎの開始が近づいたら予約する
    if (nextId && !this.failed.has(nextId)) {
      const buf = this.readyBuffer(nextId)
      if (buf) {
        const plan = this.planMix(nextId, buf.duration)
        if (plan?.tempoPlan && plan.stretchKey) this.requestStretch(plan.stretchKey, buf, plan.tempoPlan, plan.beatMatch.engine)
        if (plan && plan.startCtx - now < SCHEDULE_AHEAD_SEC) {
          this.scheduleMix(plan, buf)
          return
        }
      }
    }

    // 今の曲が終わった（次の曲の読み込みが間に合わなかった・次が読めない・最後の曲）
    if (now >= cur.naturalEndCtxTime) {
      if (nextId) void this.next()
      else this.stop()
    }
  }

  /**
   * つなぎの計画を立てる。startAt を渡すとその時刻から（MIX NOW）、
   * 省略すると「抜ける曲の終わり − つなぎの長さ」から始める。
   */
  private planMix(toId: string, toDurationSec: number, startAt?: number): MixPlan | null {
    const fromId = this.currentTrackId
    const cur = this.decks[this.active]
    if (!fromId || !cur.isRunning) return null
    const choice = this.resolveTransition(fromId, toId)
    const now = this.ctx.currentTime
    const posNow = cur.position(now)
    // 曲内の位置（秒）と AudioContext 時刻の変換（鳴っている間は1対1）
    const toCtx = (posSec: number): number => now + (posSec - posNow)
    const toPos = (ctxT: number): number => posNow + (ctxT - now)
    const grid = this.gridOf(fromId)
    // 拍の長さと拍子は、曲の終わりの区間のもの
    let secPerBeat = 60 / FALLBACK_BPM
    let beatsPerBar = 4
    if (grid) {
      const tail = barAtMs(grid, Math.max(0, cur.duration * 1000 - 1))
      secPerBeat = 60 / tail.bpm
      beatsPerBar = tail.beatsPerBar
    }
    const secPerBar = secPerBeat * beatsPerBar
    let { preset, lengthBars } = fitLengthBars(choice.preset, choice.lengthBars, secPerBar, cur.duration, toDurationSec)

    const naturalEnd = cur.naturalEndCtxTime
    const overlaps = preset === 'fade' || preset === 'bassSwap'
    // 重ねるつなぎは終わりの手前から、カットは「終わり − 長さ」の位置で、なしは曲の終わりで切り替える。
    // 編集画面でずらした分（拍単位・端数あり）も足す（編集画面と同じ計算：outStartSec）
    let start: number
    if (startAt !== undefined) {
      // MIX NOW：次の拍の頭から
      start = grid && preset !== 'none' ? toCtx(nextBeatMs(grid, toPos(startAt) * 1000) / 1000) : startAt
    } else if (preset === 'none') start = naturalEnd
    else start = toCtx(outStartSec(grid, cur.duration, preset, lengthBars, secPerBeat, beatsPerBar, outShiftBeats(choice, beatsPerBar)))
    if (start < now + 0.05) {
      // 予定の開始を過ぎていた・今すぐ始める：次の拍の頭から、残りに入るよう縮める
      start = grid ? toCtx(nextBeatMs(grid, toPos(now + 0.05) * 1000) / 1000) : now + 0.05
      if (overlaps) {
        const room = (naturalEnd - start) / secPerBar
        while (lengthBars > 1 && lengthBars > room) lengthBars = Math.floor(lengthBars / 2)
        if (lengthBars > room) preset = 'cut'
      }
    }
    // 入る曲は最初の1拍目から鳴らす（編集画面でずらしていればそこから。なしのときは曲の頭から）
    const inGrid = this.gridOf(toId)
    const inOffsetSec =
      preset === 'none' && !choice.inOffsetBeats ? 0 : inStartSecOf(inGrid, toDurationSec, choice.inOffsetBeats ?? 0, secPerBeat)
    // 編集した線は、種類と長さが保存したときのままのときだけ使う（短い曲で縮めたときはプリセットに戻す）
    const custom = choice.custom && preset === choice.preset && lengthBars === choice.lengthBars ? choice.custom : null
    const base = buildPreset(preset, lengthBars, beatsPerBar)
    const spec: TransitionSpec = custom ? { ...base, overlapBars: custom.overlapBars, out: custom.out, in: custom.in } : { ...base }
    // ループ（F-14）：曲の組で決めた小節数があればそれ（重ねるつなぎのときだけ）
    if (choice.loopBars !== undefined && spec.overlapBars > 0) spec.loopBars = choice.loopBars

    // ビートマッチング（F-12）：重ねるつなぎで、拍グリッドが両方あり、テンポ差が上限以内・拍子が同じとき
    const { maxPct, engine } = this.getBeatMatchSettings()
    const outBpm = 60 / secPerBeat
    let beatMatch: BeatMatchInfo = { state: 'off', tempo: 1, reason: null, engine, renderMs: null }
    let tempoPlan: TempoPlan | null = null
    let stretchKey: string | null = null
    const inStart = inOffsetSec < toDurationSec - 1 ? inOffsetSec : 0
    if (spec.overlapBars <= 0) beatMatch.reason = '重ねないつなぎ'
    else if (choice.beatMatch === false) beatMatch.reason = 'この組は OFF'
    else if (!grid || !inGrid) beatMatch.reason = 'BPM が分からない'
    else {
      const inPos = barAtMs(inGrid, inStart * 1000 + 1)
      const ok = beatMatchAllowed(outBpm, inPos.bpm, beatsPerBar, inPos.beatsPerBar, maxPct)
      beatMatch.tempo = ok.tempo
      if (!ok.ok) beatMatch.reason = ok.reason
      else if (Math.abs(ok.tempo - 1) < 0.0005) beatMatch = { ...beatMatch, state: 'same' }
      else {
        const matchBeats = spec.overlapBars * beatsPerBar
        const rampBeats = RAMP_BARS * inPos.beatsPerBar
        // 入る位置が拍の途中でも、そこから1拍ずつ数える（端数の拍）
        const b0 = beatAtMs(inGrid, inStart * 1000)
        const times: number[] = []
        for (let k = 0; k <= matchBeats + rampBeats; k++) {
          const t = msAtBeat(inGrid, b0 + k) / 1000
          if (t > toDurationSec - 0.5) break
          times.push(t)
        }
        if (times.length > matchBeats) {
          tempoPlan = buildTempoPlan(times, ok.tempo, matchBeats, rampBeats)
          stretchKey = `${toId}|${engine}|${ok.tempo.toFixed(6)}|${times[0].toFixed(4)}|${matchBeats}|${rampBeats}`
          const job = this.stretches.get(stretchKey)
          beatMatch = {
            ...beatMatch,
            state: job?.state === 'ready' ? 'ready' : job?.state === 'failed' ? 'late' : 'pending',
            renderMs: job?.ms ?? null,
            reason: job?.state === 'failed' ? '伸縮に失敗' : null,
          }
        } else beatMatch.reason = '入る曲が短い'
      }
    }
    return {
      fromId,
      toId,
      spec,
      secPerBeat,
      secPerBar,
      startCtx: start,
      endCtx: start + spec.overlapBars * secPerBar,
      inOffsetSec: inStart,
      autoReason: choice.autoReason ?? null,
      tempoPlan,
      stretchKey,
      beatMatch,
    }
  }

  /** 計画どおりに、入る曲をもう片方のデッキで鳴らし、2曲の線と抜ける曲の停止を予約する */
  private scheduleMix(plan: MixPlan, buf: AudioBuffer): void {
    const outDeck = this.active
    const inDeck: DeckId = outDeck === 'A' ? 'B' : 'A'
    const out = this.decks[outDeck]
    const inn = this.decks[inDeck]
    this.loadDeck(inDeck, plan.toId, buf)
    inn.scheduleLanes(plan.spec.in, plan.startCtx, plan.secPerBeat)
    const job = plan.stretchKey ? this.stretches.get(plan.stretchKey) : undefined
    if (plan.tempoPlan && job?.state === 'ready' && job.buffer) {
      inn.startStretched(plan.startCtx, job.buffer, plan.tempoPlan)
      plan = { ...plan, beatMatch: { ...plan.beatMatch, state: 'ready', renderMs: job.ms ?? null } }
    } else {
      inn.start(plan.startCtx, plan.inOffsetSec)
      if (plan.tempoPlan) {
        // 伸縮が間に合わなかった：伸縮なしでつなぐ（音は途切れさせない）
        plan = { ...plan, tempoPlan: null, beatMatch: { ...plan.beatMatch, state: 'late', reason: '伸縮が間に合わない' } }
      }
    }
    out.scheduleLanes(plan.spec.out, plan.startCtx, plan.secPerBeat)
    if (plan.spec.loopBars > 0) {
      // つなぎの開始位置から loopBars 小節をくり返す（曲の終わりに入っていかないように）
      const from = out.position(this.ctx.currentTime) + (plan.startCtx - this.ctx.currentTime) * out.tempoAt()
      out.setLoop(from, from + plan.spec.loopBars * plan.secPerBar)
    }
    out.stopAt(plan.endCtx)
    this.mix = { ...plan, outDeck, inDeck }
    this.emit()
  }

  /** つなぎが終わった：抜けた曲のデッキを空け、入ってきた曲を今の曲にする */
  private finishMix(): void {
    const m = this.mix
    if (!m || !this.queue) return
    this.decks[m.outDeck].unload()
    this.active = m.inDeck
    this.queue.advance(this.repeat)
    this.currentTrackId = m.toId
    this.mix = null
    this.pruneBuffers()
    this.emit()
  }

  /** まだ始まっていないつなぎを取り消す（始まっていれば何もしない） */
  private cancelPendingMix(): void {
    if (!this.mix || this.ctx.currentTime >= this.mix.startCtx) return
    this.abortMix()
  }

  /** つなぎを取り消して、今の曲だけが普通に鳴っている状態に戻す */
  private abortMix(): void {
    const m = this.mix
    if (!m) return
    this.mix = null
    this.decks[m.inDeck].unload()
    const out = this.decks[m.outDeck]
    out.resetLanes()
    out.clearLoop()
    out.clearStop()
    this.emit()
  }

  private toInfo(p: MixPlan, scheduled: boolean): MixInfo {
    return {
      fromId: p.fromId,
      toId: p.toId,
      preset: p.spec.preset,
      lengthBars: p.spec.lengthBars,
      overlapBars: p.spec.overlapBars,
      startCtx: p.startCtx,
      endCtx: p.endCtx,
      secPerBar: p.secPerBar,
      scheduled,
      beatMatch: p.beatMatch,
      autoReason: p.autoReason,
    }
  }

  /** デコード済みならその AudioBuffer、まだなら null */
  private readyCache = new Map<string, AudioBuffer>()
  private readyBuffer(trackId: string): AudioBuffer | null {
    return this.readyCache.get(this.bufferKey(trackId)) ?? null
  }

  /** 再生用の音の置き場の鍵。速さを変えた曲は、速さと伸縮のエンジンごとに別に持つ */
  private bufferKey(trackId: string, tempo = this.getTrackTempo(trackId)): string {
    if (Math.abs(tempo - 1) < 1e-6) return trackId
    return `${trackId}@${tempo.toFixed(6)}|${this.getBeatMatchSettings().engine}`
  }

  /** 再生用の音：速さを変えた曲は、曲全体を伸縮した音（音程はそのまま） */
  private loadBuffer(trackId: string): Promise<AudioBuffer> {
    const tempo = this.getTrackTempo(trackId)
    if (Math.abs(tempo - 1) < 1e-6) return this.loadOriginal(trackId)
    const key = this.bufferKey(trackId, tempo)
    const cached = this.buffers.get(key)
    if (cached) return cached
    const p = (async () => {
      const g = await this.growingJob(trackId)
      const buffer = await g.done
      this.growingJobs.delete(key)
      this.bufferTempo.set(buffer, tempo)
      this.readyCache.set(key, buffer)
      // 伸縮した音ができたら、元の音は今の曲・次の曲で要らなければ捨てる（メモリを倍にしない）
      this.pruneBuffers()
      this.emit()
      return buffer
    })()
    this.buffers.set(key, p)
    p.catch(() => {
      this.buffers.delete(key)
      this.readyCache.delete(key)
      this.growingJobs.delete(key)
    })
    return p
  }

  /** 曲全体を伸縮するジョブを始める（同じ曲・速さ・エンジンなら使い回す） */
  private growingJob(trackId: string): Promise<GrowingBuffer> {
    const tempo = this.getTrackTempo(trackId)
    const key = this.bufferKey(trackId, tempo)
    const have = this.growingJobs.get(key)
    if (have) return have
    const engine = this.getBeatMatchSettings().engine
    const p = this.loadOriginal(trackId).then((src) => {
      const out = src.duration / tempo
      const plan: TempoPlan = { segments: [{ inStart: 0, inEnd: src.duration, tempo, outStart: 0, outEnd: out }], outDuration: out, inEnd: src.duration }
      return stretchGrowing(this.ctx, src, plan, engine)
    })
    this.growingJobs.set(key, p)
    p.catch(() => this.growingJobs.delete(key))
    return p
  }

  /** 元の音（デコードしただけ） */
  private loadOriginal(trackId: string): Promise<AudioBuffer> {
    const cached = this.buffers.get(trackId)
    if (cached) return cached
    const p = (async () => {
      const res = await fetch(mediaUrl(trackId))
      if (!res.ok) throw new Error(`読み込み失敗 (${res.status})`)
      const data = await res.arrayBuffer()
      const buf = await this.ctx.decodeAudioData(data)
      this.readyCache.set(trackId, buf)
      if (!this.waveforms.has(trackId)) this.waveforms.set(trackId, computeWaveform(buf))
      this.onDecoded?.(trackId, buf.duration)
      this.emit()
      return buf
    })()
    this.buffers.set(trackId, p)
    p.catch(() => {
      this.buffers.delete(trackId)
      this.readyCache.delete(trackId)
    })
    return p
  }

  /** メモリを増やし続けないよう、今の曲・次の曲・デッキに載っている曲以外のデコード結果を捨てる */
  private pruneBuffers(): void {
    const keep = new Set<string>()
    /** 曲の再生用の音を残す。伸縮した音がまだできていなければ、元の音も残す（作るのに要る） */
    const keepTrack = (id: string, tempo: number): void => {
      const k = this.bufferKey(id, tempo)
      keep.add(k)
      if (k !== id && !this.readyCache.has(k)) keep.add(id)
    }
    for (const id of ['A', 'B'] as DeckId[]) {
      const t = this.decks[id].trackId
      if (t) keepTrack(t, this.deckTempo[id])
    }
    if (this.currentTrackId) keepTrack(this.currentTrackId, this.tempoOf(this.currentTrackId))
    const n = this.queue?.peekNext(this.repeat)
    if (n) keepTrack(n, this.getTrackTempo(n))
    for (const id of [...this.buffers.keys()]) {
      if (!keep.has(id)) {
        this.buffers.delete(id)
        this.readyCache.delete(id)
      }
    }
    // 要らなくなった曲の伸縮はやめる（ワーカーごと止める）
    for (const [key, job] of [...this.growingJobs]) {
      if (keep.has(key)) continue
      this.growingJobs.delete(key)
      void job.then((g) => g.cancel()).catch(() => {})
    }
    // 波形は小さいので多めに残す（直近50曲）
    if (this.waveforms.size > 50) {
      for (const id of [...this.waveforms.keys()].slice(0, this.waveforms.size - 50)) {
        if (!keep.has(id)) this.waveforms.delete(id)
      }
    }
  }
}
