// VJ 用に作り直す：元の動画を解いて、キーフレーム 0.5 秒おきの H.264 に作り直す（出力用と、540p のプレビュー用）。
// 飛ぶときに解き直すのが最大 0.5 秒分で済むので、途切れずに追いつける。元のファイルは読むだけ
import { bytesToBase64, PREVIEW_HEIGHT, PROXY_KEY_INTERVAL_SEC, type ProxyFrame, type ProxyIndex, type VideoVariant } from '@shared/videoCache'
import { openMp4, readRange } from './videoSource'

/** まとめて書き出す大きさ */
const WRITE_CHUNK = 4 * 1024 * 1024
/** 一度に読む大きさ（元の動画） */
const READ_CHUNK = 4 * 1024 * 1024
/** 作り直す速さの上限（再生の何倍か）。出力の描画を邪魔しないように抑える */
const MAX_SPEED = 3

const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2)
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

export type TranscodeResult = 'ready' | 'unsupported'

interface Out {
  variant: VideoVariant
  width: number
  height: number
  encoder: VideoEncoder
  token: string
  frames: ProxyFrame[]
  pending: Uint8Array[]
  pendingSize: number
  written: number
  codec: string
  description: string
  write: Promise<void>
  error: unknown
}

/** 使えるエンコードの設定を探す（高い方から） */
async function encoderConfig(width: number, height: number, bitrate: number, framerate: number): Promise<VideoEncoderConfig | null> {
  for (const codec of ['avc1.640033', 'avc1.64002a', 'avc1.4d0033', 'avc1.42e033']) {
    for (const hw of ['prefer-hardware', 'no-preference'] as const) {
      const c: VideoEncoderConfig = { codec, width, height, bitrate, framerate, hardwareAcceleration: hw, avc: { format: 'avc' }, latencyMode: 'quality' }
      try {
        if ((await VideoEncoder.isConfigSupported(c)).supported) return c
      } catch {
        // 次を試す
      }
    }
  }
  return null
}

