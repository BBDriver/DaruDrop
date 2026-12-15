// シェーダーのセット（A-6）：「今日は intense だけ」のように、オートVJが選ぶ候補をその日だけ絞る組

export interface VjSet {
  id: string
  name: string
  /** 入れるシェーダー・シーンの ID（シーンは scene: で始まる） */
  ids: string[]
}

/** セットで候補を絞る。セットが無い・中身が空・候補と1つも重ならないときは絞らない（映像が止まらないように） */
export function filterBySet<T extends { id: string }>(candidates: T[], set: VjSet | null | undefined): T[] {
  if (!set || set.ids.length === 0) return candidates
  const ids = new Set(set.ids)
  const out = candidates.filter((c) => ids.has(c.id))
  return out.length > 0 ? out : candidates
}

export function sanitizeVjSets(v: unknown): VjSet[] {
  if (!Array.isArray(v)) return []
  const out: VjSet[] = []
  for (const r of v) {
    if (!r || typeof r !== 'object') continue
    const o = r as Record<string, unknown>
    if (typeof o.id !== 'string' || !o.id) continue
    const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 40) : 'SET'
    const ids = Array.isArray(o.ids) ? [...new Set(o.ids.filter((x): x is string => typeof x === 'string' && !!x))].slice(0, 500) : []
    if (out.some((s) => s.id === o.id)) continue
    out.push({ id: o.id, name, ids })
    if (out.length >= 32) break
  }
  return out
}
