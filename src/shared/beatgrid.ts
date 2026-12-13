// 拍グリッド（F-23）。曲の中の「何拍目・何小節目」と時刻を行き来する計算。
// 区間ごとに BPM と1小節の拍数を持ち、区間の頭は必ず小節の頭になる。
import type { BeatGridSection } from './types'

/** 拍グリッドを決めるのに要る曲の項目 */
export interface GridSource {
  bpm: number | null
  detectedBpm?: number | null
  beatOffsetMs: number | null
  beatGrid: BeatGridSection[]
}

/** 計算しやすい形にした区間。startBeat / startBar は曲全体で通した番号 */
export interface ResolvedSection extends BeatGridSection {
  msPerBeat: number
  startBeat: number
  startBar: number
}

export interface BeatGrid {
  sections: ResolvedSection[]
}

export interface BarPosition {
  /** 曲全体で通した小節番号（最初の1拍目が 0。それより前は負） */
  bar: number
  /** 小節の中の拍（0 始まり、端数あり） */
  beatInBar: number
  /** 曲全体で通した拍番号（端数あり） */
  beat: number
  beatsPerBar: number
  bpm: number
}

/** 曲の拍グリッド。BPM が分からなければ null */
export function resolveGrid(src: GridSource): BeatGrid | null {
  const raw: BeatGridSection[] =
    src.beatGrid.length > 0
      ? [...src.beatGrid].sort((a, b) => a.startMs - b.startMs)
      : (() => {
          const bpm = src.bpm ?? src.detectedBpm ?? null
          if (!bpm || bpm <= 0) return []
          return [{ startMs: src.beatOffsetMs ?? 0, bpm, beatsPerBar: 4 }]
        })()
  if (raw.length === 0) return null
  const sections: ResolvedSection[] = []
  let beat = 0
  let bar = 0
  raw.forEach((s, i) => {
    const msPerBeat = 60000 / s.bpm
    if (i > 0) {
      const prev = sections[i - 1]
      const beats = Math.round((s.startMs - prev.startMs) / prev.msPerBeat)
      beat = prev.startBeat + beats
      bar = prev.startBar + Math.ceil(beats / prev.beatsPerBar - 1e-9)
    }
    sections.push({ ...s, beatsPerBar: Math.max(1, Math.round(s.beatsPerBar)), msPerBeat, startBeat: beat, startBar: bar })
  })
  return { sections }
}

function sectionAtMs(g: BeatGrid, ms: number): ResolvedSection {
  let s = g.sections[0]
  for (const x of g.sections) if (ms >= x.startMs) s = x
  return s
}

function sectionAtBeat(g: BeatGrid, beat: number): ResolvedSection {
  let s = g.sections[0]
  for (const x of g.sections) if (beat >= x.startBeat) s = x
  return s
}

/** 時刻 → 曲全体で通した拍番号（端数あり） */
/**
 * 曲全体を tempo 倍の速さで鳴らしたときの拍グリッド（時刻を 1/tempo に縮め、BPM を tempo 倍に）。
 * 拍と小節の番号は変わらない
 */
export function scaleGridTime(g: BeatGrid, tempo: number): BeatGrid {
  if (Math.abs(tempo - 1) < 1e-9) return g
  return { sections: g.sections.map((s) => ({ ...s, startMs: s.startMs / tempo, bpm: s.bpm * tempo, msPerBeat: s.msPerBeat / tempo })) }
}

export function beatAtMs(g: BeatGrid, ms: number): number {
  const s = sectionAtMs(g, ms)
  return s.startBeat + (ms - s.startMs) / s.msPerBeat
}

/** 拍番号 → 時刻 */
export function msAtBeat(g: BeatGrid, beat: number): number {
  const s = sectionAtBeat(g, beat)
  return s.startMs + (beat - s.startBeat) * s.msPerBeat
}

/** 時刻 → 何小節目の何拍目か */
export function barAtMs(g: BeatGrid, ms: number): BarPosition {
  const s = sectionAtMs(g, ms)
  const local = (ms - s.startMs) / s.msPerBeat
  const barIn = Math.floor(local / s.beatsPerBar)
  return {
    bar: s.startBar + barIn,
    beatInBar: local - barIn * s.beatsPerBar,
    beat: s.startBeat + local,
    beatsPerBar: s.beatsPerBar,
    bpm: s.bpm,
  }
}

/** 小節番号 → その小節の頭の時刻 */
export function msAtBar(g: BeatGrid, bar: number): number {
  let s = g.sections[0]
  for (const x of g.sections) if (bar >= x.startBar) s = x
  return s.startMs + (bar - s.startBar) * s.beatsPerBar * s.msPerBeat
}

