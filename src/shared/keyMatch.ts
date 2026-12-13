// LIBRARY の MATCH 列：となりあう2曲の相性（キーのカメロット表記とテンポの差）。純粋な計算なので単体テストする。

export type MatchLevel = 'good' | 'near' | 'far' | 'tempo' | 'unknown'

export interface MatchResult {
  level: MatchLevel
  /** 画面に出す短い文字 */
  text: string
  /** マウスを乗せたときの説明 */
  note: string
}

/** カメロット表記（8A など）を数と A/B に分ける */
function parse(c: string | null): { n: number; m: 'A' | 'B' } | null {
  const r = c ? /^(\d{1,2})([AB])$/.exec(c) : null
  if (!r) return null
  const n = Number(r[1])
  return n >= 1 && n <= 12 ? { n, m: r[2] as 'A' | 'B' } : null
}

/** 時計回りの距離（1〜12 の輪） */
const ring = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 12
  return Math.min(d, 12 - d)
}

/**
 * 2曲の相性。テンポの差が maxPct を超えれば「テンポ差」。
 * キーは、同じ・となり（±1）・同じ数の A/B（平行調）を「良い」、±2 や 対角（±1 で A/B 違い）を「近い」、それ以外を「離れている」
 */
export function matchOf(
  a: { camelot: string | null; bpm: number | null },
  b: { camelot: string | null; bpm: number | null },
  maxPct: number,
): MatchResult {
  if (a.bpm && b.bpm) {
    const pct = (a.bpm / b.bpm - 1) * 100
    if (Math.abs(pct) > maxPct + 1e-9) {
      return { level: 'tempo', text: 'BPM差', note: `テンポの差 ${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%（TEMPO GAP の ${maxPct}% を超える。伸縮が大きく、音が荒れやすい）` }
    }
  }
  const x = parse(a.camelot)
  const y = parse(b.camelot)
  if (!x || !y) return { level: 'unknown', text: '—', note: 'キーが分からない' }
  const d = ring(x.n, y.n)
  const label = `${a.camelot} → ${b.camelot}`
  if (x.m === y.m && d === 0) return { level: 'good', text: '●', note: `${label}：同じキー` }
  if (x.m === y.m && d === 1) return { level: 'good', text: '●', note: `${label}：となりのキー（相性が良い）` }
  if (x.m !== y.m && d === 0) return { level: 'good', text: '●', note: `${label}：平行調（相性が良い）` }
  if ((x.m === y.m && d === 2) || (x.m !== y.m && d === 1)) return { level: 'near', text: '○', note: `${label}：少し離れている（使えることが多い）` }
  return { level: 'far', text: '▲', note: `${label}：キーが離れている（ぶつかりやすい）` }
}
