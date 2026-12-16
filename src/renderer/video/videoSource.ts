// 動画のコマの一覧（どのコマがファイルのどこにあるか）を用意する。
// VJ 用に作り直した動画があればその目次を、無ければ元の MP4 の目次（moov）を mp4box.js で読む
import { createFile, DataStream, Endianness, MP4BoxBuffer, type ISOFile } from 'mp4box'
import { assetUrl, MEDIA_SCHEME } from '@shared/ipc'
import { base64ToBytes, isMp4Like, proxyFileName, tableFromProxy, withByTime, type FrameTable, type ProxyIndex, type VideoVariant } from '@shared/videoCache'

export interface VideoSource {
  file: string
  /** コマのデータを読む URL（Range で読む） */
  url: string
  /** 作り直した動画か、元のファイルか */
  kind: 'proxy' | 'source'
  variant: VideoVariant | null
  codec: string
  description: Uint8Array | undefined
  width: number
  height: number
  table: FrameTable
}

const cache = new Map<string, Promise<VideoSource | null>>()

/** 作り直しが終わったら、次に使うときは新しい方を読む */
let listening = false
function listen(): void {
  if (listening) return
  listening = true
  window.daru.videoCache.onChanged((file) => {
    for (const k of [...cache.keys()]) if (file === '*' || k.startsWith(file + '|')) cache.delete(k)
    for (const cb of changeListeners) cb(file)
  })
}
const changeListeners = new Set<(file: string) => void>()
export function onSourceChanged(cb: (file: string) => void): () => void {
  listen()
  changeListeners.add(cb)
  return () => changeListeners.delete(cb)
}

/** 動画のコマの一覧（MP4 系でなければ null：<video> に任せる） */
export function openVideoSource(file: string, variant: VideoVariant): Promise<VideoSource | null> {
  listen()
  const k = `${file}|${variant}`
  let p = cache.get(k)
  if (!p) {
    p = load(file, variant).catch((e) => {
      console.warn(`[video] 目次を読めません：${file}`, e)
      cache.delete(k)
      return null
    })
    cache.set(k, p)
  }
  return p
}

async function load(file: string, variant: VideoVariant): Promise<VideoSource | null> {
  if (!isMp4Like(file)) return null
  const st = await window.daru.videoCache.status(file)
  // プレビュー用が無ければ出力用でもよい
  const use: VideoVariant | null = st?.ready[variant] ? variant : st?.ready.full ? 'full' : null
  if (st && use) {
    const res = await fetch(`${MEDIA_SCHEME}://vcache/${proxyFileName(st.key, use, 'json')}`)
    if (res.ok) {
      const ix = (await res.json()) as ProxyIndex
      return {
        file,
        url: `${MEDIA_SCHEME}://vcache/${proxyFileName(st.key, use, 'bin')}`,
        kind: 'proxy',
        variant: use,
        codec: ix.codec,
        description: ix.description ? base64ToBytes(ix.description) : undefined,
        width: ix.width,
        height: ix.height,
        table: tableFromProxy(ix),
      }
    }
  }
  return openMp4(file)
}

/** バイト列を Range で読む */
export async function readRange(url: string, start: number, end: number): Promise<Uint8Array> {
  const res = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` } })
  if (!res.ok && res.status !== 206) throw new Error(`${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

/** 元の MP4 の目次を読む（ファイルの先頭から箱の見出しだけ辿り、moov だけを読む） */
export async function openMp4(file: string): Promise<VideoSource | null> {
  const url = assetUrl(file)
  const mp4: ISOFile = createFile()
  let info: Parameters<NonNullable<ISOFile['onReady']>>[0] | null = null
  mp4.onReady = (i) => (info = i)
  mp4.onError = (m: string) => console.warn('[video] mp4box', m)
  // 箱の見出し（8〜16 バイト）を順に読んで、moov を探す
  let pos = 0
  for (let n = 0; n < 64 && !info; n++) {
    const h = await readRange(url, pos, pos + 16)
    if (h.length < 8) break
    const dv = new DataView(h.buffer, h.byteOffset, h.byteLength)
    let size = dv.getUint32(0)
    const type = String.fromCharCode(h[4], h[5], h[6], h[7])
    if (size === 1) size = Number(dv.getBigUint64(8))
    if (size < 8) break
    if (type === 'ftyp' || type === 'moov') {
      const body = await readRange(url, pos, pos + size)
      mp4.appendBuffer(MP4BoxBuffer.fromArrayBuffer(body.slice().buffer, pos))
    }
    if (type === 'moov') break
    pos += size
  }
  mp4.flush()
  if (!info) return null
  const vt = (info as { videoTracks: { id: number; codec: string; video?: { width: number; height: number } }[]; duration: number; timescale: number }).videoTracks[0]
  if (!vt) return null
  const trak = mp4.getTrackById(vt.id)
  // 表示の開始のずらし（edit list）：B フレームのある動画は、最初のコマが 0 秒に来るようにずらしてある（<video> と同じ時刻にする）
  const elst = (trak as unknown as { edts?: { elst?: { entries?: { media_time: number }[] } } }).edts?.elst?.entries?.find((e) => e.media_time >= 0)
  const ts0 = trak.samples?.[0]?.timescale || 1
  const shift = elst ? elst.media_time / ts0 : 0
  const samples = (trak.samples ?? []).map((s) => ({ cts: s.cts / s.timescale - shift, dur: s.duration / s.timescale, offset: s.offset, size: s.size, key: s.is_sync }))
  if (!samples.length) return null
  const end = Math.max(...samples.map((s) => s.cts + s.dur))
  return {
    file,
    url,
    kind: 'source',
    variant: null,
    codec: vt.codec,
    description: descriptionOf(trak),
    width: vt.video?.width ?? 0,
    height: vt.video?.height ?? 0,
    table: withByTime(samples, end),
  }
}

/** avcC・hvcC など、解き手に渡す設定（箱の見出し 8 バイトを除く） */
function descriptionOf(trak: ReturnType<ISOFile['getTrackById']>): Uint8Array | undefined {
  const entries = (trak.mdia?.minf?.stbl?.stsd?.entries ?? []) as unknown as Record<string, { write(s: DataStream): void } | undefined>[]
  for (const entry of entries) {
    const box = entry.avcC ?? entry.hvcC ?? entry.vpcC ?? entry.av1C
    if (box) {
      const stream = new DataStream(undefined, 0, Endianness.BIG_ENDIAN)
      box.write(stream)
      return new Uint8Array(stream.buffer as ArrayBuffer, 8)
    }
  }
  return undefined
}
