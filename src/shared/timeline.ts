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
    out = placeSegment(out, { start: Math.round(o.start), bars: Math.max(1, Math.min(4096, Math.round(o.bars))), target: o.target, fade })
  }
  return out
}

/** 切り替え方 → クロスフェードの秒 */
export function timelineFadeSec(fade: TimelineFade, bpm: number, beatsPerBar: number): number {
  const spb = 60 / Math.max(1, bpm)
  return fade === 'cut' ? 0 : fade === 'beat' ? spb : spb * Math.max(1, beatsPerBar)
}
