// テンポ伸縮のワーカー。音声スレッドとも画面とも別のスレッドで、つなぎの部分を前もって作る
import { RubberBandInterface } from 'rubberband-wasm'
import wasmBase64 from 'virtual:wasm-base64/rubberband-wasm/dist/rubberband.wasm'
import { makeRubberBandStretch, sanitize, stretchSoundTouch, type StretchFn } from './engines'
import type { StretchRequest, StretchResponse } from './protocol'

let rubberband: Promise<StretchFn> | null = null

async function loadRubberBand(): Promise<StretchFn> {
  // WASM は base64 で埋め込んである（file:// から fetch できないため。electron.vite.config.ts）
  const bin = Uint8Array.from(atob(wasmBase64), (c) => c.charCodeAt(0))
  const api = await RubberBandInterface.initialize(await WebAssembly.compile(bin))
  return makeRubberBandStretch(api)
}

self.onmessage = async (ev: MessageEvent<StretchRequest>) => {
  const { jobId, engine, channels, sampleRate, plan, progressive } = ev.data
  try {
    const t0 = performance.now()
    const fn = engine === 'rubberband' ? await (rubberband ??= loadRubberBand()) : stretchSoundTouch
    const onChunk = progressive
      ? (chunk: Float32Array[], at: number): void => {
          sanitize(chunk)
          const msg: StretchResponse = { jobId, chunk: true, channels: chunk, at }
          self.postMessage(msg, { transfer: chunk.map((c) => c.buffer) })
        }
      : undefined
    const out = fn({ channels, sampleRate, plan, onChunk })
    sanitize(out)
    const res: StretchResponse = { jobId, ok: true, channels: out, ms: performance.now() - t0 }
    self.postMessage(res, { transfer: out.map((c) => c.buffer) })
  } catch (err) {
    const res: StretchResponse = { jobId, ok: false, error: String(err instanceof Error ? err.message : err) }
    self.postMessage(res)
  }
}
