// 起動時に、同じファイルなのに曲 ID が違う曲（タグを書き換える前に取り込んだもの）をまとめる
import { promises as fs } from 'node:fs'
import { isSameSong, mergeTrack, pathKey, pickBase } from '@shared/trackMerge'
import type { Track } from '@shared/types'
import type { LibraryStore } from '../store/libraryStore'
import { readTrack } from './scanner'
import { computeTrackId } from './trackId'

/** まとめた曲の数を返す。ファイルが無い・読めないものはそのまま */
export async function dedupeTracksByPath(store: LibraryStore): Promise<number> {
  const groups = new Map<string, Track[]>()
  for (const t of store.allTracks()) {
    const k = pathKey(t.filePath)
    groups.set(k, [...(groups.get(k) ?? []), t])
  }
  let n = 0
  for (const members of groups.values()) {
    if (members.length < 2) continue
    const path = members[0].filePath
    try {
      await fs.access(path)
      const id = await computeTrackId(path)
      // 今のファイルの中身の曲（無ければ読み直して作る）
      const incoming = members.find((t) => t.id === id) ?? (await readTrack(path))
      const olds = members.filter((t) => t.id !== incoming.id && isSameSong(t, incoming))
      if (olds.length === 0) continue
      store.mergeTracks([{ oldIds: olds.map((t) => t.id), merged: mergeTrack(pickBase([...olds, incoming]), incoming) }])
      n += olds.length
    } catch (e) {
      console.warn('[library] 同じファイルの曲をまとめられませんでした', path, e)
    }
  }
  return n
}
