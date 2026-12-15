// 曲順のおまかせ（F-4）：キーの相性（カメロット）と BPM の近さで、つなぎやすい順に並べる。先頭の曲は動かさない
import { camelot } from './beatDetect'

export interface OrderItem {
  id: string
  bpm: number | null
  key: string | null
}

/** カメロットの番号と A/B（分からなければ null） */
function cam(key: string | null): { n: number; ab: string } | null {
  const c = key ? camelot(key) : null
  const m = c ? /^(\d{1,2})([AB])$/.exec(c) : null
  return m ? { n: Number(m[1]), ab: m[2] } : null
}

/** キーの遠さ：同じ 0、となりの番号・同じ番号の A/B は 1、それより先は輪の上の距離＋A/B の違い。分からなければ 2 */
export function keyDistance(a: string | null, b: string | null): number {
  const x = cam(a)
  const y = cam(b)
  if (!x || !y) return 2
  const d = Math.abs(x.n - y.n) % 12
  const ring = Math.min(d, 12 - d)
  if (x.ab === y.ab) return ring
  return ring === 0 ? 1 : ring + 1
}

/** BPM の遠さ：倍・半分も同じテンポとみなす。分からなければ 8 */
export function bpmDistance(a: number | null, b: number | null): number {
  if (!a || !b) return 8
  return Math.min(Math.abs(a - b), Math.abs(a - b * 2), Math.abs(a * 2 - b))
}

/** つなぎにくさ（小さいほどつなぎやすい） */
export const pairCost = (a: OrderItem, b: OrderItem): number => keyDistance(a.key, b.key) * 3 + bpmDistance(a.bpm, b.bpm) / 2

/** 先頭を残して、毎回いちばんつなぎやすい曲を次に選ぶ（同じなら元の順を優先） */
export function autoOrder(items: OrderItem[]): string[] {
  if (items.length <= 2) return items.map((i) => i.id)
  const rest = items.slice(1)
  const out = [items[0]]
  while (rest.length > 0) {
    const cur = out[out.length - 1]
    let best = 0
    let bestCost = Infinity
    rest.forEach((c, i) => {
      const cost = pairCost(cur, c)
      if (cost < bestCost - 1e-9) {
        bestCost = cost
        best = i
      }
    })
    out.push(rest.splice(best, 1)[0])
  }
  return out.map((i) => i.id)
}

/** 並びの全体のつなぎにくさ（並べた結果の表示用） */
export function orderCost(items: OrderItem[]): number {
  let s = 0
  for (let i = 1; i < items.length; i++) s += pairCost(items[i - 1], items[i])
  return s
}
