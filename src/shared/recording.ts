// MIX の録音（F-1）の、データの形と純粋な計算（WAV の頭・曲の一覧 .cue・ファイル名・音の変換）。

export type RecordBits = 16 | 24

/** 録音中の曲の区切り（.cue に書く） */
export interface RecordMark {
  /** 録音の頭からの秒 */
  sec: number
  title: string
  artist: string
}

/** 録音の状態（メイン → 画面） */
export interface RecordStatus {
  recording: boolean
  /** 書いているファイル（録音していないときは最後に書いたファイル） */
  path: string | null
  /** 書いた秒 */
  seconds: number
  bytes: number
  /** 止まった理由（空き容量・書けないなど）。ふつうに止めたときは null */
  stoppedReason: string | null
}

/** 空きがこれより少なくなったら止める */
export const RECORD_MIN_FREE_BYTES = 2 * 1024 ** 3
/** 頭の大きさ（44 バイトの WAV の頭） */
export const WAV_HEADER_BYTES = 44

/** WAV の頭。dataBytes は音の部分の大きさ（書きながら直す） */
export function wavHeader(sampleRate: number, channels: number, bits: RecordBits, dataBytes: number): Uint8Array {
  const b = new ArrayBuffer(WAV_HEADER_BYTES)
  const v = new DataView(b)
  const str = (o: number, s: string): void => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i))
  }
  const blockAlign = channels * (bits / 8)
  str(0, 'RIFF')
  v.setUint32(4, 36 + dataBytes, true)
  str(8, 'WAVE')
  str(12, 'fmt ')
  v.setUint32(16, 16, true)
  v.setUint16(20, 1, true)
  v.setUint16(22, channels, true)
  v.setUint32(24, sampleRate, true)
  v.setUint32(28, sampleRate * blockAlign, true)
  v.setUint16(32, blockAlign, true)
  v.setUint16(34, bits, true)
  str(36, 'data')
  v.setUint32(40, dataBytes, true)
  return new Uint8Array(b)
}

/** 左右に分かれた Float32 を、交互に並べた整数の PCM（リトルエンディアン）にする。範囲外は丸め、NaN は 0 */
export function encodePcm(left: Float32Array, right: Float32Array, bits: RecordBits): Uint8Array {
  const n = Math.min(left.length, right.length)
  const bytes = bits / 8
  const out = new Uint8Array(n * 2 * bytes)
  const max = bits === 16 ? 32767 : 8388607
  let o = 0
  for (let i = 0; i < n; i++) {
    for (const ch of [left, right]) {
      let s = ch[i]
      if (!(s === s)) s = 0
      s = s < -1 ? -1 : s > 1 ? 1 : s
      let x = Math.round(s * max)
      if (x < 0) x += bits === 16 ? 0x10000 : 0x1000000
      out[o++] = x & 0xff
      out[o++] = (x >> 8) & 0xff
      if (bits === 24) out[o++] = (x >> 16) & 0xff
    }
  }
  return out
}

/** 1 秒あたりのバイト数 */
export const bytesPerSecond = (sampleRate: number, bits: RecordBits): number => sampleRate * 2 * (bits / 8)

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** 録音のファイル名（拡張子なし）。ファイル名に使えない文字は _ にする */
export function recordFileStem(date: Date, playlistName: string | null): string {
  const d = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}_${pad2(date.getHours())}${pad2(date.getMinutes())}`
  const name = (playlistName ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 60)
  return name ? `DaruDrop_${d}_${name}` : `DaruDrop_${d}`
}

/** .cue の時刻（分:秒:フレーム。1 秒 75 フレーム） */
export function cueTime(sec: number): string {
  const f = Math.max(0, Math.round(sec * 75))
  return `${pad2(Math.floor(f / 75 / 60))}:${pad2(Math.floor(f / 75) % 60)}:${pad2(f % 75)}`
}

const cueStr = (s: string): string => s.replace(/"/g, "'")

/** 曲の一覧（.cue）。同じ秒に重なった区切りは後のものだけ残す */
export function buildCue(wavFileName: string, title: string, marks: RecordMark[]): string {
  const sorted = [...marks].sort((a, b) => a.sec - b.sec)
  const uniq: RecordMark[] = []
  for (const m of sorted) {
    if (uniq.length && Math.abs(uniq[uniq.length - 1].sec - m.sec) < 0.5) uniq[uniq.length - 1] = m
    else uniq.push(m)
  }
  if (uniq.length === 0 || uniq[0].sec > 0.5) uniq.unshift({ sec: 0, title: '(start)', artist: '' })
  else uniq[0] = { ...uniq[0], sec: 0 }
  const lines = [`TITLE "${cueStr(title)}"`, 'PERFORMER "DaruDrop"', `FILE "${cueStr(wavFileName)}" WAVE`]
  uniq.forEach((m, i) => {
    lines.push(`  TRACK ${pad2(i + 1)} AUDIO`)
    lines.push(`    TITLE "${cueStr(m.title)}"`)
    if (m.artist) lines.push(`    PERFORMER "${cueStr(m.artist)}"`)
    lines.push(`    INDEX 01 ${cueTime(m.sec)}`)
  })
  return lines.join('\r\n') + '\r\n'
}
