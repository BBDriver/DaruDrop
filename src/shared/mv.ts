// 曲の MV（素材フォルダの動画）を、曲の再生位置に合わせて流す。
// 位置はデッキの「聞こえている位置」（元の曲の秒）から決めるので、ビートマッチングで速さを変えても、
// プレイリストで BPM を変えても、MV は曲とずれない

/** tracks.json の曲ごとの MV */
export interface TrackMv {
  /** 素材フォルダからの相対パス */
  file: string
  /** 頭出し：曲の 0 秒のときの、MV の位置（ms）。MV の頭に曲より長い前置きがあれば＋、曲が先に始まるなら− */
  offsetMs: number
}

/** あるデッキで鳴っている曲の MV の、ある時刻の状態 */
export interface MvDeck {
  deck: 'A' | 'B'
  file: string
  offsetMs: number
  /** 聞こえている位置（元の曲の秒） */
  pos: number
  /** 元の曲に対する、いまの速さ（BPM を変えた・ビートマッチングで伸縮中） */
  rate: number
  running: boolean
  /** 聞こえている大きさ（0〜1。つなぎの間に入れ替わる） */
  weight: number
}

export interface MvState {
  decks: MvDeck[]
  /** 次の曲の MV（先に読んでおく） */
  next?: string[]
  /** pos を測った時刻（wallMs） */
  atMs: number
}

export const NO_MV: MvState = { decks: [], atMs: 0 }

/** 時刻 nowMs に見せる MV の位置（秒） */
export function mvTarget(d: MvDeck, atMs: number, nowMs: number): number {
  const ahead = d.running ? Math.max(0, Math.min(1, (nowMs - atMs) / 1000)) * d.rate : 0
  return d.pos + ahead + d.offsetMs / 1000
}

/**
 * 重ねる順と濃さ。大きく聞こえている方を下に濃さ 1 で描き、もう一方を割合の濃さで上に重ねる（音と同じクロスフェード）
 */
export function mvMix(decks: MvDeck[]): { deck: MvDeck; alpha: number }[] {
  const on = decks.filter((d) => d.weight > 0.001).sort((a, b) => b.weight - a.weight)
  if (on.length === 0) return []
  const out = [{ deck: on[0], alpha: 1 }]
  if (on[1]) out.push({ deck: on[1], alpha: on[1].weight / (on[0].weight + on[1].weight) })
  return out
}

/**
 * 動画をいまの位置に合わせる方法。大きくずれていれば飛ぶ（seek）、少しなら速さで追いつく
 * （飛ぶとカクッとし、MP4 はキーフレームが遠いと時間もかかるので、0.5 秒までは速さを最大 ±10% 変えて詰める）
 */
export function mvCorrection(current: number, target: number, rate: number): { seek: number | null; playbackRate: number } {
  const diff = current - target
  if (Math.abs(diff) > 0.5) return { seek: target, playbackRate: rate }
  return { seek: null, playbackRate: Math.max(0.0625, rate * Math.min(1.1, Math.max(0.9, 1 - diff * 0.8))) }
}

/**
 * 繰り返す動画の位置の差（今 − 目標）。頭に戻るところをまたぐときは、近い方の差にする
 */
export function loopDiff(current: number, target: number, duration: number): number {
  if (!(duration > 0)) return current - target
  const d = (((current - target) % duration) + duration) % duration
  return d > duration / 2 ? d - duration : d
}

/**
 * 繰り返す動画（BPM か小節が分かるもの）の、拍から決めた位置（秒）。
 * beatPos は曲の中の拍（1拍目が 0、小数あり）。分からなければ null（勝手に流す）
 */
export function loopTarget(meta: { bpm?: number; bars?: number } | null | undefined, beatPos: number, beatsPerBar: number, duration: number): number | null {
  if (!meta || !(duration > 0) || !Number.isFinite(beatPos)) return null
  const loopBeats = meta.bpm && meta.bpm > 0 ? (duration * meta.bpm) / 60 : meta.bars && meta.bars > 0 ? meta.bars * Math.max(1, beatsPerBar) : 0
  if (!(loopBeats > 0)) return null
  const b = ((beatPos % loopBeats) + loopBeats) % loopBeats
  return (b / loopBeats) * duration
}

/** tracks.json から読む（おかしなものは捨てる） */
export function sanitizeMv(v: unknown): TrackMv | null | undefined {
  if (v === null) return null
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  if (typeof o.file !== 'string' || !o.file || o.file.includes('..')) return undefined
  const off = typeof o.offsetMs === 'number' && Number.isFinite(o.offsetMs) ? Math.round(Math.min(600000, Math.max(-600000, o.offsetMs))) : 0
  return { file: o.file, offsetMs: off }
}
