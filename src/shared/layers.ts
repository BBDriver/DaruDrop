// レイヤー（L-1・L-2・L-4・L-5）と全体の仕上げ（V-5）の、データの形と純粋な計算。
// 出力画面と操作画面のプレビューが同じ計算で描くように、ここにまとめる（単体テストする）

/** 重ね方 */
export type LayerBlend = 'normal' | 'add' | 'screen' | 'multiply'
/** 音に合わせた動き（L-5 の簡単な版） */
export type LayerMotion = 'none' | 'blink' | 'pulse' | 'shake' | 'glitch'
/** テロップの出し方（L-2） */
export type TextShow = 'track' | 'every8' | 'always' | 'manual'

interface LayerBase {
  id: string
  /** 一覧に出す名前 */
  name: string
  /** 画面に重ねて描くか（シェーダーに渡すだけなら false にできる） */
  visible: boolean
  /** 0〜1 */
  opacity: number
  /** 高さ（出力の高さに対する割合。1 で画面の高さいっぱい） */
  scale: number
  /** 中心の位置（-1〜1。0,0 が真ん中、上が +） */
  x: number
  y: number
  /** 回転（度） */
  rot: number
  blend: LayerBlend
  motion: LayerMotion
  /** シェーダーに u_tex0〜3 として渡す番号（L-4）。-1 は渡さない */
  tex: number
}

export interface ImageLayer extends LayerBase {
  kind: 'image'
  /** 素材フォルダからの相対パス */
  file: string
}

export interface TextLayer extends LayerBase {
  kind: 'text'
  /** {title} などは鳴っている曲の情報に置き換える */
  text: string
  /** フォント名。素材フォルダのフォントは「media:ファイル名」 */
  font: string
  weight: number
  /** #rrggbb */
  color: string
  /** 黒い帯を敷く */
  bg: boolean
  show: TextShow
  /** 左端をそろえる（テロップ向け）。false は真ん中 */
  alignLeft: boolean
}

export type Layer = ImageLayer | TextLayer

/** 文字のレイヤーで選べるフォント（アプリに入っているものと、Windows に入っているもの）。素材フォルダのフォントは別に足す */
export const TEXT_FONTS = ['Noto Sans JP', 'Space Grotesk', 'IBM Plex Mono', 'Yu Gothic', 'Yu Mincho', 'Meiryo', 'Impact', 'Segoe Script'] as const

/** 重ねる枚数の上限 */
export const MAX_LAYERS = 8
/** シェーダーに渡せる画像の数（u_tex0〜u_tex3） */
export const MAX_LAYER_TEX = 4

/** 素材フォルダで読む拡張子 */
export const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'] as const
export const FONT_EXTENSIONS = ['.ttf', '.otf', '.woff', '.woff2'] as const

export interface MediaFile {
  /** 素材フォルダからの相対パス（区切りは /） */
  path: string
  kind: 'image' | 'font'
  size: number
}

export interface MediaSnapshot {
  folder: string
  files: MediaFile[]
}

/** 鳴っている曲の情報（文字の {title} などに入る） */
export interface NowPlaying {
  title: string
  artist: string
  bpm: number | null
  key: string | null
  playlist: string
  /** 曲が変わった時刻（壁時計 ms。テロップの「曲が変わったら」に使う）。null はまだ */
  changedAt: number | null
}

export const NO_TRACK: NowPlaying = { title: '', artist: '', bpm: null, key: null, playlist: '', changedAt: null }

/** 文字の中の {title} {artist} {bpm} {key} {playlist} を置き換える。知らない名前はそのまま */
export function fillTextVars(text: string, np: NowPlaying): string {
  return text.replace(/\{(\w+)\}/g, (m, name: string) => {
    switch (name) {
      case 'title':
        return np.title
      case 'artist':
        return np.artist
      case 'bpm':
        return np.bpm ? String(Math.round(np.bpm)) : ''
      case 'key':
        return np.key ?? ''
      case 'playlist':
        return np.playlist
      default:
        return m
    }
  })
}

/** テロップの「曲が変わったら」「手で」で出している秒数 */
export const TELOP_HOLD_SEC = 4
const FADE_IN_SEC = 0.25
const FADE_OUT_SEC = 0.5

/** ある時刻から holdSec だけ出して消える文字の不透明度（0〜1） */
function shownFor(sinceSec: number, holdSec: number): number {
  if (sinceSec < 0 || sinceSec > holdSec) return 0
  return Math.max(0, Math.min(1, sinceSec / FADE_IN_SEC, (holdSec - sinceSec) / FADE_OUT_SEC))
}

/** 描くときに要る拍の値（@shared/beatClock の BeatValues と同じ名前） */
export interface LayerBeat {
  /** 拍の頭で1になり減っていく値 */
  beat: number
  beatPhase: number
  /** 曲の中の拍の番号（整数） */
  beatCount: number
  /** 曲の中の小節の番号（整数） */
  barCount: number
  beatsPerBar: number
  playing: boolean
}

export interface LayerFrame {
  opacity: number
  scale: number
  x: number
  y: number
  /** ラジアン */
  rot: number
}

