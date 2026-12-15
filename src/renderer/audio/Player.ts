import { barAtMs, beatAtMs, msAtBar, msAtBeat, nextBeatMs, scaleGridTime, type BeatGrid } from '@shared/beatgrid'
import { EQ_BANDS, FLAT_GAINS, headroomDb, solveFilterGains } from '@shared/eq'
import { mediaUrl } from '@shared/ipc'
import { barLoudness, overallRms } from '@shared/autoMix'
import { beatMatchAllowed, buildTempoPlan, type TempoPlan } from '@shared/tempoPlan'
import { buildPreset, FALLBACK_BPM, fitLengthBars, outShiftBeats, type PresetId, type TransitionChoice, type TransitionSpec } from '@shared/transition'
import { inStartSecOf, outStartSec } from '@shared/transitionEdit'
import type { TempoEngine } from '@shared/types'
import { stretchBuffer, stretchGrowing, type GrowingBuffer } from './stretch/stretcher'
import type { StretchEngineId } from './stretch/engines'
import { Deck, rmsDb, type DeckId } from './Deck'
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
  /** 続きから鳴らす用意（F-2）。▶ でここから鳴らす */
  cued: { trackId: string; at: number } | null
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
  /** 入る曲の速さの倍率（抜ける曲の BPM ÷ 入る曲の BPM）。つなぎの間、入る曲を抜ける曲の BPM に合わせる */
  tempo: number
  reason: string | null
  /** 伸縮に使う（使った）エンジン */
  engine: StretchEngineId | null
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
  /** ビートマッチングで入る曲を伸縮する計画（入る曲のデッキの時刻。しないなら null） */
  inPlan: TempoPlan | null
  /** つなぎの予約を取り消せなくなる時刻（＝ startCtx） */
  rampStartCtx: number
  /** 抜ける曲の、つなぎの開始の位置（曲の中の秒） */
  outStartPos: number
  /** ループ（F-14）の終わりの位置（抜ける曲の中の秒。ループしなければ null） */
  loopToPos: number | null
  /** 伸縮の結果を使い回すための鍵（エンジンの前まで） */
  stretchKey: string | null
  /** MIX NOW で頼んだ開始（計画をやり直すとき用） */
  mixNowAt?: number
  beatMatch: BeatMatchInfo
}

/** つなぎに入る曲の音：でき上がった音か、伸縮しながらの途中のジョブ */
interface MixSource {
  ready: AudioBuffer | null
  growing: GrowingBuffer | null
  duration: number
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
/** ビートマッチング：つなぎが終わってから、入る曲を元のテンポへ戻すのにかける小節数 */
const RAMP_BARS = 4
/** MIX NOW：これだけ先の拍から始める（秒。入る曲の伸縮がまだなら、そのあいだに作る） */
const MIX_NOW_LEAD_SEC = 0.6
/** 速さを変えた曲：鳴らし始めるのにこれだけ待っても伸縮が進まなければ、作り直す（ms） */
const START_TIMEOUT_MS = 8000
/** 読み込み中のまま、これだけたったら読み込み直す（秒） */
const LOADING_TIMEOUT_SEC = 40

/** p がms 以内に終わらなければ reject */
function withTimeout<T>(p: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = window.setTimeout(() => reject(new Error(message)), ms)
    p.then(
      (v) => {
        window.clearTimeout(t)
        resolve(v)
      },
      (e) => {
        window.clearTimeout(t)
        reject(e)
      },
    )
  })
}

