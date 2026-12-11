// 拍グリッドの手直し（F-06, F-07）とビートロック（F-08）。
// TRACKS 画面のボタン・ドラッグと、どの画面でも効くショートカット（スペース・]・[・L）から使う。
import {
  addMeterMark,
  beatAtMs,
  bpmFromTaps,
  compactSections,
  explicitSections,
  removeSection,
  resolveGrid,
  scaleTempo,
  setBaseBpm,
  shiftGrid,
} from '@shared/beatgrid'
import { normalizeKey } from '@shared/beatDetect'
import type { BeatGridSection, BpmSource, Track, TrackPatch } from '@shared/types'
import { useLibrary } from './library'
import { player, usePlayer } from './player'

type EditKind = 'tap' | 'scale' | 'other'

function track(id: string): Track | undefined {
  return useLibrary.getState().tracks[id]
}

/** 今聞こえている曲（つなぎの途中なら入ってくる曲に切り替わった後の曲） */
export function heardTrackId(): string | null {
  return player.getBeat()?.trackId ?? usePlayer.getState().currentTrackId
}

/**
 * ビートロック中は、鳴っている曲の拍をタップと ×2・÷2 以外で変えない（映像がブレないように）。
 * 変えられないときは理由をトーストに出して false
 */
function allowed(trackId: string, kind: EditKind): boolean {
  if (kind !== 'other') return true
  const lib = useLibrary.getState()
  if (!lib.settings.beatLock) return true
  const st = usePlayer.getState()
  const live = Object.values(st.deckTracks).includes(trackId)
  if (!live) return true
  useLibrary.setState({ error: 'ビートロック中です。鳴っている曲の拍は、タップと ×2・÷2 だけで直せます（L で解除）' })
  return false
}

function save(trackId: string, patch: TrackPatch): void {
  void window.daru.updateTrack(trackId, patch)
}

/** 拍グリッドを書き換えて保存する */
function saveGrid(
  trackId: string,
  sections: BeatGridSection[],
  kind: EditKind,
  opts: { bpmSource?: BpmSource; beatManual?: boolean } = {},
): void {
  if (sections.length === 0 || !allowed(trackId, kind)) return
  const t = track(trackId)
  if (!t) return
  const c = compactSections(sections)
  save(trackId, {
    bpm: Math.round(c.bpm * 1000) / 1000,
    beatOffsetMs: Math.round(c.beatOffsetMs * 10) / 10,
    beatGrid: c.beatGrid,
    bpmSource: opts.bpmSource ?? (t.bpmSource === 'detected' || !t.bpmSource ? 'manual' : t.bpmSource),
    beatOffsetSource: opts.beatManual === false ? (t.beatOffsetSource ?? 'auto') : 'manual',
  })
}

/** 1拍目（拍グリッド全体）を deltaMs ずらす */
export function nudgeBeat(trackId: string, deltaMs: number): void {
  const t = track(trackId)
  if (t) saveGrid(trackId, shiftGrid(t, deltaMs), 'other', { bpmSource: t.bpmSource ?? 'detected' })
}

/** 1拍目を、曲内の位置 ms にある拍に合わせる（波形の上で1拍目の印をドラッグ） */
export function moveDownbeatTo(trackId: string, ms: number): void {
  const t = track(trackId)
  if (!t) return
  const secs = explicitSections(t)
  if (secs.length === 0) return
  nudgeBeat(trackId, ms - secs[0].startMs)
}

/** 倍テン（×2）・半テン（÷2） */
export function scaleBeat(trackId: string, factor: 2 | 0.5): void {
  const t = track(trackId)
  if (!t) return
  const next = scaleTempo(t, factor)
  if (next.some((s) => s.bpm < 30 || s.bpm > 300)) return
  saveGrid(trackId, next, 'scale', { bpmSource: 'manual', beatManual: false })
}

/** BPM を手入力する */
export function setBpm(trackId: string, bpm: number): void {
  const t = track(trackId)
  if (!t || !Number.isFinite(bpm) || bpm < 30 || bpm > 300) return
  saveGrid(trackId, setBaseBpm(t, bpm), 'other', { bpmSource: 'manual', beatManual: false })
}

