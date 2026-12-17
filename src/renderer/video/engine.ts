// 動画を途切れずに流す仕組み（WebCodecs）。<video> に任せず、コマを自分で解いて、毎フレーム「出すべき時刻」の
// コマを選ぶ。出すべき時刻は曲の位置や拍から決まるので、出力と操作画面のプレビューで同じコマになる。
//
// - 再生ヘッド（VideoHead）：あるキーフレームから先へ解き続け、少し先（0.4 秒）まで解いたコマを持っておく
// - 流れ（VideoStream）：レイヤーごと。飛ぶ（離れた時刻へ移る）ときは新しいヘッドを裏で解き、
//   追いつくまでは今のヘッドをそのまま流し続け（止めない・消さない）、追いついたコマの切り替わりで1回だけ入れ替える
// - 繰り返す動画は、終わりまで解いたら頭のキーフレームから続けて解く（頭に戻るときも途切れない）
import { frameIndexAt, keyIndexFor, needsJump, unwrapLoop, type VideoVariant } from '@shared/videoCache'
import { onSourceChanged, openVideoSource, readRange, type VideoSource } from './videoSource'

/** どこまで先を解いておくか（秒。速く流しているときはその分だけ長く） */
const AHEAD_SEC = 0.4
/** ヘッドが持つコマの上限（メモリの上限。1080p で1コマ約 3MB） */
const MAX_FRAMES = 16
/** 一度に読むコマの数・大きさ */
const BATCH_FRAMES = 30
const BATCH_BYTES = 3 * 1024 * 1024
/** 出し終わったコマを、この秒数だけ残す（同じウィンドウで少し違う時刻から呼ばれても出せるように） */
const KEEP_BEHIND_SEC = 0.1
/** しばらく使われなかった流れは手放す（ms） */
const IDLE_MS = 3000

let frameSeq = 1

interface Decoded {
  /** つながった時刻（秒。繰り返す動画は何周目か込み） */
  t: number
  dur: number
  frame: VideoFrame
  seq: number
}

export class VideoHead {
  private decoder: VideoDecoder
  private frames: Decoded[] = []
  /** 次に解くコマ（解く順の番号）と周 */
  private feedIdx: number
  private feedLap: number
  /** これより前のコマは解けても捨てる（飛んだ先より前） */
  private keepFrom: number
  /** 解けた一番先の時刻 */
  decodedTo = -Infinity
  /** 欲しい時刻（つながった時刻） */
  private want: number
  private rate = 1
  private closed = false
  private waking: (() => void) | null = null
  private ended = false
  failed = false
  /** 解き始めてから最初のコマが出るまで（測る用） */
  readonly startedAt = performance.now()
  firstFrameMs = -1

  constructor(
    readonly src: VideoSource,
    private readonly loop: boolean,
    start: number,
  ) {
    const d = src.table.duration
    const lap = loop ? Math.floor(start / d) : 0
    const within = loop ? start - lap * d : Math.max(0, start)
    this.feedIdx = keyIndexFor(src.table, within)
    this.feedLap = lap
    this.keepFrom = start
    this.want = start
    this.decoder = new VideoDecoder({ output: (f) => this.onFrame(f), error: (e) => this.onError(e) })
    // ソフトで解く（GPU の解き手は、飛び先を解く新しいヘッドを作ると今のヘッドが止まる）。
    // optimizeForLatency は付けない：付けると1スレッドで解くので、飛んだ先に追いつくまでが約 2 倍かかる（p50 132→69ms、最大 447→176ms）。
    // 付けないと解き手が数コマ溜めてから出すが、少し先まで先に入れているので出すのは遅れない
    this.decoder.configure({ codec: src.codec, description: src.description, hardwareAcceleration: 'prefer-software' })
    void this.run()
  }

  /** 始めた所（つながった時刻）。新しい飛び先と比べる用 */
  get startTime(): number {
    return this.keepFrom
  }

  private onError(e: unknown): void {
    console.warn('[video] 解けません', this.src.file, e)
    this.failed = true
    this.wake()
  }

  private onFrame(f: VideoFrame): void {
    const t = f.timestamp / 1e6
    const dur = (f.duration ?? 0) / 1e6 || 1 / 30
    if (this.closed || t + dur <= this.keepFrom - 1e-6) {
      f.close()
      return
    }
    if (this.firstFrameMs < 0) this.firstFrameMs = performance.now() - this.startedAt
    // 解いた順（B フレームがあると前後する）に関わらず、時刻の順に並べる
    let i = this.frames.length
    while (i > 0 && this.frames[i - 1].t > t) i--
    this.frames.splice(i, 0, { t, dur, frame: f, seq: frameSeq++ })
    this.decodedTo = Math.max(this.decodedTo, t + dur)
  }