/** ms より後（ms ちょうどは含まない）で最初の小節の頭 */
export function nextBarMs(g: BeatGrid, ms: number): number {
  const p = barAtMs(g, ms)
  return msAtBar(g, p.bar + 1)
}

/** ms 以後で最初の拍の頭 */
export function nextBeatMs(g: BeatGrid, ms: number): number {
  return msAtBeat(g, Math.ceil(beatAtMs(g, ms) - 1e-6))
}

/** ms に一番近い拍の頭 */
export function nearestBeatMs(g: BeatGrid, ms: number): number {
  return msAtBeat(g, Math.round(beatAtMs(g, ms)))
}

// ---- 編集（曲データを書き換える値を返す） ----

/** 区間を明示した形にする（空なら bpm と beatOffsetMs から1区間を作る） */
export function explicitSections(src: GridSource): BeatGridSection[] {
  const g = resolveGrid(src)
  return g ? g.sections.map(({ startMs, bpm, beatsPerBar }) => ({ startMs, bpm, beatsPerBar })) : []
}

/** 1区間・4拍子だけなら beatGrid は空にして持つ（仕様：空なら曲全体を bpm・4拍子） */
export function compactSections(sections: BeatGridSection[]): {
  bpm: number
  beatOffsetMs: number
  beatGrid: BeatGridSection[]
} {
  const first = sections[0]
  const simple = sections.length === 1 && first.beatsPerBar === 4
  return { bpm: first.bpm, beatOffsetMs: first.startMs, beatGrid: simple ? [] : sections }
}

/** 拍グリッド全体を deltaMs ずらす（±10ms ボタン・1拍目のドラッグ） */
export function shiftGrid(src: GridSource, deltaMs: number): BeatGridSection[] {
  return explicitSections(src).map((s) => ({ ...s, startMs: s.startMs + deltaMs }))
}

/** 倍テン（×2）・半テン（÷2）。区間の頭の位置はそのまま */
export function scaleTempo(src: GridSource, factor: 2 | 0.5): BeatGridSection[] {
  return explicitSections(src).map((s) => ({ ...s, bpm: s.bpm * factor }))
}

/** BPM を変える（基本の区間＝最初の区間。ほかの区間も同じ比率で変える） */
export function setBaseBpm(src: GridSource, bpm: number): BeatGridSection[] {
  const secs = explicitSections(src)
  if (secs.length === 0) return [{ startMs: src.beatOffsetMs ?? 0, bpm, beatsPerBar: 4 }]
  const k = bpm / secs[0].bpm
  // 2つ目以降の区間の頭は、前の区間の拍数を保ったまま置き直す
  const out: BeatGridSection[] = []
  secs.forEach((s, i) => {
    if (i === 0) return out.push({ ...s, bpm })
    const prev = secs[i - 1]
    const beats = Math.round((s.startMs - prev.startMs) / (60000 / prev.bpm))
    out.push({ ...s, bpm: s.bpm * k, startMs: out[i - 1].startMs + (beats * 60000) / out[i - 1].bpm })
  })
  return out
}

/** 拍子の印：ms に一番近い拍から、beatsPerBar 拍子の区間を始める（同じ位置に印があれば置き換え） */
export function addMeterMark(src: GridSource, ms: number, beatsPerBar: number): BeatGridSection[] {
  const g = resolveGrid(src)
  if (!g) return []
  const at = nearestBeatMs(g, ms)
  const cur = sectionAtMs(g, at)
  const secs = explicitSections(src).filter((s) => Math.abs(s.startMs - at) > 1)
  secs.push({ startMs: at, bpm: cur.bpm, beatsPerBar })
  return secs.sort((a, b) => a.startMs - b.startMs)
}

/** 拍子の印を消す（最初の区間は消せない） */
export function removeSection(src: GridSource, index: number): BeatGridSection[] {
  const secs = explicitSections(src)
  if (index <= 0 || index >= secs.length) return secs
  return secs.filter((_, i) => i !== index)
}

/** タップした時刻（ms、曲の中の位置）から BPM を出す。4回以上で、外れた間隔は除く */
export function bpmFromTaps(tapsMs: number[]): number | null {
  if (tapsMs.length < 4) return null
  const iv: number[] = []
  for (let i = 1; i < tapsMs.length; i++) iv.push(tapsMs[i] - tapsMs[i - 1])
  const sorted = [...iv].sort((a, b) => a - b)
  const med = sorted[Math.floor(sorted.length / 2)]
  const ok = iv.filter((x) => Math.abs(x - med) < med * 0.2)
  if (ok.length < 3) return null
  const avg = ok.reduce((a, b) => a + b, 0) / ok.length
  return Math.round((60000 / avg) * 10) / 10
}
