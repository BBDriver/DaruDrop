// キーと色（V-6）：曲のキー（カメロットの番号）を色相の輪に当てはめ、3 色を u_keyColor[3] で渡す。
// 相性のよいキー（となりの番号）は近い色になるので、つなぎでも色が自然に移る。
import { camelot } from './beatDetect'

/** キーが分からないときの 3 色（白・灰・薄い青） */
export const NEUTRAL_KEY_COLORS: number[] = [0.9, 0.9, 0.9, 0.45, 0.45, 0.5, 0.6, 0.75, 1.0]

/** カメロットの番号（1〜12）の色相（度）。8 が赤寄りにならないよう回してある */
export const keyHue = (n: number): number => (((n - 1) * 30 + 200) % 360 + 360) % 360

function hsl(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number): number => (n + h / 30) % 12
  const a = s * Math.min(l, 1 - l)
  const f = (n: number): number => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)))
  return [f(0), f(8), f(4)]
}

/** キー（"Am"・"8A" など）→ 9 個の数（3 色 × RGB、0〜1）。主色・となりの暗い色・反対側の明るい色。短調（A）は暗め */
export function keyColors(key: string | null | undefined): number[] {
  if (!key) return [...NEUTRAL_KEY_COLORS]
  const cam = /^(\d{1,2})([AB])$/i.test(key.trim()) ? key.trim().toUpperCase() : camelot(key)
  const m = cam ? /^(\d{1,2})([AB])$/.exec(cam) : null
  if (!m) return [...NEUTRAL_KEY_COLORS]
  const n = Number(m[1])
  if (n < 1 || n > 12) return [...NEUTRAL_KEY_COLORS]
  const minor = m[2] === 'A'
  const h = keyHue(n)
  return [...hsl(h, 0.75, minor ? 0.45 : 0.55), ...hsl((h + 30) % 360, 0.7, minor ? 0.3 : 0.4), ...hsl((h + 330) % 360, 0.8, minor ? 0.65 : 0.75)]
}