  /** 欲しい時刻を知らせる（解き進める） */
  setWant(t: number, rate: number): void {
    this.want = t
    this.rate = rate
    this.wake()
  }

  private wake(): void {
    const w = this.waking
    this.waking = null
    w?.()
  }

  private needMore(): boolean {
    if (this.ended || this.failed || this.closed) return false
    const ahead = AHEAD_SEC * Math.max(1, this.rate)
    const queued = this.frames.length + this.decoder.decodeQueueSize
    // 欲しい時刻より前のコマ（まだ出していない古いもの）は数えない
    const behind = this.frames.filter((d) => d.t + d.dur <= this.want).length
    return this.decodedTo < this.want + ahead && queued - behind < MAX_FRAMES
  }

  /** 解き進める（裏で回り続ける） */
  private async run(): Promise<void> {
    const { samples, duration } = this.src.table
    while (!this.closed && !this.failed) {
      if (!this.needMore()) {
        await new Promise<void>((r) => {
          this.waking = r
          // 念のため、起こされなくても時々見る
          setTimeout(r, 50)
        })
        continue
      }
      // 次の一まとまりを読む（解く順に、場所の近いもの）
      if (this.feedIdx >= samples.length) {
        if (!this.loop) {
          this.ended = true
          // 終わり：残りのコマを出し切る
          await this.decoder.flush().catch(() => {})
          continue
        }
        this.feedIdx = 0
        this.feedLap++
      }
      const i0 = this.feedIdx
      let i1 = i0
      const start = samples[i0].offset
      let end = start + samples[i0].size
      while (i1 + 1 < samples.length && i1 - i0 + 1 < BATCH_FRAMES) {
        const s = samples[i1 + 1]
        if (s.offset < start || s.offset + s.size - start > BATCH_BYTES) break
        i1++
        end = Math.max(end, s.offset + s.size)
      }
      let bytes: Uint8Array
      try {
        bytes = await readRange(this.src.url, start, end)
      } catch (e) {
        console.warn('[video] 読めません', this.src.file, e)
        await new Promise((r) => setTimeout(r, 200))
        continue
      }
      if (this.closed) return
      const lapBase = this.feedLap * duration
      for (let i = i0; i <= i1; i++) {
        const s = samples[i]
        // 解き手の列が長いときは少し待つ（列が長いと、飛んだときに古いコマが詰まる）
        while (!this.closed && this.decoder.decodeQueueSize > 6) await new Promise((r) => setTimeout(r, 2))
        if (this.closed || this.failed) return
        try {
          this.decoder.decode(
            new EncodedVideoChunk({
              type: s.key ? 'key' : 'delta',
              timestamp: Math.round((lapBase + s.cts) * 1e6),
              duration: Math.round(s.dur * 1e6),
              data: bytes.subarray(s.offset - start, s.offset - start + s.size),
            }),
          )
        } catch (e) {
          this.onError(e)
          return
        }
      }
      this.feedIdx = i1 + 1
    }
  }

  /**
   * 時刻 t に出すコマ。t より前で一番新しいもの。それより古いコマは閉じる。
   * まだ t のコマが解けていなければ null
   */
  frameAt(t: number): Decoded | null {
    const fs = this.frames
    let k = -1
    for (let i = 0; i < fs.length; i++) {
      if (fs[i].t <= t + 1e-4) k = i
      else break
    }
    // 出すべき時刻がほんの少し戻った（時刻の補正の揺れ）：今のコマを出し続ける
    if (k < 0) return fs.length && fs[0].t - t < 0.05 ? fs[0] : null
    // 出し終わったコマを閉じる。同じウィンドウの別のプレビューが少し前の時刻で呼ぶことがあるので、0.1 秒分は残す
    let drop = 0
    while (drop < k && fs[drop + 1].t <= t - KEEP_BEHIND_SEC) drop++
    if (drop > 0) {
      for (let i = 0; i < drop; i++) fs[i].frame.close()
      fs.splice(0, drop)
      k -= drop
    }
    const d = fs[k]
    // 出すべき時刻がこのコマの終わりより先で、次のコマがまだ無い：まだ解けていない
    if (t > d.t + d.dur + 0.05 && !this.ended) return null
    this.wake()
    return d
  }

  /** 確かめる用：持っているコマの範囲 */
  debug(): string {
    const fs = this.frames
    return `start ${this.startTime.toFixed(3)} dec ${this.decodedTo.toFixed(3)} n ${fs.length} [${fs.length ? fs[0].t.toFixed(3) + '..' + fs[fs.length - 1].t.toFixed(3) : ''}] q ${this.decoder.decodeQueueSize} ended ${this.ended}`
  }

