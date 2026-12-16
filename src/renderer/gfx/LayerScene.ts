// レイヤーの素材（画像・文字・フォント）を用意し、フレームごとに「何をどう描くか」を決める（L-1・L-2・L-5・V-5）。
// GL は使わない（描くのは LayerStage）。出力画面と操作画面のプレビューが同じものを使う
import { assetUrl } from '@shared/ipc'
import {
  activeFile,
  videoRate,
  type FileLayer,
  type VideoLayer,
  fillTextVars,
  fxActive,
  FX_OFF,
  fxLevels,
  layerFrame,
  NO_FX,
  NO_TRACK,
  type FxLevels,
  type FxState,
  type Layer,
  type LayerBlend,
  type LayerFrame,
  type NowPlaying,
  type TextLayer,
} from '@shared/layers'
import type { BeatValues } from '@shared/beatClock'
import { loopDiff, loopTarget, mvCorrection, mvMix, mvTarget, NO_MV, type MvDeck, type MvState } from '@shared/mv'
import { isMp4Like } from '@shared/videoCache'
import { getStream } from '../video/engine'

export interface LayerItem {
  /** テクスチャを引く鍵（レイヤーID） */
  key: string
  source: TexImageSource
  /** 中身が変わったら増える（テクスチャを上げ直す） */
  version: number
  width: number
  height: number
  frame: LayerFrame
  blend: LayerBlend
  /** 画面に重ねて描く */
  draw: boolean
  /** シェーダーに渡す番号（-1 は渡さない） */
  tex: number
  alignLeft: boolean
}

export interface LayerComposite {
  /** 奥から手前の順 */
  items: LayerItem[]
  fx: FxLevels
}

interface ImageEntry {
  bitmap: ImageBitmap | null
  failed: boolean
  version: number
}

interface VideoEntry {
  el: HTMLVideoElement
  failed: boolean
  /** 新しいフレームが出るたびに増える（そのときだけテクスチャを上げ直す） */
  version: number
  /** この動画を使っている LayerScene の数（同じウィンドウの中では1つのデコードを共有する） */
  refs: number
  /** MV の位置合わせで最後に飛んだ時刻（続けて飛ばないように） */
  seekAt: number
  key: string
}

interface TextEntry {
  canvas: HTMLCanvasElement
  key: string
  version: number
}

/** 文字を描くときの大きさ（px）。画面では高さに合わせて引き伸ばす */
const TEXT_PX = 160

/** 素材フォルダのフォント（「media:ファイル名」）を、画面で使う名前にする */
export function mediaFontFamily(font: string): string {
  return 'dd-media-' + font.slice('media:'.length).replace(/[^A-Za-z0-9_-]/g, '_')
}

let versionSeq = 1

export class LayerScene {
  /** texOnly：シェーダーに渡す画像（u_tex0〜3）だけ用意し、重ねて描かない・仕上げもかけない（試し見・エディタ） */
  constructor(private readonly mode: 'all' | 'texOnly' = 'all') {}

  private layers: Layer[] = []
  private np: NowPlaying = NO_TRACK
  private cues: Record<string, number> = {}
  private fx: FxState = NO_FX
  private images = new Map<string, ImageEntry>()
  private videos = new Map<string, VideoEntry>()
  /** 曲の MV（デッキ｜ファイル → 動画）。MV のレイヤーがあるときだけ持つ */
  private mvVideos = new Map<string, VideoEntry>()
  private mv: MvState = NO_MV
  /** 素材の入れ替えの回数（L-7。レイヤーID → 回数） */
  private swaps = new Map<string, number>()
  private texts = new Map<string, TextEntry>()
  private fonts = new Map<string, 'loading' | 'ready' | 'failed'>()
  /** フォントが読み終わったら増える（文字を描き直す） */
  private fontEpoch = 0
  /** 読み込みを頼んだフォントと文字（同じものを何度も頼まない） */
  private fontRequests = new Set<string>()
  /** 自前で解けなかった動画（<video> に任せる） */
  private fallback = new Set<string>()
  /** 頭から流す動画のレイヤーが出た時刻（壁時計 ms。レイヤーID → 時刻。出た最初のフレームで決める） */
  private appear = new Map<string, number | null>()

  /** 頭から流す動画が出た時刻を、外から決める（出力と LIVE のプレビューでそろえる） */
  setAppear(appear: Record<string, number>): void {
    for (const [id, t] of Object.entries(appear)) this.appear.set(id, t)
  }

