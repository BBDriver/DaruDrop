// テンポ伸縮のワーカー。音声スレッドとも画面とも別のスレッドで、つなぎの部分を前もって作る
import { RubberBandInterface } from 'rubberband-wasm'
import wasmDataUrl from 'rubberband-wasm/dist/rubberband.wasm?inline'
import { makeRubberBandStretch, stretchSoundTouch, type StretchFn } from './engines'
import type { StretchRequest, StretchResponse } from './protocol'

let rubberband: Promise<StretchFn> | null = null

async function loadRubberBand(): Promise<StretchFn> {
  // WASM は data: URL で埋め込んである（file:// から fetch できないため）
  const b64 = wasmDataUrl.slice(wasmDataUrl.indexOf(',') + 1)
  const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
  const api = await RubberBandInterface.initialize(await WebAssembly.compile(bin))
  return makeRubberBandStretch(api)
}

self.onmessage = async (ev: MessageEvent<StretchRequest>) => {
  const { jobId, engine, channels, sampleRate, plan } = ev.data
  try {
    const t0 = performance.now()
    const fn = engine === 'rubberband' ? await (rubberband ??= loadRubberBand()) : stretchSoundTouch
    const out = fn({ channels, sampleRate, plan })
    const res: StretchResponse = { jobId, ok: true, channels: out, ms: performance.now() - t0 }
    self.postMessage(res, { transfer: out.map((c) => c.buffer) })
  } catch (err) {
    const res: StretchResponse = { jobId, ok: false, error: String(err instanceof Error ? err.message : err) }
    self.postMessage(res)
  }
}
