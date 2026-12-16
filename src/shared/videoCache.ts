// VJ 用に作り直した動画（キーフレーム 0.5 秒おき）と、コマを時刻で選ぶための純粋な計算。
// 作り直した動画は「コマのデータを並べた .bin」と「目次の .json」で、アプリが自分で読むだけの形

/** 作り直す種類：出力用（元の大きさ）と、操作画面のプレビュー用（540p） */
export type VideoVariant = 'full' | 'prev'
export const VIDEO_VARIANTS: VideoVariant[] = ['full', 'prev']

/** キーフレームの間隔（秒）。飛ぶときに解き直すのは最大でこの長さ分 */
export const PROXY_KEY_INTERVAL_SEC = 0.5
/** プレビュー用の高さ */
export const PREVIEW_HEIGHT = 540

/** 目次の1コマ：[表示する時刻 µs, 長さ µs, .bin の中の位置, 大きさ, キーフレームなら 1]（解く順） */
export type ProxyFrame = [number, number, number, number, 0 | 1]

/** 目次（.json） */
export interface ProxyIndex {
  version: 1
  codec: string
  /** avcC など（base64） */
  description: string
  width: number
  height: number
  /** 秒 */
  duration: number
  frames: ProxyFrame[]
}

/** 作り直しの状態（素材の相対パスごと） */
export interface VideoCacheStatus {
  /** 素材の中身（パス・大きさ・更新時刻）から作る鍵。作り直した動画の名前に使う */
  key: string
  ready: Record<VideoVariant, boolean>
}

/** 作り直しの進み具合（画面に出す） */
export interface VideoCacheProgress {
  file: string
  state: 'queued' | 'working' | 'ready' | 'failed' | 'unsupported'
  /** 0〜1 */
  progress: number
  message?: string
}

/** 作り直した動画のファイル名（鍵・種類・.bin か .json）。これ以外の名前は読ませない */
export const proxyFileName = (key: string, variant: VideoVariant, ext: 'bin' | 'json'): string => `${key}.${variant}.${ext}`
export const PROXY_FILE_RE = /^[0-9a-f]{16}\.(full|prev)\.(bin|json)$/

/** 解く・選ぶのに使う、コマの一覧（秒） */
export interface FrameTable {
  /** 解く順のコマ */
  samples: { cts: number; dur: number; offset: number; size: number; key: boolean }[]
  /** 表示する順（cts の小さい順）の、samples の番号 */
  byTime: number[]
  duration: number
}

/** 目次からコマの一覧を作る */
export function tableFromProxy(ix: ProxyIndex): FrameTable {
  const samples = ix.frames.map(([cts, dur, offset, size, key]) => ({ cts: cts / 1e6, dur: dur / 1e6, offset, size, key: key === 1 }))
  return withByTime(samples, ix.duration)
}

export function withByTime(samples: FrameTable['samples'], duration: number): FrameTable {
  const byTime = samples.map((_, i) => i).sort((a, b) => samples[a].cts - samples[b].cts)
  return { samples, byTime, duration }
}

/** 時刻 t（秒）に出すコマ（表示する順の番号）。t より前で一番新しいもの。最初のコマより前なら 0 */
export function frameIndexAt(t: FrameTable, sec: number): number {
  const { byTime, samples } = t
  let lo = 0
  let hi = byTime.length - 1
  if (hi < 0) return -1
  if (sec < samples[byTime[0]].cts) return 0
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (samples[byTime[mid]].cts <= sec + 1e-6) lo = mid
    else hi = mid - 1
  }
  return lo
}

/**
 * 時刻 t のコマを出すために、解き始める所（解く順の番号）。t のコマより前（解く順）で一番近いキーフレーム。
 * B フレームがあると表示の順と解く順が違うので、t のコマを解く順で探してから戻る
 */
export function keyIndexFor(t: FrameTable, sec: number): number {
  const fi = frameIndexAt(t, sec)
  if (fi < 0) return 0
  let i = t.byTime[fi]
  while (i > 0 && !t.samples[i].key) i--
  return i
}

/**
 * 繰り返す動画：0〜長さ の目標を、つながった時刻（何周目か込み）にする。
 * 今の位置 near に一番近い周を選ぶので、終わりから頭へ戻るときも「次の周の頭」として続けて流れる
 */
export function unwrapLoop(target: number, near: number, duration: number): number {
  if (!(duration > 0)) return target
  const k = Math.round((near - target) / duration)
  return target + k * duration
}

/** つながった時刻を、その周の中の時刻と何周目かに分ける */
export function splitLoop(u: number, duration: number): { lap: number; t: number } {
  if (!(duration > 0)) return { lap: 0, t: u }
  const lap = Math.floor(u / duration)
  return { lap, t: u - lap * duration }
}

/**
 * 今の流れのまま追えるか（飛ばずに解き進めて間に合うか）。目標が今出している所より少し前（戻り）や、
 * 解き終わっている所よりずっと先なら、新しい位置から解き直す（その間は今の流れを続ける）
 */
export function needsJump(shown: number, decodedTo: number, target: number, rate: number): boolean {
  if (target < shown - 0.25) return true
  // 解き終わった所より先：解き進めて追いつくまで何も出せなくなるので、新しい位置から解き直し、その間は今の流れを続ける。
  // ふつうに流しているときは、解き終わった所は目標より 0.4 秒ほど先にあるので、ここには来ない
  return target > Math.max(shown, decodedTo) + 0.25 * Math.max(1, rate)
}

/** 素材の動画が MP4 系か（作り直し・自前で解く対象）。それ以外は <video> に任せる */
export const isMp4Like = (file: string): boolean => /\.(mp4|m4v|mov)$/i.test(file)

/** base64 ⇔ バイト列（画面でもメインでも使う） */
export function bytesToBase64(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000))
  return btoa(s)
}
export function base64ToBytes(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}