  setLayers(layers: Layer[]): void {
    const before = new Set(this.layers.map((l) => l.id))
    this.layers = layers
    const ids = new Set(layers.map((l) => l.id))
    for (const id of this.swaps.keys()) if (!ids.has(id)) this.swaps.delete(id)
    this.syncFiles()
    for (const id of this.texts.keys()) if (!ids.has(id)) this.texts.delete(id)
    for (const id of this.appear.keys()) if (!ids.has(id)) this.appear.delete(id)
    for (const l of layers) {
      if (l.kind === 'text') {
        if (l.font.startsWith('media:')) this.loadFont(l.font)
        continue
      }
      // 新しく出た動画は、頭から流す設定なら頭へ（L-3）
      if (l.kind === 'video' && l.restart && !before.has(l.id)) {
        const v = this.videos.get(this.fileOf(l))
        if (v) v.el.currentTime = 0
        if (!this.appear.has(l.id)) this.appear.set(l.id, null)
      }
    }
  }

  /** 今使っているファイルだけ読んでおき、使わなくなったものは捨てる（長時間動かしてもメモリが増えないように） */
  private syncFiles(): void {
    const imgs = new Set<string>()
    const vids = new Set<string>()
    for (const l of this.layers) {
      // 試し見（texOnly）は重ねて描かないので、シェーダーに渡すものだけ読む
      if (this.mode === 'texOnly' && l.tex < 0) continue
      if (l.kind === 'image') imgs.add(this.fileOf(l))
      else if (l.kind === 'video' && this.usesElement(this.fileOf(l))) vids.add(this.fileOf(l))
    }
    for (const [f, e] of this.images) {
      if (!imgs.has(f)) {
        e.bitmap?.close()
        this.images.delete(f)
      }
    }
    for (const [f, e] of [...this.videos]) {
      if (!vids.has(f)) {
        releaseVideo(e)
        this.videos.delete(f)
      }
    }
    for (const f of imgs) this.loadImage(f)
    for (const f of vids) this.loadVideo(f)
    this.syncMv()
  }

  /** 鳴っている曲の MV の状態（毎フレーム。出力はメッセージで、プレビューはプレイヤーから） */
  setMv(mv: MvState): void {
    this.mv = mv
    this.syncMv()
  }

  /** <video> で流す動画か（MP4 系は自前で解く。解けなかったものと、それ以外の形式は <video>） */
  private usesElement(file: string): boolean {
    return !isMp4Like(file) || this.fallback.has(file)
  }

  /** MV のレイヤーがあれば、鳴っている曲の MV だけ読んでおき、要らなくなったものは捨てる */
  private syncMv(): void {
    const want = new Set<string>()
    if (this.layers.some((l) => l.kind === 'mv' && (this.mode === 'all' || l.tex >= 0))) for (const d of this.mv.decks) if (this.usesElement(d.file)) want.add(d.deck + '|' + d.file)
    for (const [k, e] of [...this.mvVideos]) {
      if (!want.has(k)) {
        releaseVideo(e)
        this.mvVideos.delete(k)
      }
    }
    for (const k of want) if (!this.mvVideos.has(k)) this.mvVideos.set(k, acquireVideo('mv:' + k, k.slice(2), false))
  }

  private fileOf(l: FileLayer): string {
    return activeFile(l, this.swaps.get(l.id) ?? 0)
  }

  /** 素材を入れ替える（L-7）。switch はオートVJの切り替えのたび、rise は盛り上がり・ドロップのときだけ */
  swap(reason: 'switch' | 'rise'): void {
    let changed = false
    for (const l of this.layers) {
      if (l.kind === 'text' || l.kind === 'mv' || l.swapOn === 'off' || l.alts.length === 0) continue
      if (l.swapOn === 'rise' && reason !== 'rise') continue
      this.swaps.set(l.id, (this.swaps.get(l.id) ?? 0) + 1)
      changed = true
    }
    if (changed) this.syncFiles()
  }

  setNowPlaying(np: NowPlaying): void {
    this.np = np
  }

  setCues(cues: Record<string, number>): void {
    this.cues = cues
  }

  setFx(fx: FxState): void {
    this.fx = fx
  }

