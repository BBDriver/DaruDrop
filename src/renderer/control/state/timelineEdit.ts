// TIMELINE 画面の下書き（曲の小節にシェーダー・シーンを割り当てる）。SAVE で tracks.json に書く
import { create } from 'zustand'
import { placeSegment, removeSegment, type TimelineSegment, fillGaps, fillTargets } from '@shared/timeline'
import type { Screen } from '../components/Header'
import { useLibrary } from './library'
import { useUi } from './ui'

interface TimelineEditState {
  trackId: string | null
  /** 戻る先の画面 */
  returnTo: Screen | null
  draft: TimelineSegment[]
  saved: string
  /** 選んでいる区間（始まりの小節） */
  selected: number | null
  /** 新しい区間に入れるもの（シェーダーの id か scene:<id>） */
  brush: string | null
}

export const useTimelineEdit = create<TimelineEditState>(() => ({ trackId: null, returnTo: null, draft: [], saved: '[]', selected: null, brush: null }))

export const timelineDirty = (s: TimelineEditState = useTimelineEdit.getState()): boolean => JSON.stringify(s.draft) !== s.saved

/** 曲のタイムラインを開く（今の画面を戻る先にする） */
export function openTimeline(trackId: string): void {
  const t = useLibrary.getState().tracks[trackId]
  if (!t) return
  const timeline = t.timeline ?? []
  const cur = useUi.getState().screen
  useTimelineEdit.setState((s) => ({ trackId, returnTo: cur === 'TIMELINE' ? s.returnTo : cur, draft: timeline, saved: JSON.stringify(timeline), selected: null }))
  useUi.getState().setScreen('TIMELINE')
}

export function closeTimeline(): void {
  useUi.getState().setScreen(useTimelineEdit.getState().returnTo ?? 'TRACKS')
}

export function saveTimeline(): void {
  const { trackId, draft } = useTimelineEdit.getState()
  if (!trackId) return
  void window.daru.updateTrack(trackId, { timeline: draft })
  useTimelineEdit.setState({ saved: JSON.stringify(draft) })
}

export function revertTimeline(): void {
  const s = useTimelineEdit.getState()
  useTimelineEdit.setState({ draft: JSON.parse(s.saved) as TimelineSegment[], selected: null })
}

export function addSegment(seg: TimelineSegment): void {
  useTimelineEdit.setState((s) => ({ draft: placeSegment(s.draft, seg), selected: seg.start }))
}

/** 区間のシェーダー・シーンや切り替え方を変える（位置と長さは setDraft で） */
export function patchSegment(start: number, patch: Partial<Pick<TimelineSegment, 'target' | 'fade'>>): void {
  useTimelineEdit.setState((s) => ({ draft: s.draft.map((x) => (x.start === start ? { ...x, ...patch } : x)) }))
}

/** ドラッグで動かした結果をそのまま入れる */
export function setDraft(draft: TimelineSegment[], selected: number | null): void {
  useTimelineEdit.setState({ draft, selected })
}

export function deleteSegment(start: number): void {
  useTimelineEdit.setState((s) => ({ draft: removeSegment(s.draft, start), selected: s.selected === start ? null : s.selected }))
}

/** 空いている小節を、置いてあるもの（無ければ選んでいるもの）を繰り返して 8 小節ずつ埋める（G-4） */
export function fillTimeline(totalBars: number): number {
  const s = useTimelineEdit.getState()
  const targets = fillTargets(s.draft, s.brush)
  const next = fillGaps(s.draft, totalBars, targets)
  useTimelineEdit.setState({ draft: next, selected: null })
  return next.length - s.draft.length
}

export function clearTimeline(): void {
  useTimelineEdit.setState({ draft: [], selected: null })
}
