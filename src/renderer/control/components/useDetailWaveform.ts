// 細かい波形（約 5ms ごと）。TRACKS とトランジション編集で使う。最近の数曲だけ残す
import { useEffect, useState } from 'react'
import { computeWaveform, type WaveformData } from '../../audio/waveform'
import { player } from '../state/player'

const detailCache = new Map<string, WaveformData>()

export function useDetailWaveform(trackId: string | null): WaveformData | null {
  const [state, setState] = useState<{ id: string | null; data: WaveformData | null }>({
    id: trackId,
    data: trackId ? (detailCache.get(trackId) ?? null) : null,
  })
  useEffect(() => {
    if (!trackId) return
    const have = detailCache.get(trackId)
    if (have) {
      setState({ id: trackId, data: have })
      return
    }
    let alive = true
    player
      .loadTrackBuffer(trackId)
      .then((buf) => {
        const w = computeWaveform(buf, Math.max(2000, Math.round(buf.duration * 200)))
        detailCache.set(trackId, w)
        while (detailCache.size > 6) detailCache.delete(detailCache.keys().next().value!)
        if (alive) setState({ id: trackId, data: w })
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [trackId])
  return state.id === trackId ? state.data : null
}