/** 0〜1 の決まった乱数（同じ入力なら同じ値） */
export function hash01(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return s - Math.floor(s)
}

/**
 * このフレームでの、レイヤーの見え方（動き・テロップの出し方）。
 * nowMs は壁時計、cueAt は「手で」出したときの時刻
 */
export function layerFrame(l: Layer, b: LayerBeat, timeSec: number, nowMs: number, np: NowPlaying, cueAt: number | null): LayerFrame {
  let opacity = l.opacity
  let scale = l.scale
  let x = l.x
  let y = l.y
  let rot = (l.rot * Math.PI) / 180
  switch (l.motion) {
    case 'blink':
      if (b.playing) opacity *= b.beatPhase < 0.5 ? 1 : 0.12
      break
    case 'pulse':
      scale *= 1 + 0.14 * b.beat
      break
    case 'shake':
      x += Math.sin(timeSec * 31) * 0.024 * b.beat
      y += Math.cos(timeSec * 27) * 0.02 * b.beat
      rot += Math.sin(timeSec * 19) * 0.06 * b.beat
      break
    case 'glitch':
      if (b.beat > 0.55) {
        const r = hash01(b.beatCount * 91.7 + Math.floor(timeSec * 20))
        x += (r - 0.5) * 0.08
        if (r < 0.15) opacity *= 0.2
      }
      break
  }
  if (l.kind === 'text') {
    switch (l.show) {
      case 'track':
        opacity *= np.changedAt === null ? 0 : shownFor((nowMs - np.changedAt) / 1000, TELOP_HOLD_SEC)
        break
      case 'manual':
        opacity *= cueAt === null ? 0 : shownFor((nowMs - cueAt) / 1000, TELOP_HOLD_SEC)
        break
      case 'every8': {
        // 8 小節ごとに、頭から 2 小節だけ出す
        if (!b.playing) {
          opacity = 0
          break
        }
        const bpb = Math.max(1, b.beatsPerBar)
        const inPhrase = (((b.barCount % 8) + 8) % 8) + ((((b.beatCount % bpb) + bpb) % bpb) + b.beatPhase) / bpb
        opacity *= Math.max(0, Math.min(1, inPhrase * 4, (2 - inPhrase) * 4))
        break
      }
    }
  }
  return { opacity: Math.max(0, Math.min(1, opacity)), scale, x, y, rot }
}

// ---- 全体の仕上げ（V-5） ----

export type FxKind = 'flash' | 'rgb' | 'glitch' | 'invert' | 'strobe'
export const FX_KINDS: FxKind[] = ['flash', 'rgb', 'glitch', 'invert', 'strobe']

export interface FxState {
  /** 押している間だけ効くパッド（flash は押した瞬間に1回） */
  held: FxKind[]
  /** 最後に光らせた時刻（壁時計 ms）。手でもオートでも */
  flashAt: number | null
  /** そのときの強さ（手は 1、オートは amount） */
  flashGain: number
  /** 最後にグリッチをかけた時刻（ドロップ・つなぎのカット） */
  glitchAt: number | null
  glitchGain: number
  /** オートVJに任せる（ドロップでフラッシュとグリッチ、拍で少し RGB） */
  auto: boolean
  /** オートの強さ 0〜1 */
  amount: number
}

export const NO_FX: FxState = { held: [], flashAt: null, flashGain: 1, glitchAt: null, glitchGain: 1, auto: false, amount: 0.7 }

export interface FxLevels {
  flash: number
  rgb: number
  glitch: number
  invert: number
  strobe: number
}

export const FX_OFF: FxLevels = { flash: 0, rgb: 0, glitch: 0, invert: 0, strobe: 0 }

/** 仕上げをかけるか（全部 0 なら描く手間を省く） */
export const fxActive = (f: FxLevels): boolean => f.flash > 0.001 || f.rgb > 0.001 || f.glitch > 0.001 || f.invert > 0.5 || f.strobe > 0.5

/** このフレームの仕上げの強さ */
export function fxLevels(s: FxState, nowMs: number, b: Pick<LayerBeat, 'beat' | 'beatPhase' | 'playing'> & { bpm: number }): FxLevels {
  const since = (at: number | null): number => (at === null ? Infinity : Math.max(0, (nowMs - at) / 1000))
  const flash = Math.exp(-since(s.flashAt) * 4.5) * (since(s.flashAt) < 1.5 ? 1 : 0) * s.flashGain
  const glitchImp = (since(s.glitchAt) < 0.8 ? 1 - since(s.glitchAt) / 0.8 : 0) * s.glitchGain
  const held = new Set(s.held)
  const autoRgb = s.auto && b.playing ? 0.35 * b.beat * s.amount : 0
  // 16 分音符で白黒に点滅
  const sixteenth = b.bpm > 0 ? Math.floor((nowMs / 1000) * (b.bpm / 60) * 4) : Math.floor(nowMs / 62.5)
  return {
    flash: Math.min(1, flash * 0.85),
    rgb: Math.min(1.5, (held.has('rgb') ? 1.2 : 0) + autoRgb + glitchImp * 0.6),
    glitch: Math.min(1.5, (held.has('glitch') ? 1 : 0) + glitchImp),
    invert: held.has('invert') ? 1 : 0,
    strobe: held.has('strobe') ? (sixteenth % 2 === 0 ? 1 : 0) : 0,
  }
}