/** つなぎに入る曲：頭からこれだけ伸縮できていれば鳴らし始めてよい（秒） */
const IN_READY_SEC = 30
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
  private eqFilters!: BiquadFilterNode[]
  /** EQ で持ち上げた分だけ全体を下げる（音割れ防止） */
  private eqTrim!: GainNode
  /** 最後に設定したイコライザ（作り直したあとにかけ直す） */
  private lastEq: { enabled: boolean; gains: number[] } | null = null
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
  /** 1曲だけ聞く（TIMELINE で曲を通して聞きながら編集する）：次の曲へつながず、曲の終わりで止める */
  private solo = false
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

  /** 伸縮を頼む（同じ鍵は1回だけ）。でき上がるか失敗したら解決する。plan の時刻は buf の中の秒 */
  private requestStretch(key: string, buf: AudioBuffer, plan: TempoPlan, engine: StretchEngineId): Promise<void> {
    const have = this.stretches.get(key)
    if (have) return have.done ?? Promise.resolve()
    const entry: { state: 'pending' | 'ready' | 'failed'; done?: Promise<void> } = { state: 'pending' }
    this.stretches.set(key, entry)
    // 1曲分で 100MB 近くになるので、多くは残さない（要らなくなった曲の分は pruneBuffers でも捨てる）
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

  /**
   * 伸縮のやり方。auto：すぐ要るときは SoundTouch（速い）で作って鳴らし、裏で Rubber Band（音がよい）でも作って、
   * できたら差し替える。soundtouch / rubberband：そのエンジンだけ
   */
  getBeatMatchSettings: () => { maxPct: number; mode: TempoEngine } = () => ({ maxPct: 8, mode: 'auto' })

  /** すぐ要るときに使うエンジン */
  private fastEngine(): StretchEngineId {
    return this.getBeatMatchSettings().mode === 'rubberband' ? 'rubberband' : 'soundtouch'
  }

  /** 使うエンジン（よい方を後に） */
  private engines(): StretchEngineId[] {
    const m = this.getBeatMatchSettings().mode
    return m === 'auto' ? ['soundtouch', 'rubberband'] : [m]
  }

  /** ビートマッチングの伸縮で、できているもののうち一番よいもの */
  private bestStretch(key: string): { buffer: AudioBuffer; ms: number | null; engine: StretchEngineId } | null {
    for (const engine of [...this.engines()].reverse()) {
      const j = this.stretches.get(`${key}|${engine}`)
      if (j?.state === 'ready' && j.buffer) return { buffer: j.buffer, ms: j.ms ?? null, engine }
    }
    return null
  }

  /** ビートマッチングの伸縮の状態（画面用） */
  private stretchState(key: string): 'pending' | 'ready' | 'failed' {
    if (this.bestStretch(key)) return 'ready'
    const all = this.engines().map((e) => this.stretches.get(`${key}|${e}`)?.state)
    return all.length > 0 && all.every((x) => x === 'failed') ? 'failed' : 'pending'
  }

  /**
   * 入る曲の伸縮を頼む。伸縮は元の音（デコードしただけ）から作る（プレイリストで BPM を変えた曲を二重に伸縮しない・
   * 伸縮しながらの曲の続きを待たない）。計画は入る曲のデッキの時刻なので、元の音の時刻と速さに直して渡す
   */
  private ensureInStretch(plan: MixPlan): void {
    if (!plan.inPlan || !plan.stretchKey) return
    const key = plan.stretchKey
    if (this.engines().every((e) => this.stretches.has(`${key}|${e}`))) return
    const tp = this.getTrackTempo(plan.toId)
    const inPlan = plan.inPlan
    const src: TempoPlan = {
      outDuration: inPlan.outDuration,
      inEnd: inPlan.inEnd * tp,
      segments: inPlan.segments.map((x) => ({ ...x, inStart: x.inStart * tp, inEnd: x.inEnd * tp, tempo: x.tempo * tp })),
    }
    void this.loadOriginal(plan.toId)
      .then((buf) => {
        if (src.inEnd > buf.duration + 1e-3) return
        for (const engine of this.engines()) void this.requestStretch(`${key}|${engine}`, buf, src, engine)
      })
      .catch(() => {})
  }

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

  /**
   * デッキに曲を載せる（載せた音の速さを覚える）。
   * growing：伸縮しながら鳴らす曲の、作っている途中のジョブ（buf はその一部。bufStart は buf の頭の曲内の秒）
   */
  private loadDeck(id: DeckId, trackId: string, buf: AudioBuffer, growing?: GrowingBuffer | null, bufStart = 0): void {
    const g = growing && !growing.finished ? growing : null
    this.decks[id].load(trackId, buf, g ? g.duration : undefined, bufStart)
    this.deckTempo[id] = this.bufferTempo.get(buf) ?? 1
    this.deckSource[id] = growing ?? this.bufferJob.get(buf) ?? null
    this.deckGrowing[id] = g
    if (g) this.followGrowth(id, trackId, g)
  }

  /** デッキに載せている、作っている途中のジョブ */
  private deckGrowing: Record<DeckId, GrowingBuffer | null> = { A: null, B: null }
  /** デッキで鳴らしている音を作ったジョブ（差し替えるとき、同じジョブの続きなら重ねずに切り替える） */
  private deckSource: Record<DeckId, GrowingBuffer | null> = { A: null, B: null }
  /** でき上がった音を作ったジョブ */
  private bufferJob = new WeakMap<AudioBuffer, GrowingBuffer>()

  /**
   * 伸縮しながら鳴らしている曲：続きができるたびに、鳴らしている音を差し替える。
   * 差し替えのたびに音を作り直すので、長さが倍になるか、残りが少なくなったら差し替える。
   * でき上がったら setReady が全体に差し替える
   */
  private followGrowth(id: DeckId, trackId: string, g: GrowingBuffer): void {
    const deck = this.decks[id]
    const tempo = this.deckTempo[id]
    const off = g.onProgress(() => {
      if (this.deckGrowing[id] !== g || deck.trackId !== trackId || !deck.buffer) {
        off()
        return
      }
      if (g.finished) {
        off()
        return
      }
      const sr = g.sampleRate
      const pos = deck.position()
      const r = g.rangeAt(Math.round(pos * sr))
      if (!r) return
      const haveTo = Math.round(deck.available * sr)
      const haveLen = haveTo - Math.round(deck.availableFrom * sr)
      const starving = pos > deck.available - GROW_MARGIN_SEC
      if (!(r[1] - haveTo >= Math.max(haveLen, 8 * sr) || (starving && r[1] > haveTo))) return
      const w = g.window(Math.round(pos * sr))
      if (!w) return
      this.bufferTempo.set(w.buffer, tempo)
      deck.grow(w.buffer, w.start, false)
    })
  }

  /** 曲全体を伸縮するジョブ（鍵|エンジン|作り始めの秒）。でき上がったら消す */
  private growingJobs = new Map<string, Promise<GrowingBuffer>>()
  /** 作り始めたジョブ（すぐ見たいとき用） */
  private liveJobs = new Map<string, GrowingBuffer>()
  /** でき上がった音を作ったエンジン */
  private readyEngine = new WeakMap<AudioBuffer, StretchEngineId>()
  /** Rubber Band で作り直し始めた曲（鍵） */
  private upgrading = new Set<string>()

  /**
   * 録音（F-1）：マスター音量の後ろ（スピーカーに出している最後の音）を AudioWorklet に分けて流す。
   * 出力にはつながないので、音を出す流れには何も足さない。戻り値で止める
   */
  async startRecordingTap(workletUrl: string, onChunk: (l: Float32Array, r: Float32Array) => void): Promise<() => Promise<void>> {
    if (!this.recorderModule) this.recorderModule = this.ctx.audioWorklet.addModule(workletUrl)
    await this.recorderModule
    const node = new AudioWorkletNode(this.ctx, 'daru-recorder', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' })
    let done: (() => void) | null = null
    node.port.onmessage = (e: MessageEvent) => {
      const d = e.data as { l?: Float32Array; r?: Float32Array; done?: boolean }
      if (d.l && d.r) onChunk(d.l, d.r)
      if (d.done && done) done()
    }
    this.master.connect(node)
    return async () => {
      await new Promise<void>((res) => {
        done = res
        node.port.postMessage('stop')
        setTimeout(res, 1000)
      })
      try { this.master.disconnect(node) } catch { /* 外れていても続ける */ }
      node.port.onmessage = null
    }
  }
  private recorderModule: Promise<void> | null = null
  get sampleRate(): number {
    return this.ctx.sampleRate
  }

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'playback' })
    // デッキ → ミックス → マスター音量 → 出力。解析はマスター音量の手前から取り、
    // 音量つまみを下げても映像の反応が変わらないようにする
    // イコライザはミックスとマスター音量のあいだ（解析には入れない：EQ で映像の反応が変わらないように）
    this.mixBus = this.ctx.createGain()
    this.master = this.ctx.createGain()
    this.buildEq()
    this.master.connect(this.ctx.destination)
    this.decks = {
      A: new Deck('A', this.ctx, this.mixBus),
      B: new Deck('B', this.ctx, this.mixBus),
    }
    this.analyzer = new Analyzer(this.ctx, this.mixBus)
    this.analyzer.start()
    this.timer = window.setInterval(() => this.tick(), TICK_MS)
    // 測る仕組みは先に用意しておく（つないだ直後は値が出ないため）
    this.mon()
    this.decks.A.levels()
    this.decks.B.levels()
    // Ctrl+Shift+D：今の状態をターミナルに出す（音が出ないときの手がかり）
    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'd') this.report('[player] 状態（Ctrl+Shift+D）')
    })
    // 鳴らしているのに AudioContext が止まった（OS の出力の切り替えなど）：動かし直す
    this.ctx.onstatechange = () => {
      if (this.status === 'playing' && this.ctx.state !== 'running' && this.ctx.state !== 'closed') {
        console.warn('[player] 音の出力が止まった（' + this.ctx.state + '）。動かし直します')
        void this.ctx.resume().catch((e) => console.warn('[player] 動かし直せない', e))
      }
    }
  }

  /** いまの状態のまとめ（止まったときにターミナルへ出す） */
  diagnose(): string {
    const deck = (id: DeckId) => {
      const d = this.decks[id]
      return {
        track: d.trackId,
        running: d.isRunning,
        pos: +d.position().toFixed(2),
        window: [+d.availableFrom.toFixed(1), +d.available.toFixed(1)],
        growing: d.growing,
        tempo: this.deckTempo[id],
      }
    }
    const jobs = [...this.liveJobs.entries()].map(([k, g]) => {
      const r = g.rangeAt(0)
      return `${k} ${g.finished ? '完成' : '作成中 頭から' + (r ? (r[1] / g.sampleRate).toFixed(1) : '0') + '秒'}`
    })
    return JSON.stringify({
      status: this.status,
      ctx: this.ctx.state,
      now: +this.ctx.currentTime.toFixed(2),
      active: this.active,
      A: deck('A'),
      B: deck('B'),
      mix: this.mix ? { from: this.mix.fromId, to: this.mix.toId, start: +this.mix.startCtx.toFixed(2), end: +this.mix.endCtx.toFixed(2), bm: this.mix.beatMatch.state } : null,
      jobs,
      waitingJobs: this.growingJobs.size,
      stretches: [...this.stretches.entries()].map(([k, v]) => k.split('|').slice(-1)[0] + ':' + v.state),
    })
  }

  /** 伸縮しながらのジョブを、地図から外して止める（詰まったジョブを作り直すとき） */
  private dropJob(g: GrowingBuffer): void {
    for (const [k, v] of [...this.liveJobs]) {
      if (v !== g) continue
      this.liveJobs.delete(k)
      this.growingJobs.delete(k)
    }
    g.cancel()
  }

  /**
   * 速さを変えた曲を offset から鳴らすための音。少しできるまで待つ。
   * 待っても進まない・失敗したら、ジョブを作り直してもう一度だけ試す（SoundTouch で）
   */
  private async stretchedStart(trackId: string, offset: number): Promise<{ buffer: AudioBuffer; bufStart: number; growing: GrowingBuffer }> {
    let last: unknown = null
    for (let attempt = 0; attempt < 2; attempt++) {
      const g = await this.jobAt(trackId, attempt === 0 ? this.fastEngine() : 'soundtouch', offset)
      const sr = g.sampleRate
      // 曲の終わりより後ろは頼まない（終わりの少し手前から）
      offset = Math.max(0, Math.min(offset, g.duration - 0.5))
      try {
        await withTimeout(g.waitFor(Math.round(offset * sr), Math.round(START_READY_SEC * sr)), START_TIMEOUT_MS, '伸縮が始まらない')
        const w = g.window(Math.round(offset * sr))
        if (!w) throw new Error('伸縮した音がない')
        this.bufferTempo.set(w.buffer, this.getTrackTempo(trackId))
        return { buffer: w.buffer, bufStart: w.start, growing: g }
      } catch (e) {
        last = e
        console.warn(`[player] 伸縮して鳴らせない（${attempt + 1}回目）：${e instanceof Error ? e.message : e}`, this.diagnose())
        this.dropJob(g)
      }
    }
    throw last instanceof Error ? last : new Error('伸縮できない')
  }

  /** 鳴らしている曲の音が足りなくなりかけている（続きへの差し替えが止まった）・読み込みが終わらない：立て直す */
  private checkHealth(now: number): void {
    if (this.status === 'loading') {
      if (this.loadingSince === null) this.loadingSince = now
      else if (now - this.loadingSince > LOADING_TIMEOUT_SEC && this.currentTrackId) {
        console.warn('[player] 読み込みが終わらない。読み込み直します', this.diagnose())
        this.loadingSince = null
        void this.playTrack(this.currentTrackId, this.decks[this.active].position())
      }
      return
    }
    this.loadingSince = null
    if (this.status !== 'playing') return
    const d = this.decks[this.active]
    if (!d.trackId || !d.isRunning || !d.growing) return
    const pos = d.position(now)
    if (pos < d.available - 0.5 || now - this.lastHeal < 3) return
    this.lastHeal = now
    console.warn('[player] 鳴らしている音の続きが足りない。続きに差し替えます', this.diagnose())
    this.seek(pos)
  }

  private loadingSince: number | null = null
  private lastHeal = 0

  /**
   * 鳴らしているのに音が出ていない・AudioContext の時計が進まない：どこで音が消えているかをターミナルに出す。
   * 1秒ごとに測り、3秒続いたら出す（同じことは30秒に1回まで）
   */
  private checkSilence(): void {
    const wall = performance.now()
    if (wall - this.silence.lastCheck < 1000) return
    const dtWall = (wall - this.silence.lastCheck) / 1000
    const dtCtx = this.ctx.currentTime - this.silence.lastCtx
    this.silence.lastCheck = wall
    this.silence.lastCtx = this.ctx.currentTime
    this.checkNaN()
    if (this.status !== 'playing') {
      this.silence.count = 0
      return
    }
    const frozen = this.ctx.state === 'running' && dtWall > 0.5 && dtCtx < dtWall * 0.2
    const out = rmsDb(this.mon().master)
    const running = (['A', 'B'] as DeckId[]).some((id) => this.decks[id].isRunning)
    if (!frozen && (out > -80 || !running)) {
      this.silence.count = 0
      return
    }
    this.silence.count++
    if (this.silence.count < 3 || wall - this.silence.lastReport < 30000) return
    this.silence.lastReport = wall
    this.silenceEvents++
    this.report(frozen ? '[player] 音の時計が進んでいない（出力デバイスが止まった？）' : '[player] 鳴らしているのに音が出ていない', { dtCtx: +dtCtx.toFixed(3), dtWall: +dtWall.toFixed(3) })
  }

  private mon(): { master: AnalyserNode; bus: AnalyserNode } {
    if (!this.monitor) {
      const m = this.ctx.createAnalyser()
      const b = this.ctx.createAnalyser()
      m.fftSize = b.fftSize = 2048
      this.master.connect(m)
      this.mixBus.connect(b)
      this.monitor = { master: m, bus: b }
    }
    return this.monitor
  }

  /** 音の通り道の各所の音量と状態をターミナルに出す（Ctrl+Shift+D でも出せる） */
  report(title = '[player] 状態', extra: Record<string, unknown> = {}): void {
    const sink = (this.ctx as AudioContext & { sinkId?: unknown }).sinkId
    console.warn(
      title,
      JSON.stringify({
        levels: { master: rmsDb(this.mon().master), mixBus: rmsDb(this.mon().bus), A: this.decks.A.levels(), B: this.decks.B.levels() },
        masterGain: +this.master.gain.value.toFixed(3),
        eqTrim: +this.eqTrim.gain.value.toFixed(3),
        sink: typeof sink === 'string' ? sink || 'default' : String(sink),
        ctx: { state: this.ctx.state, rate: this.ctx.sampleRate, base: this.ctx.baseLatency, out: (this.ctx as AudioContext).outputLatency, ...extra },
      }),
      this.diagnose(),
    )
  }

  private silence = { lastCheck: 0, lastCtx: 0, count: 0, lastReport: -Infinity }
  /** 鳴らしているのに音が出ていない・時計が止まったのを見つけた回数（F-7） */
  silenceEvents = 0
  private monitor: { master: AnalyserNode; bus: AnalyserNode } | null = null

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
      nextTrackId: this.mix?.toId ?? this.peekNext() ?? null,
      activeDeck: this.active,
      deckTracks: { A: this.decks.A.trackId, B: this.decks.B.trackId },
      upcoming: this.queue?.upcoming() ?? [],
      shuffle: this.queue?.isShuffle ?? false,
      repeat: this.repeat,
      metronome: this.metronome,
      syncTest: this.syncTestStart !== null,
      failedTrackIds: [...this.failed],
      mix: this.mix ? this.toInfo(this.mix, true) : null,
      cued: this.cueAt,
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

  /**
   * MV（曲の再生位置に合わせて流す動画）のための、両デッキの今の様子：聞こえている位置（元の曲の秒）・
   * 元の曲に対する速さ・鳴っているか・聞こえている大きさ（つなぎの音量の線）
   */
  mvSnapshot(): { deck: DeckId; trackId: string | null; pos: number; rate: number; running: boolean; weight: number }[] {
    const now = this.ctx.currentTime
    return (['A', 'B'] as DeckId[]).map((id) => {
      const d = this.decks[id]
      const running = d.isRunning
      return {
        deck: id,
        trackId: d.trackId,
        pos: this.getSourcePosition(id),
        rate: this.deckTempo[id] * d.tempoAt(now),
        running,
        weight: d.trackId ? (running ? Math.min(1, Math.max(0, d.volume.gain.value)) : id === this.active ? 1 : 0) : 0,
      }
    })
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
    /** 最初の曲をどこから鳴らすか（秒。伸縮して鳴らす曲なら、伸縮した後の秒） */
    startAt = 0,
    /** 1曲だけ聞く（次の曲へつながない） */
    solo = false,
  ): Promise<void> {
    this.playlistId = playlistId
    this.solo = solo
    this.cueAt = null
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

  /**
   * 続きから（F-2）：プレイリストと曲と位置を用意するだけで、音は出さない。▶（play）でそこから鳴らす
   * @param startAt 伸縮して鳴らす曲なら、伸縮した後の秒
   */
  cue(playlistId: string, trackIds: string[], shuffle: boolean, trackId: string, startAt: number): boolean {
    if (this.status !== 'stopped') return false
    const q = new PlaybackQueue(trackIds, shuffle)
    if (!q.jumpTo(trackId)) return false
    this.playlistId = playlistId
    this.queue = q
    this.cueAt = { trackId, at: Math.max(0, startAt) }
    this.emit()
    return true
  }
  private cueAt: { trackId: string; at: number } | null = null

  /** 再生中のプレイリストが編集されたとき */
  updatePlaylist(playlistId: string, trackIds: string[], shuffle: boolean): void {
    if (!this.queue || playlistId !== this.playlistId) return
    this.queue.setShuffle(shuffle)
    this.queue.setTrackIds(trackIds)
    // まだ始まっていないつなぎの相手がリストから消えた・順番が変わったら予約し直す
    if (this.mix && this.mix.toId !== this.peekNext()) this.cancelPendingMix()
    this.emit()
  }

  /** 次の曲（1曲だけ聞くときは無し） */
  private peekNext(): string | null {
    return this.solo ? null : (this.queue?.peekNext(this.repeat) ?? null)
  }

  /** 1曲だけ聞くモードを切り替える。抜けたら、次のつなぎをいつもどおり予約する */
  setSolo(solo: boolean): void {
    if (this.solo === solo) return
    this.solo = solo
    if (solo) this.cancelPendingMix()
    this.emit()
  }

  get isSolo(): boolean {
    return this.solo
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
    this.cueAt = null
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
    const at = this.cueAt && this.cueAt.trackId === id ? this.cueAt.at : 0
    this.cueAt = null
    await this.playTrack(id, at)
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
    const id = this.active
    const g = this.deckGrowing[id]
    const trackId = d.trackId
    if (g && trackId && d.growing && (positionSec < d.availableFrom || positionSec > d.available - GROW_MARGIN_SEC)) {
      // まだ伸縮できていないところへ飛ぶ：そこから作り始めて（すぐ届くなら今のジョブで）、できたら鳴らす
      const token = ++this.playToken
      d.stop()
      this.status = 'loading'
      this.emit()
      void (async () => {
        let job: GrowingBuffer
        try {
          job = (await this.stretchedStart(trackId, positionSec)).growing
        } catch (e) {
          if (token !== this.playToken) return
          console.warn('[player] 飛んだ先を鳴らせない。読み込み直します', e)
          void this.playTrack(trackId, positionSec)
          return
        }
        const sr = job.sampleRate
        if (token !== this.playToken || d.trackId !== trackId) return
        const w = job.window(Math.round(positionSec * sr))
        if (!w) return
        this.bufferTempo.set(w.buffer, this.deckTempo[id])
        d.grow(w.buffer, w.start, job.finished)
        this.deckSource[id] = job
        this.deckGrowing[id] = job.finished ? null : job
        if (!job.finished) this.followGrowth(id, trackId, job)
        d.start(this.ctx.currentTime + 0.05, positionSec)
        this.status = 'playing'
        this.emit()
      })().catch(() => {})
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
    if (this.mix && this.ctx.currentTime >= this.mix.rampStartCtx) return
    const nextId = this.peekNext()
    if (!nextId || this.failed.has(nextId)) return
    const token = this.playToken
    let src: MixSource
    try {
      src = await this.waitMixSource(nextId)
    } catch {
      this.failed.add(nextId)
      this.emit()
      return
    }
    if (token !== this.playToken || this.status !== 'playing') return
    if (this.mix && this.ctx.currentTime >= this.mix.rampStartCtx) return
    // 少し先の拍から始める。ビートマッチングするなら、入る曲の伸縮ができるのを待つ（ふつうは前もってできている）
    let at = this.ctx.currentTime + MIX_NOW_LEAD_SEC
    let plan = this.planMix(nextId, src.duration, at)
    if (!plan) return
    if (plan.inPlan && plan.stretchKey && !this.bestStretch(plan.stretchKey)) {
      this.ensureInStretch(plan)
      const key = plan.stretchKey
      for (let i = 0; i < 100 && !this.bestStretch(key) && this.stretchState(key) !== 'failed'; i++) await sleep(50)
      if (token !== this.playToken || this.status !== 'playing') return
      at = this.ctx.currentTime + 0.3
      plan = this.planMix(nextId, src.duration, at)
      if (!plan) return
    }
    this.cancelPendingMix()
    if (this.mix) return
    this.scheduleMix({ ...plan, mixNowAt: at }, src)
  }

  /** 次のつなぎの予定（予約前なら計画だけ）。画面のカウントダウン用 */
  getNextMix(): MixInfo | null {
    if (this.mix) return this.toInfo(this.mix, true)
    if (this.status !== 'playing' && this.status !== 'paused') return null
    const nextId = this.peekNext()
    if (!nextId || !this.currentTrackId) return null
    const src = this.mixSource(nextId)
    const plan = this.planMix(nextId, src?.duration ?? Infinity)
    return plan ? this.toInfo(plan, false) : null
  }

  /** つなぎに入る曲の、今使える音（なければ null）。伸縮しながらの曲は、頭が IN_READY_SEC できていれば使う */
  private mixSource(trackId: string): MixSource | null {
    const ready = this.readyBuffer(trackId)
    if (ready) return { ready, growing: null, duration: ready.duration }
    if (Math.abs(this.getTrackTempo(trackId) - 1) < 1e-6) return null
    const base = `${this.bufferKey(trackId)}|`
    for (const [k, g] of this.liveJobs) {
      if (!k.startsWith(base)) continue
      const r = g.rangeAt(0)
      if (r && r[1] >= Math.min(g.length, IN_READY_SEC * g.sampleRate)) return { ready: null, growing: g, duration: g.duration }
    }
    return null
  }

  /** つなぎに入る曲の音を待つ */
  private async waitMixSource(trackId: string): Promise<MixSource> {
    const have = this.mixSource(trackId)
    if (have) return have
    if (Math.abs(this.getTrackTempo(trackId) - 1) < 1e-6) {
      const b = await this.loadOriginal(trackId)
      return { ready: b, growing: null, duration: b.duration }
    }
    const g = await this.anyJob(trackId, this.fastEngine())
    await g.waitFor(0, Math.round(IN_READY_SEC * g.sampleRate))
    const again = this.mixSource(trackId)
    if (again) return again
    if (g.finished) {
      const b = await g.done
      return { ready: b, growing: null, duration: b.duration }
    }
    return { ready: null, growing: g, duration: g.duration }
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

  /** 出力のイコライザ（ミックス → フィルターの列 → 下げた分の補正 → マスター音量）を作る */
  private buildEq(): void {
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
  }

  /** 出力のイコライザを作り直す（壊れた値 NaN が入ったとき） */
  private rebuildEq(): void {
    const old = [...this.eqFilters, this.eqTrim]
    this.mixBus.disconnect(this.eqFilters[0])
    for (const n of old) n.disconnect()
    this.buildEq()
    if (this.lastEq) this.setEq(this.lastEq.enabled, this.lastEq.gains)
  }

  /**
   * 音の通り道に壊れた値（NaN）が入っていないかを見る。入っていたら、デッキと出力のイコライザを作り直す。
   * フィルターやエコーの戻りは、一度 NaN が入るとずっと NaN を出し続ける（再起動するまで音が出なくなる）
   */
  private checkNaN(): void {
    const at = {
      master: rmsDb(this.mon().master),
      mixBus: rmsDb(this.mon().bus),
      A: this.decks.A.levels(),
      B: this.decks.B.levels(),
    }
    const bad = [at.master, at.mixBus, at.A.pre, at.A.post, at.B.pre, at.B.post].some(Number.isNaN)
    if (!bad) return
    this.report('[player] 音に壊れた値（NaN）が入りました。音の通り道を作り直します')
    this.decks.A.rebuild()
    this.decks.B.rebuild()
    this.rebuildEq()
    this.nanHeals++
  }

  /** NaN から立て直した回数（確認用） */
  nanHeals = 0

  /** イコライザ（enabled が false なら全部 0dB）。値は 50ms ほどかけて動かし、プツッと鳴らないようにする */
  setEq(enabled: boolean, gains: number[]): void {
    this.lastEq = { enabled, gains }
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
    this.cueAt = null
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
    let bufStart = 0
    try {
      const ready = this.readyBuffer(trackId)
      if (ready || Math.abs(this.getTrackTempo(trackId) - 1) < 1e-6) buffer = ready ?? (await this.loadBuffer(trackId))
      else {
        // 速さを変えた曲：曲全体の伸縮を待たず、鳴らす位置から作り始めて、少しできたら鳴らす（続きは鳴らしながら作る）
        try {
          const r = await this.stretchedStart(trackId, offset)
          buffer = r.buffer
          bufStart = r.bufStart
          growing = r.growing
        } catch (e) {
          if (token !== this.playToken) return
          // 伸縮できない：止めずに、元の速さで鳴らす
          console.warn('[player] BPM を変えずに鳴らします', trackId, e)
          buffer = await this.loadOriginal(trackId)
        }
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
    this.loadDeck(this.active, trackId, buffer, growing, bufStart)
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
    this.checkHealth(this.ctx.currentTime)
    this.checkSilence()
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
    const nextId = this.peekNext()
    // 次の曲の波形だけ先に作る（LIVE のデッキ B に出す。音の先読みは曲の終わり近くまで待つ）
    if (nextId && !this.failed.has(nextId)) this.ensureWaveform(nextId)

    // 先読み（長いつなぎでも間に合うよう早めに）
    if (nextId && !this.failed.has(nextId) && remaining < PRELOAD_AHEAD_SEC + 75) {
      void this.loadBuffer(nextId).catch((e) => {
        // 速さを変えた曲の伸縮の失敗なら、鳴らすときに作り直す・元の速さで鳴らすので飛ばさない
        if (Math.abs(this.getTrackTempo(nextId) - 1) > 1e-6) {
          console.warn('[player] 次の曲の伸縮に失敗（鳴らすときに作り直す）', nextId, e)
          return
        }
        this.failed.add(nextId)
        this.emit()
      })
    }

    // つなぎの開始が近づいたら予約する（ビートマッチングするなら、抜ける曲のテンポを近づけ始める前に）
    if (nextId && !this.failed.has(nextId)) {
      const src = this.mixSource(nextId)
      if (src) {
        const plan = this.planMix(nextId, src.duration)
        if (plan) this.ensureInStretch(plan)
        if (plan && plan.startCtx - now < SCHEDULE_AHEAD_SEC) {
          this.scheduleMix(plan, src)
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
  private planMix(toId: string, toDurationSec: number, startAt?: number, noBeatMatch = false): MixPlan | null {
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

    // ビートマッチング（F-12）：つなぎの間、入る曲（IN）を抜ける曲（OUT）の BPM で鳴らす（音程は変えずに伸縮）。
    // OUT は元のテンポのまま。つなぎが終わったら、IN を RAMP_BARS 小節かけて拍ごとに元のテンポへ戻す。
    // テンポ差に上限は設けない。重ねるつなぎで、拍グリッドが両方あり、拍子が同じとき
    const outBpm = 60 / secPerBeat
    let beatMatch: BeatMatchInfo = { state: 'off', tempo: 1, reason: null, engine: null, renderMs: null }
    let inPlan: TempoPlan | null = null
    let stretchKey: string | null = null
    const outStartPos = toPos(start)
    const startCtx = start
    const inStart = inOffsetSec < toDurationSec - 1 ? inOffsetSec : 0
    if (spec.overlapBars <= 0) beatMatch.reason = '重ねないつなぎ'
    else if (choice.beatMatch === false) beatMatch.reason = 'この組は OFF'
    else if (!grid || !inGrid) beatMatch.reason = 'BPM が分からない'
    else if (noBeatMatch) beatMatch.reason = '伸縮が間に合わない'
    else {
      const inPos = barAtMs(inGrid, inStart * 1000 + 1)
      const ok = beatMatchAllowed(inPos.bpm, outBpm, inPos.beatsPerBar, beatsPerBar)
      beatMatch.tempo = ok.tempo
      if (!ok.ok) beatMatch.reason = ok.reason
      else if (Math.abs(ok.tempo - 1) < 0.0005) beatMatch = { ...beatMatch, state: 'same' }
      else {
        const b0 = beatAtMs(inGrid, inStart * 1000)
        const matchBeats = spec.overlapBars * beatsPerBar
        const rampBeats = RAMP_BARS * beatsPerBar
        const times: number[] = []
        for (let k = 0; k <= matchBeats + rampBeats; k++) {
          const sec = msAtBeat(inGrid, b0 + k) / 1000
          if (sec > toDurationSec - 0.05) break
          times.push(sec)
        }
        if (times.length <= matchBeats) beatMatch.reason = '入る曲が短い'
        else {
          inPlan = buildTempoPlan(times, ok.tempo, matchBeats, rampBeats)
          stretchKey = `${toId}@${this.getTrackTempo(toId).toFixed(6)}|${ok.tempo.toFixed(6)}|${times[0].toFixed(4)}|${matchBeats}|${rampBeats}`
          const st = this.stretchState(stretchKey)
          const best = this.bestStretch(stretchKey)
          beatMatch = {
            ...beatMatch,
            state: st === 'ready' ? 'ready' : st === 'failed' ? 'late' : 'pending',
            engine: best?.engine ?? null,
            renderMs: best?.ms ?? null,
            reason: st === 'failed' ? '伸縮に失敗' : null,
          }
        }
      }
    }
    const mixBeat = secPerBeat
    const rampStartCtx = startCtx
    // ループ（F-14）の終わり：つなぎの開始から loopBars 小節（抜ける曲の拍で数える）
    let loopToPos: number | null = null
    if (spec.loopBars > 0) {
      loopToPos = grid
        ? msAtBeat(grid, beatAtMs(grid, outStartPos * 1000) + spec.loopBars * beatsPerBar) / 1000
        : outStartPos + spec.loopBars * secPerBar
    }
    return {
      fromId,
      toId,
      spec,
      secPerBeat: mixBeat,
      secPerBar: mixBeat * beatsPerBar,
      startCtx,
      endCtx: startCtx + spec.overlapBars * beatsPerBar * mixBeat,
      inOffsetSec: inStart,
      autoReason: choice.autoReason ?? null,
      inPlan,
      rampStartCtx,
      outStartPos,
      loopToPos,
      stretchKey,
      beatMatch,
      mixNowAt: startAt,
    }
  }

  /**
   * 計画どおりに、入る曲をもう片方のデッキで鳴らし、2曲の線と抜ける曲の停止を予約する。
   * ビートマッチングするなら、入る曲を伸縮した音から鳴らし始める（伸縮が間に合っていなければ、伸縮なしの計画でつなぐ）
   */
  private scheduleMix(plan: MixPlan, src: MixSource): void {
    let p = plan
    const job = p.inPlan && p.stretchKey ? this.bestStretch(p.stretchKey) : null
    if (p.inPlan && !job) {
      // まだできていない：開始の直前まで待つ（次の tick でまた来る）。間に合わなければ伸縮なしでつなぐ
      if (p.startCtx - this.ctx.currentTime > 0.4 && p.mixNowAt === undefined) return
      const alt = this.planMix(p.toId, src.duration, p.mixNowAt, true)
      if (!alt) return
      p = { ...alt, beatMatch: { ...p.beatMatch, state: 'late', reason: '伸縮が間に合わない', engine: null } }
    }
    const outDeck = this.active
    const inDeck: DeckId = outDeck === 'A' ? 'B' : 'A'
    const out = this.decks[outDeck]
    const inn = this.decks[inDeck]
    // 入る曲のデッキに載せる音：伸縮の範囲の後ろ（元のテンポに戻ったあと）を鳴らすのに使う
    let inBuf = src.ready
    let inBufStart = 0
    if (!inBuf && src.growing) {
      const g = src.growing
      let w = g.window(Math.round((p.inPlan && job ? p.inPlan.inEnd : p.inOffsetSec) * g.sampleRate))
      if (!w && p.inPlan) {
        // 伸縮しながらの曲の続き（元のテンポに戻ったあと）がまだ：開始の直前まで待ち、間に合わなければ伸縮なしでつなぐ
        if (p.startCtx - this.ctx.currentTime > 0.4) return
        const alt = this.planMix(p.toId, src.duration, p.mixNowAt, true)
        if (!alt) return
        p = { ...alt, beatMatch: { ...p.beatMatch, state: 'late', reason: '伸縮が間に合わない', engine: null } }
        w = g.window(Math.round(p.inOffsetSec * g.sampleRate))
      }
      if (!w) return
      inBuf = w.buffer
      inBufStart = w.start
      this.bufferTempo.set(inBuf, this.getTrackTempo(p.toId))
    }
    if (!inBuf) return
    this.loadDeck(inDeck, p.toId, inBuf, src.growing, inBufStart)
    inn.scheduleLanes(p.spec.in, p.startCtx, p.secPerBeat)
    if (p.inPlan && job && p.beatMatch.state !== 'late' && inn.startStretched(p.startCtx, job.buffer, p.inPlan)) {
      p = { ...p, beatMatch: { ...p.beatMatch, state: 'ready', engine: job.engine, renderMs: job.ms } }
    } else {
      if (p.inPlan) p = { ...p, beatMatch: { ...p.beatMatch, state: 'late', reason: '切り替えが間に合わない', engine: null } }
      inn.start(p.startCtx, p.inOffsetSec)
    }
    out.scheduleLanes(p.spec.out, p.startCtx, p.secPerBeat)
    if (p.spec.loopBars > 0 && p.loopToPos !== null) out.setLoop(p.outStartPos, p.loopToPos)
    out.stopAt(p.endCtx)
    this.mix = { ...p, outDeck, inDeck }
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
    if (!this.mix || this.ctx.currentTime >= this.mix.rampStartCtx) return
    this.abortMix()
  }

  /** つなぎを取り消して、今の曲だけが普通に鳴っている状態に戻す */
  private abortMix(): void {
    const m = this.mix
    if (!m) return
    this.mix = null
    this.decks[m.inDeck].unload()
    const out = this.decks[m.outDeck]
    out.unstretch()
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
    return `${trackId}@${tempo.toFixed(6)}`
  }

  /** 再生用の音（でき上がり）：速さを変えた曲は、曲全体を伸縮した音（音程はそのまま） */
  private loadBuffer(trackId: string): Promise<AudioBuffer> {
    const tempo = this.getTrackTempo(trackId)
    if (Math.abs(tempo - 1) < 1e-6) return this.loadOriginal(trackId)
    const key = this.bufferKey(trackId, tempo)
    const cached = this.buffers.get(key)
    if (cached) return cached
    const p = (async () => {
      const g = await this.anyJob(trackId, this.fastEngine())
      const buf = await g.done
      return this.readyCache.get(key) ?? buf
    })()
    this.buffers.set(key, p)
    p.catch(() => {
      if (this.buffers.get(key) === p) this.buffers.delete(key)
    })
    return p
  }

  /**
   * 曲全体を伸縮するジョブ：startSec の位置をすぐ鳴らしたい。そこをもう作っている・すぐ届くジョブがあればそれ、
   * なければそこから作り始めるジョブを新しく作る
   */
  private async jobAt(trackId: string, engine: StretchEngineId, startSec: number): Promise<GrowingBuffer> {
    const base = `${this.bufferKey(trackId)}|${engine}|`
    for (const [k, p] of this.growingJobs) {
      if (!k.startsWith(base)) continue
      const g = await p.catch(() => null)
      if (!g) continue
      const f = Math.round(startSec * g.sampleRate)
      if (g.finished || g.rangeAt(f)) return g
      // まだ作っていないが、作っている先がすぐそこ（8秒以内）なら待つ
      const front = g.rangeAt(Math.max(0, f - 8 * g.sampleRate))
      if (front) return g
    }
    return this.newJob(trackId, engine, startSec)
  }

  /** 曲全体を伸縮するジョブ：どこからでもよい（でき上がりが欲しい） */
  private async anyJob(trackId: string, engine: StretchEngineId): Promise<GrowingBuffer> {
    const base = `${this.bufferKey(trackId)}|${engine}|`
    for (const [k, p] of this.growingJobs) if (k.startsWith(base)) return p
    return this.newJob(trackId, engine, 0)
  }

  private newJob(trackId: string, engine: StretchEngineId, startSec: number): Promise<GrowingBuffer> {
    const tempo = this.getTrackTempo(trackId)
    const key = this.bufferKey(trackId, tempo)
    const jobKey = `${key}|${engine}|${Math.round(startSec)}`
    const have = this.growingJobs.get(jobKey)
    if (have) return have
    const p = this.loadOriginal(trackId).then((src) => {
      const g = stretchGrowing(this.ctx, src, tempo, engine, startSec)
      this.liveJobs.set(jobKey, g)
      g.done
        .then((buf) => {
          this.bufferJob.set(buf, g)
          this.setReady(trackId, key, tempo, buf, engine)
        })
        .catch((e) => {
          if (e instanceof Error && e.message !== '取りやめ') console.warn('[player] 曲全体の伸縮に失敗', trackId, engine, e.message)
        })
        .finally(() => {
          if (this.liveJobs.get(jobKey) === g) {
            this.growingJobs.delete(jobKey)
            this.liveJobs.delete(jobKey)
          }
        })
      return g
    })
    this.growingJobs.set(jobKey, p)
    p.catch(() => this.growingJobs.delete(jobKey))
    return p
  }

  /**
   * 曲全体を伸縮した音ができた：使い回せるようにし、その曲を鳴らしているデッキの音を差し替える。
   * auto で SoundTouch のものなら、裏で Rubber Band でも作り始める（できたらまた差し替える）
   */
  private setReady(trackId: string, key: string, tempo: number, buf: AudioBuffer, engine: StretchEngineId): void {
    const prev = this.readyCache.get(key)
    const prevEngine = prev ? this.readyEngine.get(prev) : undefined
    // よい方（Rubber Band）があれば置き換えない。同じエンジンなら先にできた方を使い続ける
    if (prev && (prevEngine === 'rubberband' || prevEngine === engine)) return
    this.bufferTempo.set(buf, tempo)
    this.readyEngine.set(buf, engine)
    this.readyCache.set(key, buf)
    this.buffers.set(key, Promise.resolve(buf))
    for (const id of ['A', 'B'] as DeckId[]) {
      const d = this.decks[id]
      if (d.trackId !== trackId || Math.abs(this.deckTempo[id] - tempo) > 1e-6 || d.buffer === buf) continue
      const job = this.bufferJob.get(buf) ?? null
      // 同じジョブの続きなら同じ音なので重ねずに、別のジョブ（別のエンジン・作り始めが違う）なら短く重ねて差し替える
      if (d.grow(buf, 0, true, this.deckSource[id] !== job)) {
        this.deckSource[id] = job
        this.deckGrowing[id] = null
      }
    }
    if (engine === 'soundtouch' && this.getBeatMatchSettings().mode === 'auto') this.startUpgrade(trackId, key)
    // 伸縮した音ができたら、元の音は今の曲・次の曲で要らなければ捨てる（メモリを倍にしない）
    this.pruneBuffers()
    this.emit()
  }

  /** auto：Rubber Band でも作る。鳴らしている曲なら今の位置の少し先から作り始める */
  private startUpgrade(trackId: string, key: string): void {
    if (this.upgrading.has(key)) return
    this.upgrading.add(key)
    let start = 0
    for (const id of ['A', 'B'] as DeckId[]) if (this.decks[id].trackId === trackId && this.decks[id].isRunning) start = this.decks[id].position() + 10
    void this.newJob(trackId, 'rubberband', start).catch(() => {})
  }

  private waveformLoading = new Set<string>()
  /** 波形を作れなかった曲（何度も読みに行かない） */
  private waveformFailed = new Set<string>()

  /**
   * 波形だけを作る。デコードした音は持たずに捨てる（次の曲の音を早くから抱えるとメモリが増えるため）。
   * 鳴らしている曲の伸縮などと取り合わないよう、1曲ずつ
   */
  private ensureWaveform(trackId: string): void {
    if (this.waveforms.has(trackId) || this.waveformFailed.has(trackId) || this.waveformLoading.size > 0) return
    this.waveformLoading.add(trackId)
    void (async () => {
      try {
        const res = await fetch(mediaUrl(trackId))
        if (!res.ok) throw new Error(String(res.status))
        const buf = await this.ctx.decodeAudioData(await res.arrayBuffer())
        if (!this.waveforms.has(trackId)) this.waveforms.set(trackId, computeWaveform(buf))
        this.emit()
      } catch {
        // 読めない曲は、鳴らすときに飛ばす（ここでは覚えておくだけ）
        this.waveformFailed.add(trackId)
      } finally {
        this.waveformLoading.delete(trackId)
      }
    })()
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
    const keepIds = new Set<string>()
    const keepTrack = (id: string, tempo: number): void => {
      keepIds.add(id)
      const k = this.bufferKey(id, tempo)
      keep.add(k)
      if (k !== id && !this.readyCache.has(k)) keep.add(id)
    }
    for (const id of ['A', 'B'] as DeckId[]) {
      const t = this.decks[id].trackId
      if (t) keepTrack(t, this.deckTempo[id])
    }
    if (this.currentTrackId) keepTrack(this.currentTrackId, this.tempoOf(this.currentTrackId))
    const n = this.peekNext()
    if (n) keepTrack(n, this.getTrackTempo(n))
    for (const id of [...this.buffers.keys()]) {
      if (!keep.has(id)) {
        this.buffers.delete(id)
        this.readyCache.delete(id)
      }
    }
    // 要らなくなった曲の伸縮はやめる（ワーカーごと止める）
    for (const [jobKey, job] of [...this.growingJobs]) {
      if (keep.has(jobKey.split('|')[0])) continue
      this.growingJobs.delete(jobKey)
      this.liveJobs.delete(jobKey)
      void job.then((g) => g.cancel()).catch(() => {})
    }
    for (const key of [...this.upgrading]) if (!keep.has(key)) this.upgrading.delete(key)
    // つなぎ用の伸縮の結果（鍵は「入る曲@…」）：デッキ・今・次の曲のもの以外は捨てる
    for (const key of [...this.stretches.keys()]) if (!keepIds.has(key.split('@')[0])) this.stretches.delete(key)
    // 波形は小さいので多めに残す（直近50曲）
    if (this.waveforms.size > 50) {
      for (const id of [...this.waveforms.keys()].slice(0, this.waveforms.size - 50)) {
        if (!keep.has(id)) this.waveforms.delete(id)
      }
    }
  }
}