  /** 素材を読み直す（素材フォルダが変わった・ファイルを差し替えた） */
  reload(): void {
    for (const e of this.images.values()) e.bitmap?.close()
    this.images.clear()
    // 読み直し：次に借りるときは新しく作る（ファイルが差し替わっているかもしれない）
    staleVideos()
    for (const e of this.videos.values()) releaseVideo(e)
    this.videos.clear()
    for (const e of this.mvVideos.values()) releaseVideo(e)
    this.mvVideos.clear()
    this.fonts.clear()
    this.setLayers(this.layers)
  }

  /**
   * このフレームで描くもの。何も描かない（レイヤーも仕上げも無い）ときは null を返し、
   * 描く側はシェーダーを直接画面に描く（重ねる手間を省く）
   */
  prepare(nowMs: number, beat: BeatValues, timeSec: number): LayerComposite | null {
    const fx = this.mode === 'all' ? fxLevels(this.fx, nowMs, beat) : FX_OFF
    const items: LayerItem[] = []
    const lb = { beat: beat.beat, beatPhase: beat.beatPhase, beatCount: beat.beatCount, barCount: beat.barCount, beatsPerBar: beat.beatsPerBar, playing: beat.playing }
    // 一覧は上ほど手前なので、奥（後ろ）から描く
    for (let i = this.layers.length - 1; i >= 0; i--) {
      const l = this.layers[i]
      const visible = l.visible && this.mode === 'all'
      if (!visible && l.tex < 0) continue
      if (l.kind === 'mv') {
        const frame = layerFrame(l, lb, timeSec, nowMs, this.np, this.cues[l.id] ?? null)
        const draw = visible && frame.opacity > 0.002
        let first = true
        for (const m of this.mvSources(nowMs)) {
          // シェーダーに渡すのは大きく聞こえている方だけ
          items.push({ key: `${l.id}:${m.deck}`, ...m.src, frame: { ...frame, opacity: frame.opacity * m.alpha }, blend: first ? l.blend : 'normal', draw: draw && frame.opacity * m.alpha > 0.002, tex: first ? l.tex : -1, alignLeft: false })
          first = false
        }
        continue
      }
      const src = l.kind === 'image' ? this.imageSource(this.fileOf(l)) : l.kind === 'video' ? this.videoSource(l, beat, nowMs) : this.textSource(l)
      if (!src) continue
      const frame = layerFrame(l, lb, timeSec, nowMs, this.np, this.cues[l.id] ?? null)
      const draw = visible && frame.opacity > 0.002
      if (!draw && l.tex < 0) continue
      items.push({ key: l.id, ...src, frame, blend: l.blend, draw, tex: l.tex, alignLeft: l.kind === 'text' && l.alignLeft })
    }
    if (items.length === 0 && !fxActive(fx)) return null
    return { items, fx }
  }

  private imageSource(file: string): Pick<LayerItem, 'source' | 'version' | 'width' | 'height'> | null {
    const e = this.images.get(file)
    if (!e?.bitmap) return null
    return { source: e.bitmap, version: e.version, width: e.bitmap.width, height: e.bitmap.height }
  }

  /**
   * 動画（L-3）。鳴っている曲の MV と同じファイルなら、MV のレイヤーと同じく曲の位置（＋頭出し）に合わせる。
   * そうでなく BPM か小節が分かっていれば、曲の拍から位置を決める（出力とプレビューで同じ位置になる）。
   * どちらでもなければ等速で繰り返す
   */
  private videoSource(l: VideoLayer, beat: BeatValues, nowMs: number): Pick<LayerItem, 'source' | 'version' | 'width' | 'height'> | null {
    const file = this.fileOf(l)
    if (!this.usesElement(file)) return this.streamSource(l, file, beat, nowMs)
    const e = this.videos.get(file)
    if (!e || e.failed || e.el.readyState < 1) return null
    const el = e.el
    const song = this.mv.decks.filter((d) => d.file === file && d.weight > 0.001).sort((a, b) => b.weight - a.weight)[0]
    if (song) {
      const target = mvTarget(song, this.mv.atMs, nowMs)
      if (target < 0 || (el.duration && target > el.duration)) {
        if (!el.paused) el.pause()
        return null
      }
      followTarget(e, el.currentTime - target, target, song.rate, song.running, nowMs)
    } else {
      const rate = videoRate(l.meta, beat.bpm, beat.beatsPerBar, el.duration)
      const target = beat.playing ? loopTarget(l.meta, beat.beatCount + beat.beatPhase, beat.beatsPerBar, el.duration) : null
      if (target !== null) followTarget(e, loopDiff(el.currentTime, target, el.duration), target, rate, true, nowMs)
      else {
        // 速さを細かく変え続けるとコマが乱れるので、1% を超えて変わったときだけ変える
        if (Math.abs(el.playbackRate / rate - 1) > 0.01) el.playbackRate = rate
        if (el.paused) void el.play().catch(() => {})
      }
    }
    if (el.readyState < 2 || el.videoWidth === 0) return null
    return { source: e.el, version: e.version, width: e.el.videoWidth, height: e.el.videoHeight }
  }

