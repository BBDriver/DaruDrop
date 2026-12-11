import { mediaUrl } from '@shared/ipc'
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
}

/** 次の曲を予約するのは、今の曲の残りがこの秒数を切ったとき */
const SCHEDULE_AHEAD_SEC = 3
/** 曲の先読みを始めるのは、残りがこの秒数を切ったとき */
const PRELOAD_AHEAD_SEC = 45
const TICK_MS = 50

/**
 * 再生エンジン。AudioContext・マスター音量・デッキA/Bを持つ。
 * ステップ1では、曲が終わる時刻ぴったりに次の曲をもう片方のデッキで鳴らす（ギャップなし）。
 * ステップ3でここにトランジション（音量・EQ・フィルターの自動変化）を足す。
 */
export class Player {
  readonly ctx: AudioContext
  readonly master: GainNode
  /** 2台のデッキを足し合わせた音（解析の入力） */
  readonly mixBus: GainNode
  readonly decks: Record<DeckId, Deck>
  readonly analyzer: Analyzer

  private active: DeckId = 'A'
  private status: PlayerStatus = 'stopped'
  private queue: PlaybackQueue | null = null
  private playlistId: string | null = null
  private currentTrackId: string | null = null
  /** もう片方のデッキに予約済みの次の曲 */
  private scheduledNext: string | null = null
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

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'playback' })
    // デッキ → ミックス → マスター音量 → 出力。解析はマスター音量の手前から取り、
    // 音量つまみを下げても映像の反応が変わらないようにする
    this.mixBus = this.ctx.createGain()
    this.master = this.ctx.createGain()
    this.mixBus.connect(this.master)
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

  getState(): PlayerState {
    return {
      status: this.status,
      playlistId: this.playlistId,
      currentTrackId: this.currentTrackId,
      nextTrackId: this.scheduledNext ?? this.queue?.peekNext(this.repeat) ?? null,
      activeDeck: this.active,
      deckTracks: { A: this.decks.A.trackId, B: this.decks.B.trackId },
      upcoming: this.queue?.upcoming() ?? [],
      shuffle: this.queue?.isShuffle ?? false,
      repeat: this.repeat,
      failedTrackIds: [...this.failed],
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
    await this.playTrack(first, 0)
  }

  /** 再生中のプレイリストが編集されたとき */
  updatePlaylist(playlistId: string, trackIds: string[], shuffle: boolean): void {
    if (!this.queue || playlistId !== this.playlistId) return
    this.queue.setShuffle(shuffle)
    this.queue.setTrackIds(trackIds)
    // 予約済みの次の曲がリストから消えた・順番が変わったら予約し直す
    if (this.scheduledNext && this.scheduledNext !== this.queue.peekNext(this.repeat)) {
      this.cancelScheduledNext()
    }
    this.emit()
  }

  setRepeat(repeat: boolean): void {
    this.repeat = repeat
    if (this.scheduledNext && this.scheduledNext !== this.queue?.peekNext(repeat)) {
      this.cancelScheduledNext()
    }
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
    this.scheduledNext = null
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
    this.cancelScheduledNext()
    d.start(this.ctx.currentTime, positionSec)
    this.emit()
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
    const token = ++this.playToken
    this.cancelScheduledNext()
    const otherId: DeckId = this.active === 'A' ? 'B' : 'A'
    this.decks[otherId].unload()
    this.decks[this.active].stop()
    this.currentTrackId = trackId
    this.status = 'loading'
    this.emit()

    let buffer: AudioBuffer
    try {
      buffer = await this.loadBuffer(trackId)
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
    deck.load(trackId, buffer)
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
    if (this.status !== 'playing' || !this.queue) return
    const now = this.ctx.currentTime
    const cur = this.decks[this.active]
    if (!cur.isRunning) return
    const remaining = cur.endCtxTime - now
    const nextId = this.queue.peekNext(this.repeat)

    // 先読み
    if (nextId && !this.failed.has(nextId) && remaining < PRELOAD_AHEAD_SEC) {
      void this.loadBuffer(nextId).catch(() => this.failed.add(nextId))
    }

    // 次の曲を、今の曲が終わる時刻ちょうどに予約する
    if (nextId && !this.scheduledNext && remaining < SCHEDULE_AHEAD_SEC) {
      const ready = this.readyBuffer(nextId)
      if (ready) {
        const other = this.decks[this.active === 'A' ? 'B' : 'A']
        other.load(nextId, ready)
        other.start(cur.endCtxTime, 0)
        this.scheduledNext = nextId
        this.emit()
      }
    }

    // 今の曲が終わった
    if (now >= cur.endCtxTime) {
      if (this.scheduledNext) {
        cur.unload()
        this.active = this.active === 'A' ? 'B' : 'A'
        this.queue.advance(this.repeat)
        this.currentTrackId = this.scheduledNext
        this.scheduledNext = null
        this.pruneBuffers()
        this.emit()
      } else if (nextId) {
        // 先読みが間に合わなかった：少し間が空くが次へ
        void this.next()
      } else {
        this.stop()
      }
    }
  }

  private cancelScheduledNext(): void {
    if (!this.scheduledNext) return
    this.decks[this.active === 'A' ? 'B' : 'A'].unload()
    this.scheduledNext = null
  }

  /** デコード済みならその AudioBuffer、まだなら null */
  private readyCache = new Map<string, AudioBuffer>()
  private readyBuffer(trackId: string): AudioBuffer | null {
    return this.readyCache.get(trackId) ?? null
  }

  private loadBuffer(trackId: string): Promise<AudioBuffer> {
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
    if (this.currentTrackId) keep.add(this.currentTrackId)
    const n = this.queue?.peekNext(this.repeat)
    if (n) keep.add(n)
    for (const d of Object.values(this.decks)) if (d.trackId) keep.add(d.trackId)
    for (const id of [...this.buffers.keys()]) {
      if (!keep.has(id)) {
        this.buffers.delete(id)
        this.readyCache.delete(id)
      }
    }
    // 波形は小さいので多めに残す（直近50曲）
    if (this.waveforms.size > 50) {
      for (const id of [...this.waveforms.keys()].slice(0, this.waveforms.size - 50)) {
        if (!keep.has(id)) this.waveforms.delete(id)
      }
    }
  }
}
