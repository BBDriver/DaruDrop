// 同じファイルの曲が、タグの書き換えなどで別の曲 ID になったときに、前の ID の曲をまとめる。
// 曲 ID はファイルの頭と末尾の中身から作るので、タグ（ID3 など）を書き換えると変わる。
// 同じパスで長さもほぼ同じなら同じ曲とみなし、BPM・1拍目・キー・タイムラインなどは前の曲から引き継ぐ
import type { Playlist, Track } from './types'
import type { TransitionRecord } from './transition'

/** 長さがこれ以内の差なら同じ曲とみなす（タグの書き換えでは長さは変わらない） */
export const SAME_SONG_MS = 2000

export const pathKey = (p: string): string => p.replace(/\//g, '\\').toLowerCase()

/** 同じパスで、長さがほぼ同じ（どちらかが分からなければ同じとみなす） */
export function isSameSong(a: Pick<Track, 'filePath' | 'durationMs'>, b: Pick<Track, 'filePath' | 'durationMs'>): boolean {
  if (pathKey(a.filePath) !== pathKey(b.filePath)) return false
  if (!a.durationMs || !b.durationMs) return true
  return Math.abs(a.durationMs - b.durationMs) <= SAME_SONG_MS
}

/** まとめるときの元にする曲：手で決めた・解析した値が多いもの、同じなら先に取り込んだもの */
export function pickBase(tracks: readonly Track[]): Track {
  const score = (t: Track): number =>
    (t.bpmSource === 'manual' ? 8 : 0) + (t.beatOffsetSource === 'manual' ? 8 : 0) + (t.analyzedAt ? 4 : 0) + (t.bpm ? 2 : 0) + (t.key ? 1 : 0) + ((t.timeline?.length ?? 0) > 0 ? 4 : 0)
  return [...tracks].sort((a, b) => score(b) - score(a) || a.addedAt.localeCompare(b.addedAt))[0]
}

/** 前の曲の手入力・解析の値を残し、ID・パス・タグ・長さは新しい曲のものにする */
export function mergeTrack(base: Track, incoming: Track): Track {
  return {
    ...base,
    id: incoming.id,
    filePath: incoming.filePath,
    title: incoming.title,
    artist: incoming.artist,
    album: incoming.album,
    durationMs: incoming.durationMs || base.durationMs,
    updatedAt: incoming.updatedAt,
  }
}

/** プレイリストの曲 ID を置き換える（同じ曲が2回にならないように、先に出た方を残す） */
export function remapPlaylists(playlists: readonly Playlist[], map: ReadonlyMap<string, string>): { playlists: Playlist[]; changed: boolean } {
  let changed = false
  const out = playlists.map((p) => {
    const ids: string[] = []
    let touched = false
    for (const id of p.trackIds) {
      const n = map.get(id) ?? id
      if (n !== id) touched = true
      if (ids.includes(n)) {
        touched = true
        continue
      }
      ids.push(n)
    }
    let bpm = p.bpmOverrides
    if (bpm && Object.keys(bpm).some((k) => map.has(k))) {
      touched = true
      const next: Record<string, number> = {}
      for (const [k, v] of Object.entries(bpm)) {
        const n = map.get(k) ?? k
        // 新しい ID にもう値があれば、そちらを残す
        if (!(n in next) || n === k) next[n] = v
      }
      bpm = next
    }
    if (!touched) return p
    changed = true
    return { ...p, trackIds: ids, ...(bpm ? { bpmOverrides: bpm } : {}) }
  })
  return { playlists: out, changed }
}

/** つなぎの設定の曲 ID を置き換える（同じ組が2つになったら、新しく保存した方を残す） */
export function remapTransitions(records: readonly TransitionRecord[], map: ReadonlyMap<string, string>): { records: TransitionRecord[]; changed: boolean } {
  let changed = false
  const byKey = new Map<string, TransitionRecord>()
  for (const r of records) {
    const fromId = map.get(r.fromId) ?? r.fromId
    const toId = map.get(r.toId) ?? r.toId
    if (fromId !== r.fromId || toId !== r.toId) changed = true
    const next = fromId === r.fromId && toId === r.toId ? r : { ...r, fromId, toId }
    const key = `${fromId}>${toId}`
    const prev = byKey.get(key)
    if (prev) changed = true
    if (!prev || prev.updatedAt < next.updatedAt) byKey.set(key, next)
  }
  return { records: [...byKey.values()], changed }
}