  /**
   * 自前で解く動画（MP4 系）。出すべき時刻を決めて、そのコマを出す（出力とプレビューで同じ時刻＝同じコマ）。
   * 鳴っている曲の MV と同じファイルなら曲の位置（＋頭出し）。そうでなく BPM か小節が分かっていれば曲の拍から。
   * どちらでもなければ壁時計から等速で（頭から流す設定なら、レイヤーが出た時刻から）
   */
  private streamSource(l: VideoLayer, file: string, beat: BeatValues, nowMs: number): Pick<LayerItem, 'source' | 'version' | 'width' | 'height'> | null {
    const s = getStream(`vid:${file}${l.restart ? '#' + l.id : ''}`, file, true)
    if (s.unsupported) {
      this.fallback.add(file)
      this.syncFiles()
      return null
    }
    const d = s.duration
    if (!d) return null
    const song = this.mv.decks.filter((x) => x.file === file && x.weight > 0.001).sort((a, b) => b.weight - a.weight)[0]
    let target: number
    let rate: number
    if (song) {
      target = mvTarget(song, this.mv.atMs, nowMs)
      // 曲の頭出しより前・MV が終わった後は出さない。始まる少し前からは、頭のコマを解いておく（始まった瞬間から出せるように）
      if (target < 0 && target > -3) s.frame(0, 0, nowMs)
      if (target < 0 || target >= d) return null
      rate = song.running ? song.rate : 0
    } else {
      rate = videoRate(l.meta, beat.bpm, beat.beatsPerBar, d)
      const lt = beat.playing ? loopTarget(l.meta, beat.beatCount + beat.beatPhase, beat.beatsPerBar, d) : null
      if (lt !== null) target = lt
      else {
        let base = 0
        if (l.restart) {
          base = this.appear.get(l.id) ?? nowMs
          this.appear.set(l.id, base)
        }
        target = ((((nowMs - base) / 1000) * rate) % d + d) % d
      }
    }
    const f = s.frame(target, rate, nowMs)
    if (!f) return null
    return { source: f.frame, version: f.seq, width: f.frame.displayWidth, height: f.frame.displayHeight }
  }

  private loadVideo(file: string): void {
    if (this.videos.has(file)) return
    const entry = acquireVideo('loop:' + file, file, true)
    if (entry.el.paused) void entry.el.play().catch(() => {})
    this.videos.set(file, entry)
  }

  /**
   * 曲の MV：毎フレーム、聞こえている位置に合わせる（大きくずれたら飛び、少しなら速さで詰める）。
   * 曲の前（頭出しで MV がまだ始まっていない）・MV が終わった後は出さない
   */
  private mvSources(nowMs: number): { deck: 'A' | 'B'; alpha: number; src: Pick<LayerItem, 'source' | 'version' | 'width' | 'height'> }[] {
    const shown = new Set<string>()
    const ready: { d: MvDeck; src: Pick<LayerItem, 'source' | 'version' | 'width' | 'height'> }[] = []
    // 先に、映せるもの（解けていて、MV の長さの中）を集める。濃さは映せるものだけで決める
    for (const d of this.mv.decks) {
      const target = mvTarget(d, this.mv.atMs, nowMs)
      if (!this.usesElement(d.file)) {
        // 自前で解く。まだ聞こえていない方（つなぎの入り）も、先に解いておく
        const s = getStream(`mv:${d.deck}|${d.file}`, d.file, false)
        if (s.unsupported) {
          this.fallback.add(d.file)
          this.syncMv()
          continue
        }
        const f = s.frame(target, d.running ? d.rate : 0, nowMs)
        if (d.weight <= 0.001 || !f) continue
        ready.push({ d, src: { source: f.frame, version: f.seq, width: f.frame.displayWidth, height: f.frame.displayHeight } })
        continue
      }
      if (d.weight <= 0.001) continue
      const e = this.mvVideos.get(d.deck + '|' + d.file)
      if (!e || e.failed || e.el.readyState < 1) continue
      shown.add(d.deck + '|' + d.file)
      const el = e.el
      if (target < 0 || (el.duration && target > el.duration)) {
        if (!el.paused) el.pause()
        continue
      }
      followTarget(e, el.currentTime - target, target, d.rate, d.running, nowMs)
      if (el.readyState < 2 || el.videoWidth === 0) continue
      ready.push({ d, src: { source: e.el, version: e.version, width: e.el.videoWidth, height: e.el.videoHeight } })
    }
    const out: { deck: 'A' | 'B'; alpha: number; src: Pick<LayerItem, 'source' | 'version' | 'width' | 'height'> }[] = []
    for (const { deck: d, alpha } of mvMix(ready.map((r) => r.d))) out.push({ deck: d.deck, alpha, src: ready.find((r) => r.d === d)!.src })
    // 聞こえなくなった方は止めておく
    for (const [k, e] of this.mvVideos) if (!shown.has(k) && !e.el.paused) e.el.pause()
    return out
  }

