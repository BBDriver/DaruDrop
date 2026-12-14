// 曲・プレイリストで使うシェーダーの指定（A-5）を編集する欄。TRACKS（曲）と LIBRARY（プレイリストの既定）で使う
import { useMemo } from 'react'
import { isEmptyRule, type VisualRule } from '@shared/visualRule'
import { useShaders } from '../state/shaders'

type TagState = 'none' | 'use' | 'exclude'

export function VisualRuleEditor({
  rule,
  onChange,
  fallbackNote,
}: {
  rule: VisualRule | null | undefined
  onChange: (rule: VisualRule | null) => void
  /** 指定が無いときに何が効くかの説明 */
  fallbackNote: string
}) {
  const list = useShaders((s) => s.list)
  const r: VisualRule = rule ?? {}
  const tags = useMemo(() => [...new Set(list.flatMap((s) => s.tags))].sort(), [list])
  const nameOf = (id: string): string => list.find((s) => s.id === id)?.name ?? `${id}（見つからない）`
  const tagState = (t: string): TagState => (r.includeTags?.includes(t) ? 'use' : r.excludeTags?.includes(t) ? 'exclude' : 'none')
  const cycleTag = (t: string): void => {
    const next: TagState = { none: 'use', use: 'exclude', exclude: 'none' }[tagState(t)] as TagState
    const inc = (r.includeTags ?? []).filter((x) => x !== t)
    const exc = (r.excludeTags ?? []).filter((x) => x !== t)
    if (next === 'use') inc.push(t)
    if (next === 'exclude') exc.push(t)
    onChange({ ...r, includeTags: inc, excludeTags: exc })
  }
  const excluded = r.excludeIds ?? []

  return (
    <div className="vrule">
      <div className="vrule__row">
        <span className="label vrule__key">FIXED</span>
        <select className="mixselect" value={r.fixed ?? ''} onChange={(e) => onChange({ ...r, fixed: e.target.value || null })} title="この曲の間は、このシェーダーだけを出す">
          <option value="">— 固定しない —</option>
          {list.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
          {r.fixed && !list.some((s) => s.id === r.fixed) && <option value={r.fixed}>{nameOf(r.fixed)}</option>}
        </select>
      </div>
      <div className="vrule__row">
        <span className="label vrule__key">TAGS</span>
        <div className="vrule__tags">
          {tags.length === 0 && <span className="small dim">タグのあるシェーダーがありません</span>}
          {tags.map((t) => {
            const st = tagState(t)
            return (
              <button
                key={t}
                className={`btn btn--small vrule__tag vrule__tag--${st}`}
                onClick={() => cycleTag(t)}
                title="押すたびに：指定なし → このタグのものだけ使う → このタグのものを除く"
              >
                {st === 'use' ? '＋ ' : st === 'exclude' ? '− ' : ''}
                {t}
              </button>
            )
          })}
        </div>
      </div>
      <div className="vrule__row">
        <span className="label vrule__key">EXCLUDE</span>
        <div className="vrule__tags">
          {excluded.map((id) => (
            <span key={id} className="vrule__chip mono small">
              {nameOf(id)}
              <button className="icon-btn" onClick={() => onChange({ ...r, excludeIds: excluded.filter((x) => x !== id) })} title="除外をやめる">
                ×
              </button>
            </span>
          ))}
          <select
            className="mixselect"
            value=""
            onChange={(e) => e.target.value && onChange({ ...r, excludeIds: [...excluded, e.target.value] })}
            title="この曲では使わないシェーダーを足す"
          >
            <option value="">＋ 使わないシェーダー</option>
            {list
              .filter((s) => !excluded.includes(s.id))
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
          </select>
        </div>
      </div>
      <div className="vrule__foot small dim">
        {isEmptyRule(r) ? fallbackNote : '固定があれば固定だけ。無ければ、タグと除外で絞った中からオートVJが選ぶ（使えるものが無くなったら全部から）'}
        {!isEmptyRule(r) && (
          <button className="btn btn--small" onClick={() => onChange(null)}>
            CLEAR
          </button>
        )}
      </div>
    </div>
  )
}