  /** t のコマを出せるか（追いついたか） */
  covers(t: number): boolean {
    for (const d of this.frames) if (d.t <= t + 1e-4 && t < d.t + d.dur + 0.05) return true
    return false
  }

  /**
   * t から途切れずに出し続けられるか：t のコマがあり、少し先（0.1 秒、速く流していればその分）まで解けている。
   * 最初に出すときと入れ替えるときはこれを待つ（1コマ出してすぐ次が間に合わない、を防ぐ）
   */
  readyAt(t: number, rate: number): boolean {
    if (!this.covers(t)) return false
    return this.ended || this.decodedTo >= t + 0.1 * Math.max(1, rate)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const d of this.frames) d.frame.close()
    this.frames = []
    try {
      if (this.decoder.state !== 'closed') this.decoder.close()
    } catch {
      // 閉じてある
    }
    this.wake()
  }
}

/** 流れごとの数字（測る用） */
export interface StreamStats {
  key: string
  kind: string
  /** 出したコマの時刻（その周の中） */
  shown: number
  /** 出すべき時刻 */
  target: number
  /** 追いつき（新しいヘッドへの入れ替え）の回数 */
  swaps: number
  /** 一度出したあとで、出すコマが無かったフレームの数（消えた） */
  misses: number
  /** 追いつきにかかった時間（ms。最後の1回） */
  lastCatchupMs: number
  /** 作ってから最初のコマを出すまでにかかった時間（ms） */
  firstMs: number
}

export class VideoStream {
  private src: VideoSource | null = null
  private loading = false
  /** MP4 系でない・解けない：<video> に任せる */
  unsupported = false
  private cur: VideoHead | null = null
  private next: VideoHead | null = null
  private nextAt = 0
  /** 今のヘッドで最後に出した時刻（つながった時刻）と、そのときの時刻（ms） */
  private shownU = 0
  private shownAt = 0
  private everShown = false
  /** 最後に frame() が呼ばれた時刻（ms）。しばらく呼ばれなかった（隠れていた）ら、続きではなく今の位置から出し直す */
  private lastCallMs = -Infinity
  lastUsed = performance.now()
  private readonly createdAt = performance.now()
  stats: StreamStats

  constructor(
    readonly key: string,
    readonly file: string,
    private readonly variant: VideoVariant,
    private readonly loop: boolean,
  ) {
    this.stats = { key, kind: '', shown: 0, target: 0, swaps: 0, misses: 0, lastCatchupMs: 0, firstMs: -1 }
    this.load()
  }

  private load(): void {
    if (this.loading) return
    this.loading = true
    void openVideoSource(this.file, this.variant).then((s) => {
      this.loading = false
      if (!s) {
        if (!this.src) this.unsupported = true
        return
      }
      if (this.src) {
        // 作り直しが終わった：今の位置から新しい方を裏で解き、追いついたら入れ替える
        this.pendingSrc = s
      } else {
        this.src = s
        this.stats.kind = s.kind + (s.variant ? ':' + s.variant : '')
      }
    })
  }
  private pendingSrc: VideoSource | null = null

  /** 作り直しが終わったら、新しい方へ切り替える */
  sourceChanged(): void {
    this.load()
  }

  get duration(): number {
    return this.src?.table.duration ?? 0
  }

  get size(): { width: number; height: number } | null {
    return this.src ? { width: this.src.width, height: this.src.height } : null
  }