  private loadImage(file: string): void {
    if (this.images.has(file)) return
    const entry: ImageEntry = { bitmap: null, failed: false, version: versionSeq++ }
    this.images.set(file, entry)
    void (async () => {
      try {
        const res = await fetch(assetUrl(file))
        if (!res.ok) throw new Error(`${res.status}`)
        // シェーダーで読む向き（Shadertoy・glslCanvas と同じく、下が 0）にそろえる
        const bmp = await createImageBitmap(await res.blob(), { premultiplyAlpha: 'premultiply', imageOrientation: 'flipY' })
        if (this.images.get(file) !== entry) {
          bmp.close()
          return
        }
        entry.bitmap = bmp
        entry.version = versionSeq++
      } catch (e) {
        entry.failed = true
        console.warn(`[layers] 画像を読めません：${file}`, e)
      }
    })()
  }

  private loadFont(font: string): void {
    if (this.fonts.has(font)) return
    this.fonts.set(font, 'loading')
    void (async () => {
      try {
        const res = await fetch(assetUrl(font.slice('media:'.length)))
        if (!res.ok) throw new Error(`${res.status}`)
        const face = new FontFace(mediaFontFamily(font), await res.arrayBuffer())
        await face.load()
        document.fonts.add(face)
        this.fonts.set(font, 'ready')
        this.fontEpoch++
      } catch (e) {
        this.fonts.set(font, 'failed')
        console.warn(`[layers] フォントを読めません：${font}`, e)
      }
    })()
  }

  private textSource(l: TextLayer): Pick<LayerItem, 'source' | 'version' | 'width' | 'height'> | null {
    const text = fillTextVars(l.text, this.np)
    const family = l.font.startsWith('media:') ? `"${mediaFontFamily(l.font)}", sans-serif` : `"${l.font}", sans-serif`
    const key = [text, family, l.weight, l.color, l.bg, this.fontEpoch].join('\u0001')
    let e = this.texts.get(l.id)
    if (!e || e.key !== key) {
      const canvas = e?.canvas ?? document.createElement('canvas')
      const font = `${l.weight} ${TEXT_PX}px ${family}`
      // アプリのフォントは使う文字の分だけ後から読まれる。まだなら読ませて、読めたら描き直す
      const req = font + '\u0001' + text
      if (this.fontRequests.size > 200) this.fontRequests.clear()
      if (!this.fontRequests.has(req) && !document.fonts.check(font, text || ' ')) {
        this.fontRequests.add(req)
        void document.fonts.load(font, text || ' ').then(() => this.fontEpoch++, () => {})
      }
      drawText(canvas, text, font, l.color, l.bg)
      e = { canvas, key, version: versionSeq++ }
      this.texts.set(l.id, e)
    }
    if (!text.trim()) return null
    return { source: e.canvas, version: e.version, width: e.canvas.width, height: e.canvas.height }
  }
}

/**
 * 同じウィンドウの中の動画（鍵 → 動画）。出力のプレビューと SCENES の下書きのように、同じ動画を
 * 何か所かで使っても、デコードは1つで済ませる（1080p を何本もデコードすると重い）
 */
const videoPool = new Map<string, VideoEntry>()
// 確認用に外から見られるようにする（__daruDebug と同じ）
;(window as unknown as Record<string, unknown>).__daruVideos = videoPool

