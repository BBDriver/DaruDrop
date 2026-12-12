// トランジション編集（F-13）の状態：どの曲の組を編集しているか、下書き、元に戻す・やり直し、試聴
import { create } from 'zustand'
import { barAtMs } from '@shared/beatgrid'
import type { LaneName } from '@shared/transition'
import { draftFrom, type EditDraft, type Side, type Snap } from '@shared/transitionEdit'
import { useLibrary } from './library'
import { player, resolvePair, setTransitionOverride, trackGrid } from './player'
import { useUi } from './ui'

interface EditState {
  fromId: string | null
  toId: string | null
  draft: EditDraft | null
  /** 保存した（開いた）ときの下書き。これと違えば未保存 */
  saved: EditDraft | null
  past: EditDraft[]
  future: EditDraft[]
  side: Side
  lane: LaneName
  snap: Snap
  /** 選んでいる点 */
  selected: { side: Side; lane: LaneName; index: number } | null
  previewing: boolean
}

export const useTransitionEdit = create<EditState>(() => ({
  fromId: null,
  toId: null,
  draft: null,
  saved: null,
  past: [],
  future: [],
  side: 'out',
  lane: 'volume',
  snap: 1,
  selected: null,
  previewing: false,
}))

const HISTORY = 100

/** 抜ける曲の終わりの区間の拍子（線の拍位置の基準） */
export function outBeatsPerBar(fromId: string | null): number {
  const t = fromId ? useLibrary.getState().tracks[fromId] : undefined
  const g = trackGrid(t)
  if (!t || !g) return 4
  return barAtMs(g, Math.max(0, t.durationMs - 1)).beatsPerBar
}

/** 曲の組を開く（保存した設定か既定から下書きを作る） */
export function openTransition(fromId: string, toId: string, show = true): void {
  stopPreview()
  const { saved: _s, autoReason: _a, ...choice } = resolvePair(fromId, toId)
  const draft = draftFrom(choice, outBeatsPerBar(fromId))
  useTransitionEdit.setState({ fromId, toId, draft, saved: draft, past: [], future: [], selected: null })
  if (show) useUi.getState().setScreen('TRANSITION')
}

/** 下書きを変える。record=false はドラッグの途中（元に戻すの1歩にまとめる） */
export function commitDraft(next: EditDraft, record = true, before?: EditDraft): void {
  const s = useTransitionEdit.getState()
  if (!s.draft) return
  const prev = before ?? s.draft
  useTransitionEdit.setState({
    draft: next,
    ...(record ? { past: [...s.past, prev].slice(-HISTORY), future: [] } : {}),
  })
  syncPreview()
}

export function undo(): void {
  const s = useTransitionEdit.getState()
  const prev = s.past[s.past.length - 1]
  if (!prev || !s.draft) return
  useTransitionEdit.setState({ draft: prev, past: s.past.slice(0, -1), future: [s.draft, ...s.future], selected: null })
  syncPreview()
}

export function redo(): void {
  const s = useTransitionEdit.getState()
  const next = s.future[0]
  if (!next || !s.draft) return
  useTransitionEdit.setState({ draft: next, past: [...s.past, s.draft], future: s.future.slice(1), selected: null })
  syncPreview()
}

export function isDirty(s: EditState): boolean {
  return !!s.draft && s.draft !== s.saved && JSON.stringify(s.draft.choice) !== JSON.stringify(s.saved?.choice)
}

/** 保存する（曲の組のつなぎとして transitions.json へ） */
export function saveDraft(): void {
  const s = useTransitionEdit.getState()
  if (!s.fromId || !s.toId || !s.draft) return
  useLibrary.getState().setTransition(s.fromId, s.toId, s.draft.choice)
  useTransitionEdit.setState({ saved: s.draft })
}

/** 保存したところまで戻す */
export function revertDraft(): void {
  const s = useTransitionEdit.getState()
  if (!s.saved || !s.draft) return
  commitDraft(s.saved)
}

// ---- 試聴：本物の再生エンジンで、つなぎの 2 小節前から 2 曲だけのリストを鳴らす ----

function syncPreview(): void {
  const s = useTransitionEdit.getState()
  if (!s.previewing || !s.fromId || !s.toId || !s.draft) return
  setTransitionOverride({ fromId: s.fromId, toId: s.toId, choice: s.draft.choice })
}

/** startSec：抜ける曲のどこから鳴らすか */
export async function startPreview(startSec: number): Promise<void> {
  const s = useTransitionEdit.getState()
  if (!s.fromId || !s.toId || !s.draft) return
  useTransitionEdit.setState({ previewing: true })
  syncPreview()
  await player.playPlaylist(PREVIEW_PLAYLIST, [s.fromId, s.toId], false, s.fromId, startSec)
}

export function stopPreview(): void {
  if (!useTransitionEdit.getState().previewing) return
  useTransitionEdit.setState({ previewing: false })
  if (player.getState().playlistId === PREVIEW_PLAYLIST) player.stop()
  setTransitionOverride(null)
}

/** 試聴用の仮のプレイリスト ID */
export const PREVIEW_PLAYLIST = '__transition-preview__'

// 動作確認用（DevTools のコンソールから状態を見る）
Object.assign((window as unknown as { __daruDebug: object }).__daruDebug, { useTransitionEdit })

// 確認用（DevTools・自動確認から状態を見る）
if (typeof window !== 'undefined' && (window as unknown as { __daruDebug?: object }).__daruDebug) {
  Object.assign((window as unknown as { __daruDebug: object }).__daruDebug, { useTransitionEdit })
}