  /**
   * このフレームで出すコマ。target は出すべき時刻（秒、その動画の中）。rate は進む速さ（追いつきの間、今の流れを進める用。止まっていれば 0）。
   * nowMs は壁時計（出力と操作画面で同じ時計）。
   * MV の前（target < 0）や後は null（MV の頭の少し前から、頭のコマを解いておく）
   */
  frame(target: number, rate: number, nowMs: number): { frame: VideoFrame; seq: number } | null {
    this.lastUsed = performance.now()
    const src = this.src
    if (!src) return null
    const d = src.table.duration
    this.stats.target = target
    if (!this.loop) {
      if (target < 0) {
        // もうすぐ始まる：頭のコマを先に解いておく
        if (target > -3 && !this.cur) this.cur = new VideoHead(src, false, 0)
        return null
      }
      if (target >= d) return null
    }
    // しばらく隠れていた：見えていなかったので、追いつきの間に前の流れを出す必要はない。今の位置から出し直す
    if (nowMs - this.lastCallMs > 250 && this.everShown) {
      this.everShown = false
      this.next?.close()
      this.next = null
    }
    this.lastCallMs = nowMs
    // 続けて流したときに今いるはずの時刻（追いつきの間はこれで今の流れを進める）
    const cont = this.shownU + ((nowMs - this.shownAt) / 1000) * rate
    const u = this.loop ? unwrapLoop(target, this.everShown ? cont : target, d) : target

    // まだ何も出していない（作ったばかり・出し直し）：今のヘッドが欲しい位置から遠ければ、そこから解き直す
    const far = !!this.cur && !this.everShown && !this.cur.covers(u) && needsJump(this.cur.startTime, this.cur.decodedTo, u, rate)
    if (!this.cur || this.cur.failed || far) {
      this.cur?.close()
      this.cur = new VideoHead(src, this.loop, u)
    }

    // 作り直しが終わった：新しい方で同じ位置から解く
    if (this.pendingSrc && !this.next) {
      this.src = this.pendingSrc
      this.pendingSrc = null
      this.stats.kind = this.src.kind + (this.src.variant ? ':' + this.src.variant : '')
      this.startNext(u)
    }

    // 追いついたら入れ替える（コマの切り替わりで1回だけ）
    if (this.next) {
      this.next.setWant(u, rate)
      if (this.next.failed) {
        this.next.close()
        this.next = null
      } else if (this.next.readyAt(u, rate)) {
        this.swap()
      } else if (Math.abs(u - this.next.startTime) > 2 && needsJump(this.next.startTime, this.next.decodedTo, u, rate)) {
        // 追いつく前にまた飛んだ：新しい飛び先からやり直す
        this.startNext(u)
      }
    } else if (this.everShown && needsJump(this.shownU, Math.max(this.cur.decodedTo, cont), u, rate)) {
      this.startNext(u)
    }

    // 最初に出すのは、少し先まで解けてから（1コマ出してすぐ途切れないように）
    if (!this.everShown && !this.cur.readyAt(u, rate)) {
      this.cur.setWant(u, rate)
      return null
    }
    // 追いつきの間は、今の流れをそのまま進める（止めない・消さない）
    let showAt = this.next && this.everShown ? cont : u
    this.cur.setWant(showAt, rate)
    let got = this.cur.frameAt(showAt)
    // 今の流れが出せない（そこまで解いていない）が、新しい方は出せる：待たずに入れ替える
    if (!got && this.next?.covers(u)) {
      this.swap()
      showAt = u
      got = this.cur.frameAt(u)
    }
    if (!got) {
      if (this.everShown) {
        this.stats.misses++
      }
      return null
    }
    if (!this.everShown) this.stats.firstMs = performance.now() - this.createdAt
    this.everShown = true
    this.shownU = showAt
    this.shownAt = nowMs
    this.stats.shown = this.loop ? ((got.t % d) + d) % d : got.t
    return { frame: got.frame, seq: got.seq }
  }

  private swap(): void {
    this.cur?.close()
    this.cur = this.next
    this.next = null
    this.stats.swaps++
    this.stats.lastCatchupMs = performance.now() - this.nextAt
  }

  private startNext(u: number): void {
    this.next?.close()
    this.next = new VideoHead(this.src!, this.loop, u)
    this.nextAt = performance.now()
  }

  /** 出すべき時刻のコマ番号（測る用） */
  frameNo(t: number): number {
    return this.src ? frameIndexAt(this.src.table, t) : -1
  }

  close(): void {
    this.cur?.close()
    this.next?.close()
    this.cur = null
    this.next = null
  }
}

/** ウィンドウの中の流れ（鍵 → 流れ）。同じウィンドウで同じ動画・同じ使い方なら1つを共有する */
const streams = new Map<string, VideoStream>()
let variant: VideoVariant = 'full'
let sweeping = false

/** このウィンドウで使う種類（操作画面はプレビュー用の小さい方） */
export function setVideoVariant(v: VideoVariant): void {
  variant = v
}

export function getStream(key: string, file: string, loop: boolean): VideoStream {
  let s = streams.get(key)
  if (!s || s.file !== file) {
    s?.close()
    s = new VideoStream(key, file, variant, loop)
    streams.set(key, s)
  }
  if (!sweeping) startSweep()
  return s
}

function startSweep(): void {
  sweeping = true
  onSourceChanged((file) => {
    for (const s of streams.values()) if (file === '*' || s.file === file) s.sourceChanged()
  })
  setInterval(() => {
    const now = performance.now()
    for (const [k, s] of streams) {
      if (now - s.lastUsed > IDLE_MS) {
        s.close()
        streams.delete(k)
      }
    }
  }, 1000)
}

// 確認用に外から見られるようにする
;(window as unknown as Record<string, unknown>).__daruStreams = streams
