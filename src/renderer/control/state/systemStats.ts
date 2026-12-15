// 長く動かしたときの様子（F-7）。10 秒ごとにメモリを測って、直近 2 時間を覚えておく
import { create } from 'zustand'
import { player } from './player'

import type { StatSample } from '@shared/stats'

interface SystemStats {
  samples: StatSample[]
  /** 操作画面の JS のメモリ（MB）。測れなければ null */
  heapMb: number | null
  processes: number
  silenceEvents: number
}

const MAX = 720
export const useSystemStats = create<SystemStats>(() => ({ samples: [], heapMb: null, processes: 0, silenceEvents: 0 }))

async function sample(): Promise<void> {
  try {
    const r = await window.daru.systemStats()
    const mem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory
    const s = useSystemStats.getState()
    const samples = [...s.samples, { t: performance.now() / 1000, memoryMb: r.memoryMb }].slice(-MAX)
    useSystemStats.setState({
      samples,
      processes: r.processes,
      heapMb: mem ? Math.round(mem.usedJSHeapSize / 1048576) : null,
      silenceEvents: player.silenceEvents,
    })
  } catch { /* 測れなくても続ける */ }
}

let started = false
export function startSystemStats(): void {
  if (started) return
  started = true
  void sample()
  window.setInterval(() => void sample(), 10_000)
}

