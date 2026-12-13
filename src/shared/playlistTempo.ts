// プレイリストの中で曲の BPM を変えて鳴らす（例：136 の曲をこのプレイリストでは 150 で鳴らす）。
// 曲そのものの BPM（tracks.json）は変えず、プレイリストの中のその曲だけに覚えさせる。
// 鳴らすときは曲全体を音程を変えずに伸縮した音を作り、拍グリッドも同じ倍率で縮める。純粋な計算なので単体テストする。
import type { Playlist } from './types'

/** 元の BPM から変えられる幅（±%） */
export const PLAYLIST_TEMPO_MAX_PCT = 25

/** 速さの倍率（1 より大きいと速い）。変えていない・BPM が分からない・範囲の外なら 1 */
export function playlistTempo(playlist: Pick<Playlist, 'bpmOverrides'> | null | undefined, trackId: string, baseBpm: number | null | undefined): number {
  const target = playlist?.bpmOverrides?.[trackId]
  if (!target || !baseBpm || baseBpm <= 0) return 1
  const r = target / baseBpm
  if (!Number.isFinite(r) || Math.abs(r - 1) * 100 > PLAYLIST_TEMPO_MAX_PCT + 1e-9) return 1
  return Math.abs(r - 1) < 1e-6 ? 1 : r
}

/**
 * 入力された BPM を確かめる。空・元と同じなら null（変更を消す）。
 * 小数は 0.1 まで。範囲の外や数でないものは理由を返す
 */
export function parseTargetBpm(input: string, baseBpm: number | null | undefined): { ok: true; bpm: number | null } | { ok: false; reason: string } {
  const s = input.trim()
  if (s === '') return { ok: true, bpm: null }
  if (!baseBpm || baseBpm <= 0) return { ok: false, reason: 'この曲は BPM が分からないので変えられません（TRACKS で BPM を入れてください）' }
  const v = Number(s)
  if (!Number.isFinite(v) || v <= 0) return { ok: false, reason: 'BPM は数で入れてください' }
  const bpm = Math.round(v * 10) / 10
  if (Math.abs(bpm - baseBpm) < 0.05) return { ok: true, bpm: null }
  const lo = baseBpm * (1 - PLAYLIST_TEMPO_MAX_PCT / 100)
  const hi = baseBpm * (1 + PLAYLIST_TEMPO_MAX_PCT / 100)
  if (bpm < lo - 1e-9 || bpm > hi + 1e-9) return { ok: false, reason: `元の BPM の ±${PLAYLIST_TEMPO_MAX_PCT}%（${lo.toFixed(1)}〜${hi.toFixed(1)}）で入れてください` }
  return { ok: true, bpm }
}

/** BPM の変更を書いたプレイリスト（null で消す）。変更が無くなったら項目ごと消す */
export function withTargetBpm(p: Playlist, trackId: string, bpm: number | null): Playlist {
  const next = { ...(p.bpmOverrides ?? {}) }
  if (bpm === null) delete next[trackId]
  else next[trackId] = bpm
  const { bpmOverrides: _o, ...rest } = p
  return Object.keys(next).length ? { ...rest, bpmOverrides: next } : rest
}