/** 動画を借りる（無ければ作る）。音は出さない。loop は繰り返す動画（L-3）。MV は繰り返さない */
function acquireVideo(key: string, file: string, loop: boolean): VideoEntry {
  const have = videoPool.get(key)
  if (have) {
    have.refs++
    return have
  }
  const el = document.createElement('video')
  el.muted = true
  el.loop = loop
  el.playsInline = true
  el.preload = 'auto'
  el.crossOrigin = 'anonymous'
  const entry: VideoEntry = { el, failed: false, version: versionSeq++, refs: 1, seekAt: -Infinity, key }
  el.addEventListener('error', () => {
    entry.failed = true
    console.warn(`[layers] 動画を読めません：${file}`)
  })
  // 新しいフレームが出たときだけテクスチャを上げ直す（30fps の動画を 60fps で毎回上げ直さない）
  const v = el as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }
  if (v.requestVideoFrameCallback) {
    const onFrame = (): void => {
      if (entry.refs <= 0) return
      entry.version = versionSeq++
      v.requestVideoFrameCallback!(onFrame)
    }
    v.requestVideoFrameCallback(onFrame)
    // 止めている間に位置を変えたとき
    el.addEventListener('seeked', () => (entry.version = versionSeq++))
  } else {
    el.addEventListener('timeupdate', () => (entry.version = versionSeq++))
  }
  el.src = assetUrl(file)
  videoPool.set(key, entry)
  return entry
}

/**
 * <video> を目標の位置に合わせる（自前で解けない動画だけ）。diff は今 − 目標（秒）。大きくずれたら飛び、少しなら速さで詰める。
 * 止めているときはその位置の絵で止める
 */
function followTarget(e: VideoEntry, diff: number, target: number, rate: number, running: boolean, nowMs: number): void {
  const el = e.el
  if (!running) {
    if (!el.paused) el.pause()
    if (Math.abs(diff) > 0.05 && !el.seeking) el.currentTime = target
    return
  }
  const c = mvCorrection(target + diff, target, rate)
  if (c.seek !== null && !el.seeking && nowMs - e.seekAt > 1500) {
    el.currentTime = c.seek
    e.seekAt = nowMs
  }
  if (Math.abs(el.playbackRate / c.playbackRate - 1) > 0.01) el.playbackRate = c.playbackRate
  if (el.paused) void el.play().catch(() => {})
}

/** 借りた動画を返す。誰も使わなくなったら手放す */
function releaseVideo(e: VideoEntry): void {
  e.refs--
  if (e.refs > 0) return
  if (videoPool.get(e.key) === e) videoPool.delete(e.key)
  disposeVideo(e.el)
}

let staleAt = -Infinity
/**
 * 素材を読み直したとき：今ある動画は、次に借りる人には渡さない（使っている所が返したら手放す）。
 * 読み直しは同じウィンドウのプレビューが続けて呼ぶので、1 秒に1回だけにする（後の人が先の人の新しい動画を捨てないように）
 */
function staleVideos(): void {
  const now = performance.now()
  if (now - staleAt < 1000) return
  staleAt = now
  videoPool.clear()
}

/** 動画を止めて、読み込んだものを手放す */
function disposeVideo(el: HTMLVideoElement): void {
  el.dataset.disposed = '1'
  el.pause()
  el.removeAttribute('src')
  el.load()
}

/** 文字を canvas に描く。帯ありなら黒い帯と、左に色の線 */
function drawText(c: HTMLCanvasElement, text: string, font: string, color: string, bg: boolean): void {
  const g = c.getContext('2d')!
  g.font = font
  const s = text || ' '
  const padX = bg ? TEXT_PX * 0.35 : TEXT_PX * 0.08
  c.width = Math.max(2, Math.min(8192, Math.ceil(g.measureText(s).width + padX * 2)))
  c.height = Math.ceil(TEXT_PX * 1.35)
  g.font = font
  g.textBaseline = 'middle'
  g.clearRect(0, 0, c.width, c.height)
  if (bg) {
    g.fillStyle = 'rgba(0,0,0,0.72)'
    g.fillRect(0, 0, c.width, c.height)
    g.fillStyle = color
    g.fillRect(0, 0, TEXT_PX * 0.08, c.height)
  }
  g.fillStyle = color
  g.fillText(s, padX, c.height / 2 + TEXT_PX * 0.04)
}
