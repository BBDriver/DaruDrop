// 曲ごと・プレイリストごとのシェーダーの指定（A-5）。オートVJが選ぶシェーダーを固定・タグで絞る・除外する。
// 純粋な計算なので単体テストする

/** 曲（tracks.json）・プレイリスト（playlists.json）に付ける指定。どれも省略できる */
export interface VisualRule {
  /** この曲の間はこのシェーダーだけを出す（シェーダーの id） */
  fixed?: string | null
  /** このタグのどれかを持つシェーダーだけを使う（空なら絞らない） */
  includeTags?: string[]
  /** このタグのどれかを持つシェーダーは使わない */
  excludeTags?: string[]
  /** このシェーダーは使わない */
  excludeIds?: string[]
}

export function isEmptyRule(r: VisualRule | null | undefined): boolean {
  return !r || (!r.fixed && !r.includeTags?.length && !r.excludeTags?.length && !r.excludeIds?.length)
}

/** 空の項目を落とした形にする。何も無ければ null（保存しない） */
export function normalizeRule(r: VisualRule | null | undefined): VisualRule | null {
  if (!r) return null
  const out: VisualRule = {}
  if (r.fixed) out.fixed = r.fixed
  const list = (xs: string[] | undefined): string[] => [...new Set((xs ?? []).filter((x) => typeof x === 'string' && x.length > 0 && x.length <= 100))].slice(0, 100)
  if (list(r.includeTags).length) out.includeTags = list(r.includeTags)
  if (list(r.excludeTags).length) out.excludeTags = list(r.excludeTags)
  if (list(r.excludeIds).length) out.excludeIds = list(r.excludeIds)
  return isEmptyRule(out) ? null : out
}

/** 保存する前に、外から来た値を確かめる（メイン側） */
export function sanitizeRule(v: unknown): VisualRule | null | undefined {
  if (v === null) return null
  if (!v || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  const strs = (x: unknown): string[] | undefined => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : undefined)
  return normalizeRule({
    fixed: typeof o.fixed === 'string' && o.fixed.length <= 100 ? o.fixed : null,
    includeTags: strs(o.includeTags),
    excludeTags: strs(o.excludeTags),
    excludeIds: strs(o.excludeIds),
  })
}

/** 効く指定：曲に指定があれば曲の、無ければプレイリストの */
export function resolveRule(
  track: VisualRule | null | undefined,
  playlist: VisualRule | null | undefined,
): { rule: VisualRule | null; from: 'track' | 'playlist' | null } {
  if (!isEmptyRule(track)) return { rule: track!, from: 'track' }
  if (!isEmptyRule(playlist)) return { rule: playlist!, from: 'playlist' }
  return { rule: null, from: null }
}

export interface RuleResult<T> {
  /** オートVJが選ぶ元の一覧（絞った後） */
  list: T[]
  /** 固定するシェーダー（使えるときだけ） */
  fixed: string | null
  /** 絞った結果、使えるものが無かったので全部から選ぶ */
  fallback: boolean
}

/**
 * 指定でシェーダーの一覧を絞る。usable は「今使えるか」（除外・コンパイルエラーでない）。
 * 固定はコンパイルエラーのときだけ無視する（全体の EXCLUDE より曲の固定を優先）
 */
export function applyRule<T extends { id: string; tags: string[] }>(
  list: T[],
  rule: VisualRule | null,
  usable: (s: T) => boolean,
  broken: Set<string>,
): RuleResult<T> {
  if (!rule) return { list, fixed: null, fallback: false }
  const fixed = rule.fixed && list.some((s) => s.id === rule.fixed) && !broken.has(rule.fixed) ? rule.fixed : null
  const inc = new Set(rule.includeTags ?? [])
  const exc = new Set(rule.excludeTags ?? [])
  const ids = new Set(rule.excludeIds ?? [])
  const filtered = list.filter((s) => !ids.has(s.id) && (inc.size === 0 || s.tags.some((t) => inc.has(t))) && !s.tags.some((t) => exc.has(t)))
  if (fixed) return { list: filtered, fixed, fallback: false }
  if (!filtered.some(usable)) return { list, fixed: null, fallback: filtered.length > 0 || inc.size + exc.size + ids.size > 0 }
  return { list: filtered, fixed: null, fallback: false }
}

/** 今のシェーダーが、この指定で出してよいものか（ダメなら切り替える） */
export function allowedNow<T extends { id: string; tags: string[] }>(currentId: string | null, r: RuleResult<T>): boolean {
  if (!currentId) return true
  if (r.fixed) return currentId === r.fixed
  if (r.fallback) return true
  return r.list.some((s) => s.id === currentId)
}

/** 画面に出す短い説明（例：「固定：Grid Tunnel」「calm だけ · intense を除く · 1本除外」） */
export function describeRule(rule: VisualRule | null, nameOf: (id: string) => string): string {
  if (!rule) return ''
  const parts: string[] = []
  if (rule.fixed) parts.push(`固定：${nameOf(rule.fixed)}`)
  if (rule.includeTags?.length) parts.push(`${rule.includeTags.join('・')} だけ`)
  if (rule.excludeTags?.length) parts.push(`${rule.excludeTags.join('・')} を除く`)
  if (rule.excludeIds?.length) parts.push(`${rule.excludeIds.length}本除外`)
  return parts.join(' · ')
}
