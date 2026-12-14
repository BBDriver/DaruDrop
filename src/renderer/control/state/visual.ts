// 曲ごと・プレイリストごとのシェーダーの指定（A-5）を読み書きする。判定は @shared/visualRule
import { normalizeRule, resolveRule, type VisualRule } from '@shared/visualRule'
import { useLibrary } from './library'
import { player } from './player'
import { heardTrackId } from './beatEdit'

export function trackRule(trackId: string | null): VisualRule | null {
  return trackId ? (useLibrary.getState().tracks[trackId]?.visual ?? null) : null
}

export function playlistRule(playlistId: string | null): VisualRule | null {
  return playlistId ? (useLibrary.getState().playlists.find((p) => p.id === playlistId)?.visual ?? null) : null
}

/** 曲（とその曲を鳴らしているプレイリスト）で効く指定 */
export function ruleForTrack(trackId: string | null): ReturnType<typeof resolveRule> {
  return resolveRule(trackRule(trackId), playlistRule(player.currentPlaylistId))
}

/** 今聞こえている曲で効く指定 */
export function ruleNow(): ReturnType<typeof resolveRule> & { trackId: string | null } {
  const trackId = heardTrackId()
  return { ...ruleForTrack(trackId), trackId }
}

export function setTrackVisual(trackId: string, rule: VisualRule | null): void {
  void window.daru.updateTrack(trackId, { visual: normalizeRule(rule) })
}

/** 曲の指定を少し書き換える */
export function patchTrackVisual(trackId: string, fn: (r: VisualRule) => VisualRule): void {
  setTrackVisual(trackId, fn({ ...(trackRule(trackId) ?? {}) }))
}

/** この曲の固定を、このシェーダーにする（同じなら外す） */
export function toggleTrackFixed(trackId: string, shaderId: string): void {
  patchTrackVisual(trackId, (r) => ({ ...r, fixed: r.fixed === shaderId ? null : shaderId }))
}

/** この曲で、このシェーダーを使わない（もう一度で戻す） */
export function toggleTrackExclude(trackId: string, shaderId: string): void {
  patchTrackVisual(trackId, (r) => {
    const ids = new Set(r.excludeIds ?? [])
    if (ids.has(shaderId)) ids.delete(shaderId)
    else ids.add(shaderId)
    return { ...r, excludeIds: [...ids], fixed: r.fixed === shaderId ? null : r.fixed }
  })
}
