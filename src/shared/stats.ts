// 長く動かしたときの様子（F-7）の計算

export interface StatSample {
  /** 起動からの秒 */
  t: number
  memoryMb: number
}

/** 直近 window 秒の、1 時間あたりの増え方（MB/時）。点が少なければ null */
export function memoryTrend(samples: StatSample[], windowSec = 1800): number | null {
  if (samples.length < 6) return null
  const end = samples[samples.length - 1].t
  const pts = samples.filter((s) => s.t >= end - windowSec)
  if (pts.length < 6) return null
  const n = pts.length
  const mx = pts.reduce((a, p) => a + p.t, 0) / n
  const my = pts.reduce((a, p) => a + p.memoryMb, 0) / n
  let num = 0
  let den = 0
  for (const p of pts) {
    num += (p.t - mx) * (p.memoryMb - my)
    den += (p.t - mx) ** 2
  }
  return den > 0 ? (num / den) * 3600 : null
}