// ---- ドロップの見分け（A-1） ----

export interface DropState {
  /** 直近の小節の大きさ（古い順、最大 8） */
  bars: number[]
  /** 前にドロップとみなした小節（続けて何度も光らないように） */
  barsSinceDrop: number
}

export const initialDropState = (): DropState => ({ bars: [], barsSinceDrop: 99 })

/** ドロップとみなす：直前 4 小節の平均よりこれだけ大きい */
export const DROP_RATIO = 1.6
/** 直前が静かだった（曲の一番大きいところに対する割合）。サビ同士の切り替わりで光らないように */
export const DROP_QUIET = 0.55

/**
 * 小節の頭で呼ぶ。loud は、小節の頭の直後の大きさ（loudness、曲の一番大きいところが 1）、
 * barLoud は終わった小節の平均。静かな区間のあとで急に大きくなったらドロップ
 */
export function onDropBar(prev: DropState, loud: number, barLoud: number): { state: DropState; drop: boolean } {
  const before = prev.bars.slice(-4)
  const avg = before.length ? before.reduce((s, x) => s + x, 0) / before.length : 0
  const bars = [...prev.bars, barLoud].slice(-8)
  // 終わった小節も静かだったこと（ビルドアップの最後で大きくなっていく途中は除く）
  const quiet = before.length >= 4 && avg < DROP_QUIET && barLoud < DROP_QUIET * 1.2
  const drop = quiet && loud >= Math.max(0.35, avg * DROP_RATIO) && prev.barsSinceDrop >= 8
  return { state: { bars, barsSinceDrop: drop ? 0 : prev.barsSinceDrop + 1 }, drop }
}

/** 新しいレイヤーの既定値 */
export function newImageLayer(id: string, file: string): ImageLayer {
  return { id, kind: 'image', name: file.split('/').pop() || file, file, visible: true, opacity: 1, scale: 0.5, x: 0, y: 0, rot: 0, blend: 'screen', motion: 'none', tex: -1 }
}

export function newTextLayer(id: string): TextLayer {
  return {
    id,
    kind: 'text',
    name: 'テロップ',
    text: '♪ {title} — {artist}',
    font: 'Noto Sans JP',
    weight: 700,
    color: '#ffffff',
    bg: true,
    show: 'track',
    alignLeft: true,
    visible: true,
    opacity: 1,
    scale: 0.08,
    x: -0.92,
    y: -0.78,
    rot: 0,
    blend: 'normal',
    motion: 'none',
    tex: -1,
  }
}

/** 保存されていたレイヤーを、足りない項目を補って使える形にする（壊れていたら捨てる） */
export function sanitizeLayers(raw: unknown): Layer[] {
  if (!Array.isArray(raw)) return []
  const out: Layer[] = []
  const num = (v: unknown, d: number, lo: number, hi: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d)
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue
    const o = r as Record<string, unknown>
    if (typeof o.id !== 'string') continue
    const base =
      o.kind === 'image' && typeof o.file === 'string'
        ? newImageLayer(o.id, o.file)
        : o.kind === 'text'
          ? newTextLayer(o.id)
          : null
    if (!base) continue
    const l = { ...base } as Layer & Record<string, unknown>
    if (typeof o.name === 'string') l.name = o.name
    l.visible = o.visible !== false
    l.opacity = num(o.opacity, l.opacity, 0, 1)
    l.scale = num(o.scale, l.scale, 0.01, 4)
    l.x = num(o.x, l.x, -2, 2)
    l.y = num(o.y, l.y, -2, 2)
    l.rot = num(o.rot, l.rot, -180, 180)
    if (['normal', 'add', 'screen', 'multiply'].includes(o.blend as string)) l.blend = o.blend as LayerBlend
    if (['none', 'blink', 'pulse', 'shake', 'glitch'].includes(o.motion as string)) l.motion = o.motion as LayerMotion
    l.tex = Math.round(num(o.tex, -1, -1, MAX_LAYER_TEX - 1))
    if (l.kind === 'text') {
      if (typeof o.text === 'string') l.text = o.text
      if (typeof o.font === 'string' && o.font) l.font = o.font
      l.weight = num(o.weight, l.weight, 100, 900)
      if (typeof o.color === 'string' && /^#[0-9a-f]{6}$/i.test(o.color)) l.color = o.color
      l.bg = o.bg === true
      if (['track', 'every8', 'always', 'manual'].includes(o.show as string)) l.show = o.show as TextShow
      l.alignLeft = o.alignLeft === true
    }
    out.push(l)
    if (out.length >= MAX_LAYERS) break
  }
  // 同じ番号をシェーダーに渡すものが2つあったら、上（先）のものを使う
  const used = new Set<number>()
  for (const l of out) {
    if (l.tex < 0) continue
    if (used.has(l.tex)) l.tex = -1
    else used.add(l.tex)
  }
  return out
}
