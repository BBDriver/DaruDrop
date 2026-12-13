// トランジション編集（F-13）の状態：どの曲の組を編集しているか、下書き、元に戻す・やり直し、試聴
import { create } from 'zustand'
import { barAtMs } from '@shared/beatgrid'
import type { LaneName } from '@shared/transition'
import { draftFrom, type EditDraft, type Side, type Snap } from '@shared/transitionEdit'
import { useLibrary } from './library'
import { player, resolvePair, setPlaylistAlias, setTransitionOverride, trackGrid } from './player'
import { useUi } from './ui'
import type { Screen } from '../components/Header'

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
  /** どのプレイリストの並びで開いたか（前後の組へ移るときに使う） */
  playlistId: string | null
  /** 閉じたら戻る画面 */
  returnTo: Screen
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
  playlistId: null,
  returnTo: 'LIBRARY',
}))

const HISTORY = 100

/** 抜ける曲の終わりの区間の拍子（線の拍位置の基準） */
export function outBeatsPerBar(fromId: string | null): number {
  const t = fromId ? useLibrary.getState().tracks[fromId] : undefined
  const g = trackGrid(t)
  if (!t || !g) return 4
  return barAtMs(g, Math.max(0, t.durationMs - 1)).beatsPerBar
}

/** 曲の組がとなりあっているプレイリスト（くり返しなら最後→最初も）。候補の順に探す */
function playlistWithPair(fromId: string, toId: string, prefer: (string | null | undefined)[]): string | null {
  const { playlists, settings } = useLibrary.getState()
  const adjacent = (ids: string[]): boolean => {
    const i = ids.indexOf(fromId)
    if (i < 0) return false
    return ids[i + 1] === toId || (settings.repeat && i === ids.length - 1 && ids[0] === toId)
  }
  for (const id of prefer) {
    const p = id ? playlists.find((x) => x.id === id) : undefined
    if (p && adjacent(p.trackIds)) return p.id
  }
  return playlists.find((p) => adjacent(p.trackIds))?.id ?? null
}

/**
 * 曲の組を開く（保存した設定か既定から下書きを作る）。
 * playlistId：前後の組へ移るときの並び（省略すると、開いている・鳴っているプレイリストから探す）
 */
export function openTransition(fromId: string, toId: string, show = true, playlistId?: string | null): void {
  stopPreview()
  const { saved, autoReason: _a, ...choice } = resolvePair(fromId, toId)
  const draft: EditDraft = { ...draftFrom(choice, outBeatsPerBar(fromId)), ...(saved ? {} : { useDefault: true }) }
  const lib = useLibrary.getState()
  const pl =
    playlistId ??
    playlistWithPair(fromId, toId, [
      useTransitionEdit.getState().playlistId,
      lib.view.kind === 'playlist' ? lib.view.id : null,
      player.getState().playlistId,
    ])
  const screen = useUi.getState().screen
  useTransitionEdit.setState({
    fromId,
    toId,
    draft,
    saved: draft,
    past: [],
    future: [],
    selected: null,
    playlistId: pl,
    ...(show && screen !== 'TRANSITION' ? { returnTo: screen } : {}),
  })
  if (show) useUi.getState().setScreen('TRANSITION')
}

/** 編集を閉じて、開いた画面へ戻る（LIBRARY なら開いたプレイリストを出す） */
export function closeTransition(): void {
  stopPreview()
  const { returnTo, playlistId } = useTransitionEdit.getState()
  if (returnTo === 'LIBRARY' && playlistId) useLibrary.getState().setView({ kind: 'playlist', id: playlistId })
  useUi.getState().setScreen(returnTo === 'TRANSITION' ? 'LIBRARY' : returnTo)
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
  if (!s.draft || s.draft === s.saved) return false
  return !!s.draft.useDefault !== !!s.saved?.useDefault || JSON.stringify(s.draft.choice) !== JSON.stringify(s.saved?.choice)
}

/** オート（既定）：この組の設定を消して既定に任せる下書きにする。線は既定（AUTO なら自動で選んだもの）を出す */
export function applyDefaultDraft(): void {
  const s = useTransitionEdit.getState()
  if (!s.fromId || !s.toId || !s.draft) return
  const { saved: _s, autoReason: _a, ...choice } = resolvePair(s.fromId, s.toId, true)
  commitDraft({ ...draftFrom(choice, outBeatsPerBar(s.fromId)), useDefault: true })
  useTransitionEdit.setState({ selected: null })
}

/** AUTO が選んだ理由（既定が AUTO のとき） */
export function autoReasonOf(fromId: string, toId: string): string | undefined {
  return resolvePair(fromId, toId, true).autoReason
}

/** 保存する（曲の組のつなぎとして transitions.json へ） */
export function saveDraft(): void {
  const s = useTransitionEdit.getState()
  if (!s.fromId || !s.toId || !s.draft) return
  // 既定に任せるなら、この組の設定を消す
  useLibrary.getState().setTransition(s.fromId, s.toId, s.draft.useDefault ? null : s.draft.choice)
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
// 試聴は、編集を開いたプレイリストの BPM の変更で鳴らす
setPlaylistAlias((id) => (id === PREVIEW_PLAYLIST ? (useTransitionEdit.getState().playlistId ?? id) : id))

// 動作確認用（DevTools のコンソールから状態を見る）
Object.assign((window as unknown as { __daruDebug: object }).__daruDebug, { useTransitionEdit })
