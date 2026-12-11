import { useMemo, useState } from 'react'
import type { ShaderInfo } from '@shared/shader'
import { Frame } from '../components/Frame'
import { useLibrary } from '../state/library'
import { useShaders } from '../state/shaders'

type Filter = 'ALL' | 'FAVORITES' | 'ERRORS' | 'EXCLUDED'
const FILTERS: Filter[] = ['ALL', 'FAVORITES', 'ERRORS', 'EXCLUDED']

export function ShadersScreen() {
  const { list, folder, currentId, errors, thumbnails } = useShaders()
  const hotReload = useLibrary((s) => s.settings.hotReload)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('ALL')
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    return list.filter((s) => {
      if (filter === 'FAVORITES' && !s.favorite) return false
      if (filter === 'ERRORS' && !errors[s.id]) return false
      if (filter === 'EXCLUDED' && !s.excluded) return false
      if (!q) return true
      return `${s.name} ${s.fileName} ${s.tags.join(' ')}`.toLowerCase().includes(q)
    })
  }, [list, query, filter, errors])

  const selected = list.find((s) => s.id === (selectedId ?? currentId)) ?? null

  return (
    <div className="shaders">
      <div className="shaders__main">
        <header className="shaders__bar">
          <input
            className="input"
            placeholder="検索（名前・タグ）"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="btn-group">
            {FILTERS.map((f) => (
              <button key={f} className={`btn btn--small ${filter === f ? 'is-on' : ''}`} onClick={() => setFilter(f)}>
                {f}
              </button>
            ))}
          </div>
          <span className="mono small dim ellipsis shaders__folder" title={folder}>
            {folder}
          </span>
          <span className={`tag ${hotReload ? '' : 'tag--off'}`}>HOT RELOAD {hotReload ? 'ON' : 'OFF'}</span>
          <button className="btn btn--small" onClick={() => void window.daru.shaders.openFolder()}>
            OPEN FOLDER
          </button>
        </header>

        {list.length === 0 ? (
          <div className="empty">
            <p>シェーダーがありません。</p>
            <p className="small dim">
              フォルダに .frag / .glsl ファイルを置くと自動で読み込みます（SETTINGS でフォルダを変えられます）。
            </p>
          </div>
        ) : (
          <div className="shader-grid">
            {shown.map((s) => (
              <ShaderCard
                key={s.id}
                shader={s}
                thumb={thumbnails[s.id]}
                error={errors[s.id]}
                onAir={s.id === currentId}
                selected={s.id === selected?.id}
                onSelect={() => setSelectedId(s.id)}
                onOutput={() => useShaders.getState().select(s.id)}
              />
            ))}
            {shown.length === 0 && <div className="empty small">条件に合うシェーダーがありません。</div>}
          </div>
        )}
      </div>

      <aside className="shaders__detail">
        {selected ? <ShaderDetail shader={selected} /> : <div className="empty small">シェーダーを選んでください</div>}
      </aside>
    </div>
  )
}

function ShaderCard({
  shader,
  thumb,
  error,
  onAir,
  selected,
  onSelect,
  onOutput,
}: {
  shader: ShaderInfo
  thumb: string | undefined
  error: string | undefined
  onAir: boolean
  selected: boolean
  onSelect: () => void
  onOutput: () => void
}) {
  return (
    <div
      className={`shader-card ${selected ? 'is-selected' : ''} ${shader.excluded ? 'is-excluded' : ''}`}
      onClick={onSelect}
      onDoubleClick={onOutput}
      title="ダブルクリックで出力"
    >
      <div className="shader-card__thumb">
        {thumb ? <img src={thumb} alt="" draggable={false} /> : <span className="label">{error ? 'COMPILE ERROR' : '…'}</span>}
        {onAir && <span className="shader-card__onair label">ON AIR</span>}
        {error && <span className="tag tag--error shader-card__err">ERROR</span>}
      </div>
      <div className="shader-card__meta">
        <span className="ellipsis shader-card__name">{shader.name}</span>
        <button
          className={`icon-btn star ${shader.favorite ? 'is-on' : ''}`}
          onClick={(e) => {
            e.stopPropagation()
            useShaders.getState().toggleFavorite(shader.id)
          }}
          title="お気に入り"
        >
          {shader.favorite ? '★' : '☆'}
        </button>
      </div>
      <div className="shader-card__tags mono small dim ellipsis">
        {shader.excluded ? 'EXCLUDED · ' : ''}
        {shader.tags.join(' · ') || '—'}
      </div>
    </div>
  )
}

function ShaderDetail({ shader }: { shader: ShaderInfo }) {
  const error = useShaders((s) => s.errors[shader.id])
  const onAir = useShaders((s) => s.currentId === shader.id)
  const thumb = useShaders((s) => s.thumbnails[shader.id])
  const [lo, hi] = shader.energyRange

  return (
    <div className="detail">
      <Frame className="detail__thumb">
        {thumb ? <img src={thumb} alt="" draggable={false} /> : <span className="label">NO PREVIEW</span>}
      </Frame>
      <h2 className="detail__name">{shader.name}</h2>
      <div className="mono small dim ellipsis" title={shader.filePath}>
        {shader.fileName}
      </div>

      <div className="btn-row detail__actions">
        <button className={`btn ${onAir ? 'is-on' : ''}`} onClick={() => useShaders.getState().select(shader.id)}>
          {onAir ? 'ON AIR' : 'OUTPUT NOW'}
        </button>
        <button className="btn" onClick={() => void window.daru.shaders.openFile(shader.id)}>
          OPEN
        </button>
        <button
          className={`btn ${shader.excluded ? 'is-on' : ''}`}
          onClick={() => useShaders.getState().toggleExcluded(shader.id)}
          title="オートVJで選ばない（ステップ6）"
        >
          EXCLUDE
        </button>
        <button
          className={`btn ${shader.favorite ? 'is-on' : ''}`}
          onClick={() => useShaders.getState().toggleFavorite(shader.id)}
        >
          ★
        </button>
      </div>

      {error && (
        <section className="detail__block detail__error">
          <span className="label">COMPILE ERROR</span>
          <pre>{error}</pre>
          <p className="small dim">直前のシェーダーを表示し続けています。保存すると自動で読み直します。</p>
        </section>
      )}
      {shader.metaError && (
        <section className="detail__block detail__error">
          <span className="label">JSON ERROR</span>
          <pre>{shader.metaError}</pre>
        </section>
      )}

      <section className="detail__block">
        <span className="label">TAGS</span>
        <div className="small">{shader.tags.join(', ') || '—'}</div>
      </section>

      <section className="detail__block">
        <span className="label">ENERGY RANGE</span>
        <div className="energy">
          <div className="energy__track">
            <span className="energy__range" style={{ left: `${lo * 100}%`, width: `${(hi - lo) * 100}%` }} />
          </div>
          <span className="mono small">
            {lo.toFixed(2)} – {hi.toFixed(2)}
          </span>
        </div>
        <p className="small dim">オートVJがこのシェーダーを選ぶ盛り上がりの範囲（ステップ6で使用）</p>
      </section>

      <section className="detail__block">
        <span className="label">PARAMS</span>
        <p className="small dim">
          {shader.params.length > 0
            ? `${shader.params.map((p) => p.name).join(', ')}（スライダーはステップ6）`
            : 'なし（スライダーはステップ6）'}
        </p>
      </section>
    </div>
  )
}
