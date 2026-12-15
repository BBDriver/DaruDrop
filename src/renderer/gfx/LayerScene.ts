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
  version: number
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
  /** 素材の入れ替えの回数（L-7。レイヤーID → 回数） */
  private swaps = new Map<string, number>()
  private texts = new Map<string, TextEntry>()
  private fonts = new Map<string, 'loading' | 'ready' | 'failed'>()
  /** フォントが読み終わったら増える（文字を描き直す） */
  private fontEpoch = 0
  /** 読み込みを頼んだフォントと文字（同じものを何度も頼まない） */
  private fontRequests = new Set<string>()

  setLayers(layers: Layer[]): void {
    const before = new Set(this.layers.map((l) => l.id))
    this.layers = layers
    const ids = new Set(layers.map((l) => l.id))
    for (const id of this.swaps.keys()) if (!ids.has(id)) this.swaps.delete(id)
    this.syncFiles()
    for (const id of this.texts.keys()) if (!ids.has(id)) this.texts.delete(id)
    for (const l of layers) {
      if (l.kind === 'text') {
        if (l.font.startsWith('media:')) this.loadFont(l.font)
        continue
      }
      // 新しく出た動画は、頭から流す設定なら頭へ（L-3）
      if (l.kind === 'video' && l.restart && !before.has(l.id)) {
        const v = this.videos.get(this.fileOf(l))
        if (v) v.el.currentTime = 0
      }
    }
  }

  /** 今使っているファイルだけ読んでおき、使わなくなったものは捨てる（長時間動かしてもメモリが増えないように） */
  private syncFiles(): void {
    const imgs = new Set<string>()
    const vids = new Set<string>()
    for (const l of this.layers) {
      if (l.kind === 'image') imgs.add(this.fileOf(l))
      else if (l.kind === 'video') vids.add(this.fileOf(l))
    }
    for (const [f, e] of this.images) {
      if (!imgs.has(f)) {
        e.bitmap?.close()
        this.images.delete(f)
      }
    }
    for (const [f, e] of this.videos) {
      if (!vids.has(f)) {
        disposeVideo(e.el)
        this.videos.delete(f)
      }
    }
    for (const f of imgs) this.loadImage(f)
    for (const f of vids) this.loadVideo(f)
  }

  private fileOf(l: FileLayer): string {
    return activeFile(l, this.swaps.get(l.id) ?? 0)
  }

  /** 素材を入れ替える（L-7）。switch はオートVJの切り替えのたび、rise は盛り上がり・ドロップのときだけ */
  swap(reason: 'switch' | 'rise'): void {
    let changed = false
    for (const l of this.layers) {
      if (l.kind === 'text' || l.swapOn === 'off' || l.alts.length === 0) continue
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
    for (const e of this.videos.values()) disposeVideo(e.el)
    this.videos.clear()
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
      const src = l.kind === 'image' ? this.imageSource(this.fileOf(l)) : l.kind === 'video' ? this.videoSource(l, beat) : this.textSource(l)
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

  /** 動画（L-3）：毎フレーム、今の絵を上げ直す。BPM か小節が分かっていれば、今の曲の拍に合わせた速さで流す */
  private videoSource(l: VideoLayer, beat: BeatValues): Pick<LayerItem, 'source' | 'version' | 'width' | 'height'> | null {
    const e = this.videos.get(this.fileOf(l))
    if (!e || e.failed || e.el.readyState < 2 || e.el.videoWidth === 0) return null
    const rate = videoRate(l.meta, beat.bpm, beat.beatsPerBar, e.el.duration)
    if (Math.abs(e.el.playbackRate - rate) > 0.005) e.el.playbackRate = rate
    if (e.el.paused) void e.el.play().catch(() => {})
    e.version = versionSeq++
    return { source: e.el, version: e.version, width: e.el.videoWidth, height: e.el.videoHeight }
  }

  private loadVideo(file: string): void {
    if (this.videos.has(file)) return
    const el = document.createElement('video')
    el.muted = true
    el.loop = true
    el.playsInline = true
    el.preload = 'auto'
    el.crossOrigin = 'anonymous'
    const entry: VideoEntry = { el, failed: false, version: versionSeq++ }
    el.addEventListener('error', () => {
      entry.failed = true
      console.warn(`[layers] 動画を読めません：${file}`)
    })
    el.src = assetUrl(file)
    void el.play().catch(() => {})
    this.videos.set(file, entry)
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

/** 動画を止めて、読み込んだものを手放す */
function disposeVideo(el: HTMLVideoElement): void {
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