export async function transcode(file: string, onProgress: (p: number) => void, isCancelled: () => boolean): Promise<TranscodeResult> {
  const src = await openMp4(file)
  if (!src || !src.width || !src.height) return 'unsupported'
  const decCfg: VideoDecoderConfig = { codec: src.codec, description: src.description, hardwareAcceleration: 'prefer-software' }
  if (!(await VideoDecoder.isConfigSupported(decCfg)).supported) return 'unsupported'

  const total = src.table.samples.length
  const duration = src.table.duration
  const fps = total / Math.max(0.001, duration)
  const gop = Math.max(1, Math.round(fps * PROXY_KEY_INTERVAL_SEC))
  const srcBytes = src.table.samples.reduce((a, s) => a + s.size, 0)
  const srcBitrate = (srcBytes * 8) / Math.max(0.001, duration)

  const fullW = even(src.width)
  const fullH = even(src.height)
  const prevH = Math.min(fullH, PREVIEW_HEIGHT)
  const prevW = even((src.width * prevH) / src.height)
  const sizes: { variant: VideoVariant; w: number; h: number; bitrate: number }[] = [
    { variant: 'full', w: fullW, h: fullH, bitrate: Math.min(40e6, Math.max(10e6, srcBitrate * 2.5)) },
    { variant: 'prev', w: prevW, h: prevH, bitrate: 3e6 },
  ]

  const outs: Out[] = []
  const cleanup = async (): Promise<void> => {
    for (const o of outs) {
      try {
        if (o.encoder.state !== 'closed') o.encoder.close()
      } catch {
        // 閉じてある
      }
      await window.daru.videoCache.abort(o.token).catch(() => {})
    }
  }

  for (const s of sizes) {
    const cfg = await encoderConfig(s.w, s.h, s.bitrate, fps)
    if (!cfg) {
      await cleanup()
      return 'unsupported'
    }
    const token = await window.daru.videoCache.begin(file, s.variant)
    const o: Out = {
      variant: s.variant,
      width: s.w,
      height: s.h,
      token,
      frames: [],
      pending: [],
      pendingSize: 0,
      written: 0,
      codec: cfg.codec,
      description: '',
      write: Promise.resolve(),
      error: null,
      encoder: null as unknown as VideoEncoder,
    }
    o.encoder = new VideoEncoder({
      output: (chunk, meta) => {
        const desc = meta?.decoderConfig?.description
        if (desc && !o.description) {
          const b = ArrayBuffer.isView(desc) ? new Uint8Array(desc.buffer, desc.byteOffset, desc.byteLength) : new Uint8Array(desc as ArrayBuffer)
          o.description = bytesToBase64(b)
        }
        if (meta?.decoderConfig?.codec) o.codec = meta.decoderConfig.codec
        const data = new Uint8Array(chunk.byteLength)
        chunk.copyTo(data)
        o.frames.push([chunk.timestamp, chunk.duration ?? 0, o.written + o.pendingSize, data.length, chunk.type === 'key' ? 1 : 0])
        o.pending.push(data)
        o.pendingSize += data.length
        if (o.pendingSize >= WRITE_CHUNK) flush(o)
      },
      error: (e) => (o.error = e),
    })
    o.encoder.configure(cfg)
    outs.push(o)
  }

  function flush(o: Out): void {
    if (!o.pendingSize) return
    const buf = new Uint8Array(o.pendingSize)
    let p = 0
    for (const b of o.pending) {
      buf.set(b, p)
      p += b.length
    }
    o.written += o.pendingSize
    o.pending = []
    o.pendingSize = 0
    o.write = o.write.then(() => window.daru.videoCache.append(o.token, buf))
  }

  // プレビュー用に縮める
  const canvas = new OffscreenCanvas(prevW, prevH)
  const g = canvas.getContext('2d')!
  let frameNo = 0
  let decodeError: unknown = null
  const decoder = new VideoDecoder({
    output: (frame) => {
      try {
        const key = frameNo % gop === 0
        outs[0].encoder.encode(frame, { keyFrame: key })
        g.drawImage(frame, 0, 0, prevW, prevH)
        const small = new VideoFrame(canvas, { timestamp: frame.timestamp, duration: frame.duration ?? undefined })
        outs[1].encoder.encode(small, { keyFrame: key })
        small.close()
        frameNo++
      } finally {
        frame.close()
      }
    },
    error: (e) => (decodeError = e),
  })
  decoder.configure(decCfg)

  const started = performance.now()
  try {
    // 解く順に、まとめて読んで渡す
    const samples = src.table.samples
    let i = 0
    while (i < samples.length) {
      if (isCancelled()) throw new Error('cancelled')
      let j = i
      const start = samples[i].offset
      let end = start + samples[i].size
      while (j + 1 < samples.length && samples[j + 1].offset >= start && samples[j + 1].offset + samples[j + 1].size - start <= READ_CHUNK) {
        j++
        end = Math.max(end, samples[j].offset + samples[j].size)
      }
      const bytes = await readRange(src.url, start, end)
      for (let k = i; k <= j; k++) {
        const s = samples[k]
        // 詰まらないように待つ（解き手・作り手の列が長いとき・速すぎるとき）
        while (decoder.decodeQueueSize > 8 || outs.some((o) => o.encoder.encodeQueueSize > 6)) await sleep(2)
        const ahead = frameNo / fps - ((performance.now() - started) / 1000) * MAX_SPEED
        if (ahead > 0) await sleep(ahead * 1000)
        if (decodeError) throw decodeError
        for (const o of outs) if (o.error) throw o.error
        decoder.decode(new EncodedVideoChunk({ type: s.key ? 'key' : 'delta', timestamp: Math.round(s.cts * 1e6), duration: Math.round(s.dur * 1e6), data: bytes.subarray(s.offset - start, s.offset - start + s.size) }))
      }
      i = j + 1
      onProgress(Math.min(0.99, i / total))
    }
    await decoder.flush()
    for (const o of outs) await o.encoder.flush()
    if (decodeError) throw decodeError
    for (const o of outs) if (o.error) throw o.error
    for (const o of outs) {
      flush(o)
      await o.write
      // 長さが入っていないコマは、次のコマとの差にする
      const fr = o.frames
      fr.sort((a, b) => a[0] - b[0])
      for (let k = 0; k < fr.length; k++) if (!fr[k][1]) fr[k][1] = k + 1 < fr.length ? fr[k + 1][0] - fr[k][0] : Math.round(1e6 / fps)
      // 位置の順（書いた順）に戻す（作り直した動画は B フレームが無いので、時刻の順＝解く順）
      fr.sort((a, b) => a[2] - b[2])
      const ix: ProxyIndex = { version: 1, codec: o.codec, description: o.description, width: o.width, height: o.height, duration, frames: fr }
      await window.daru.videoCache.finish(o.token, file, JSON.stringify(ix))
    }
    onProgress(1)
    return 'ready'
  } catch (e) {
    await cleanup()
    throw e
  } finally {
    if (decoder.state !== 'closed') decoder.close()
    for (const o of outs) if (o.encoder.state !== 'closed') o.encoder.close()
  }
}