/** 基本の拍子（最初の区間の1小節の拍数） */
export function setBaseMeter(trackId: string, beatsPerBar: number): void {
  const t = track(trackId)
  if (!t) return
  const secs = explicitSections(t)
  if (secs.length === 0) return
  secs[0] = { ...secs[0], beatsPerBar }
  saveGrid(trackId, secs, 'other', { bpmSource: t.bpmSource ?? 'detected' })
}

/** 拍子の印（ms に一番近い拍から beatsPerBar 拍子） */
export function addMeter(trackId: string, ms: number, beatsPerBar: number): void {
  const t = track(trackId)
  if (t) saveGrid(trackId, addMeterMark(t, ms, beatsPerBar), 'other', { bpmSource: t.bpmSource ?? 'detected' })
}

export function removeMeter(trackId: string, index: number): void {
  const t = track(trackId)
  if (t) saveGrid(trackId, removeSection(t, index), 'other', { bpmSource: t.bpmSource ?? 'detected' })
}

/** キーの手入力。空なら手入力を消して自動判定の候補に戻す。読めない書き方なら false */
export function setKey(trackId: string, input: string): boolean {
  if (input.trim() === '') {
    save(trackId, { key: null })
    return true
  }
  const k = normalizeKey(input)
  if (!k) return false
  save(trackId, { key: k })
  return true
}

// ---- タップ ----

/** タップした時刻（聞こえている位置、ms）。2秒あいたらやり直し */
let taps: { trackId: string; ms: number; wall: number }[] = []

/**
 * タップ（スペース）。鳴っている曲の、聞こえている位置で拍を合わせる。
 * - 拍の位置：タップと一番近い拍のずれの平均だけ、拍グリッドをずらす
 * - BPM：4回以上たたいて、今の BPM と 1.5% 以上違うときだけタップの BPM にする
 *   （検出した BPM の方が正確なので、合っているときは変えない）
 * 戻り値はタップの回数（画面の表示用）
 */
export function tap(): number {
  const b = player.getBeat()
  const trackId = b?.trackId ?? usePlayer.getState().currentTrackId
  if (!trackId || usePlayer.getState().status !== 'playing') return 0
  const t = track(trackId)
  if (!t) return 0
  const wall = performance.now()
  const ms = (b?.positionSec ?? player.getPosition().position) * 1000
  if (taps.length > 0 && (taps[0].trackId !== trackId || wall - taps[taps.length - 1].wall > 2000)) taps = []
  taps.push({ trackId, ms, wall })
  if (taps.length > 16) taps = taps.slice(-16)

  let sections = explicitSections(t)
  let bpmSource: BpmSource = t.bpmSource ?? 'detected'
  if (sections.length === 0) {
    // BPM が分からない曲：4回たたくまで待つ
    const bpm = bpmFromTaps(taps.map((x) => x.ms))
    if (!bpm) return taps.length
    sections = [{ startMs: taps[0].ms, bpm, beatsPerBar: 4 }]
    bpmSource = 'tap'
  } else {
    const bpm = bpmFromTaps(taps.map((x) => x.ms))
    const cur = sections[0].bpm
    if (bpm && Math.abs(bpm - cur) / cur > 0.015) {
      sections = setBaseBpm(t, bpm)
      bpmSource = 'tap'
    }
  }
  // 拍の位置：最近のタップ（最大4回）と、一番近い拍のずれの平均
  const g = resolveGrid({ bpm: null, beatOffsetMs: null, beatGrid: sections })
  if (!g) return taps.length
  const recent = taps.slice(-4)
  let sum = 0
  for (const x of recent) {
    const beat = beatAtMs(g, x.ms)
    const frac = beat - Math.round(beat)
    const msPerBeat = 60000 / sections[0].bpm
    sum += frac * msPerBeat
  }
  const shift = -sum / recent.length
  saveGrid(trackId, sections.map((s) => ({ ...s, startMs: s.startMs + shift })), 'tap', { bpmSource })
  return taps.length
}

// ---- ビートロック ----

export function toggleBeatLock(): void {
  const lib = useLibrary.getState()
  lib.updateSettings({ beatLock: !lib.settings.beatLock })
}
