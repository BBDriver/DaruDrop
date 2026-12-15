// タイムライン（TIMELINE）：曲の小節に、シェーダー・シーンを割り当てる（曲ごとに tracks.json に持つ）。
// 位置は拍グリッドの小節番号（0 が最初の1拍目の小節）で持つので、BPM を変えて鳴らしてもずれない。
// 割り当てていない小節はオートVJに任せる

/** 切り替え方：cut は一瞬、beat は1拍、bar は1小節かけてクロスフェード */
export type TimelineFade = 'cut' | 'beat' | 'bar'

export interface TimelineSegment {
  /** 始まりの小節（0 始まり） */
  start: number
  /** 長さ（小節） */
  bars: number
  /** シェーダーの id か scene:<id> */
  target: string
  fade: TimelineFade
  /** 切り替え方（V-7）。省略はクロスフェード。fade が cut なら使わない */
  style?: 'fade' | 'zoom' | 'glitch' | 'flash'
}

export const TIMELINE_MAX_SEGMENTS = 256

/** bar を含む区間（無ければ null） */
export function segmentAt(timeline: readonly TimelineSegment[] | null | undefined, bar: number): TimelineSegment | null {
  if (!timeline) return null
  for (const s of timeline) if (bar >= s.start && bar < s.start + s.bars) return s
  return null
}

/** 小節の頭で始まる区間を、ほかと重ならないように入れる（重なる所はほかの区間を削る・分ける） */
export function placeSegment(timeline: readonly TimelineSegment[], seg: TimelineSegment): TimelineSegment[] {
  const a = seg.start
  const b = seg.start + seg.bars
  const out: TimelineSegment[] = []
  for (const s of timeline) {
    const sa = s.start
    const sb = s.start + s.bars
    if (sb <= a || sa >= b) {
      out.push(s)
      continue
    }
    if (sa < a) out.push({ ...s, bars: a - sa })
    if (sb > b) out.push({ ...s, start: b, bars: sb - b })
  }
  out.push(seg)
  return out.sort((x, y) => x.start - y.start)
}

/** 区間を消す */
export function removeSegment(timeline: readonly TimelineSegment[], start: number): TimelineSegment[] {
  return timeline.filter((s) => s.start !== start)
}

/** 前後の区間にぶつからない範囲で、区間の始まりと長さを変える */
export function resizeSegment(timeline: readonly TimelineSegment[], start: number, newStart: number, newBars: number, minBar = 0): TimelineSegment[] {
  const i = timeline.findIndex((s) => s.start === start)
  if (i < 0) return [...timeline]
  const sorted = [...timeline].sort((x, y) => x.start - y.start)
  const k = sorted.findIndex((s) => s.start === start)
  const prevEnd = k > 0 ? sorted[k - 1].start + sorted[k - 1].bars : minBar
  const nextStart = k < sorted.length - 1 ? sorted[k + 1].start : Infinity
  let a = Math.max(prevEnd, Math.round(newStart))
  let b = Math.min(nextStart, Math.round(newStart) + Math.max(1, Math.round(newBars)))
  if (b - a < 1) {
    a = sorted[k].start
    b = a + sorted[k].bars
  }
  sorted[k] = { ...sorted[k], start: a, bars: b - a }
  return sorted
}

export function sanitizeTimeline(raw: unknown): TimelineSegment[] | undefined {
  if (raw === null) return []
  if (!Array.isArray(raw)) return undefined
  let out: TimelineSegment[] = []
  for (const r of raw.slice(0, TIMELINE_MAX_SEGMENTS)) {
    if (!r || typeof r !== 'object') continue
    const o = r as Record<string, unknown>
    if (typeof o.start !== 'number' || !Number.isFinite(o.start) || typeof o.bars !== 'number' || !Number.isFinite(o.bars)) continue
    if (typeof o.target !== 'string' || !o.target) continue
    const fade: TimelineFade = o.fade === 'cut' || o.fade === 'beat' || o.fade === 'bar' ? o.fade : 'cut'
    const style = o.style === 'zoom' || o.style === 'glitch' || o.style === 'flash' ? o.style : undefined
    out = placeSegment(out, { start: Math.round(o.start), bars: Math.max(1, Math.min(4096, Math.round(o.bars))), target: o.target, fade, ...(style ? { style } : {}) })
  }
  return out
}

/**
 * 空いている小節を埋める（G-4 の FILL）。空きは phrase 小節の区切りで分け、targets を順に繰り返して置く。
 * 置いてある区間は変えない。totalBars は曲の小節の数
 */
export function fillGaps(timeline: readonly TimelineSegment[], totalBars: number, targets: readonly string[], phrase = 8, fade: TimelineFade = 'bar'): TimelineSegment[] {
  if (targets.length === 0 || totalBars <= 0) return [...timeline]
  const used = new Array<boolean>(totalBars).fill(false)
  for (const s of timeline) for (let b = Math.max(0, s.start); b < Math.min(totalBars, s.start + s.bars); b++) used[b] = true
  const add: TimelineSegment[] = []
  let k = 0
  let b = 0
  while (b < totalBars && timeline.length + add.length < TIMELINE_MAX_SEGMENTS) {
    if (used[b]) {
      b++
      continue
    }
    const end = Math.min(totalBars, (Math.floor(b / phrase) + 1) * phrase)
    let e = b
    while (e < end && !used[e]) e++
    add.push({ start: b, bars: e - b, target: targets[k++ % targets.length], fade })
    b = e
  }
  return [...timeline, ...add].sort((x, y) => x.start - y.start)
}

/** FILL で繰り返すもの：置いてある区間の対象（出てきた順、重複なし）。何も置いていなければ fallback */
export function fillTargets(timeline: readonly TimelineSegment[], fallback: string | null): string[] {
  const out: string[] = []
  for (const s of [...timeline].sort((x, y) => x.start - y.start)) if (!out.includes(s.target)) out.push(s.target)
  return out.length ? out : fallback ? [fallback] : []
}

/** 切り替え方 → クロスフェードの秒 */
export function timelineFadeSec(fade: TimelineFade, bpm: number, beatsPerBar: number): number {
  const spb = 60 / Math.max(1, bpm)
  return fade === 'cut' ? 0 : fade === 'beat' ? spb : spb * Math.max(1, beatsPerBar)
}
