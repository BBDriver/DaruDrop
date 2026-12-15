// 素材の入れ替え（L-7）の合図。オートVJが切り替えたときに鳴らし、出力と LIVE のプレビューが受け取る
export type SwapReason = 'switch' | 'rise'

type Listener = (reason: SwapReason) => void
const listeners = new Set<Listener>()

export function emitLayerSwap(reason: SwapReason): void {
  for (const l of listeners) l(reason)
}

export function onLayerSwap(l: Listener): () => void {
  listeners.add(l)
  return () => listeners.delete(l)
}
