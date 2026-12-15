import { openShaderEditor } from '../state/shaderEdit'
import { errorLines, HEAVY_MS, sortShaders, usedInputs, type ShaderSort } from '@shared/shaderInfo'
import { askConfirm } from '../components/ConfirmDialog'
import type { VjSet } from '@shared/vjSet'
import { deleteVjSet, newVjSet, renameVjSet, setActiveVjSet, toggleInVjSet } from '../state/vjSets'
import { ShaderPreview } from '../components/ShaderPreview'
import { usePlayer } from '../state/player'
import { toggleTrackExclude, toggleTrackFixed } from '../state/visual'
import { describeRule } from '@shared/visualRule'
import { useEffect, useMemo, useState } from 'react'
import type { ShaderInfo, ShaderParam } from '@shared/shader'
import { Frame } from '../components/Frame'
import { useLibrary } from '../state/library'
import { savedParams, useShaders } from '../state/shaders'
import { isSceneKey } from '@shared/scene'
import { useVjCandidates } from '../state/autoVj'

type Filter = 'ALL' | 'FAVORITES' | 'ERRORS' | 'EXCLUDED'
const FILTERS: Filter[] = ['ALL', 'FAVORITES', 'ERRORS', 'EXCLUDED']

export function ShadersScreen() {
  const { list, folder, currentId, errors, thumbnails } = useShaders()
  const hotReload = useLibrary((s) => s.settings.hotReload)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('ALL')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [sort, setSort] = useState<ShaderSort>('name')
  const usage = useLibrary((s) => s.settings.shaderUsage)
  const costs = useShaders((s) => s.costs)
  const cand = useVjCandidates()
  const activeSet = useLibrary((s) => s.settings.vjSets.find((x) => x.id === s.settings.vjSetActive) ?? null)

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    const filtered = list.filter((s) => {
      if (filter === 'FAVORITES' && !s.favorite) return false
      if (filter === 'ERRORS' && !errors[s.id]) return false
      if (filter === 'EXCLUDED' && !s.excluded) return false
      if (!q) return true
      return `${s.name} ${s.fileName} ${s.tags.join(' ')}`.toLowerCase().includes(q)
    })
    return sortShaders(filtered, sort, usage)
  }, [list, query, filter, errors, sort, usage])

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
          <select className="mixselect shaders__sort" value={sort} onChange={(e) => setSort(e.target.value as ShaderSort)} aria-label="並べ方" title="並べ方">
            <option value="name">名前順</option>
            <option value="energy">盛り上がりの範囲順</option>
            <option value="recent">最近使った順</option>
            <option value="count">よく使った順</option>
          </select>
          <span className="mono small dim ellipsis shaders__folder" title={folder}>
            {folder}
          </span>
          <span className={`tag ${hotReload ? '' : 'tag--off'}`}>HOT RELOAD {hotReload ? 'ON' : 'OFF'}</span>
          <button className="btn btn--small" onClick={() => openShaderEditor(null)} title="新しいシェーダーをエディタで書く">
            ＋ NEW
          </button>
          <button className="btn btn--small" onClick={() => void window.daru.shaders.openFolder()}>
            OPEN FOLDER
          </button>
        </header>
        <SetBar />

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
                candidate={cand.ids.has(s.id)}
                selected={s.id === selected?.id}
                onSelect={() => setSelectedId(s.id)}
                onOutput={() => useShaders.getState().select(s.id)}
                set={activeSet}
                cost={costs[s.id]}
              />
            ))}
            {shown.length === 0 && <div className="empty small">条件に合うシェーダーがありません。</div>}
          </div>
        )}
      </div>

      <aside className="shaders__detail">
        {selected ? <ShaderDetail shader={selected} energy={cand.energy} candidate={cand.ids.has(selected.id)} /> : <div className="empty small">シェーダーを選んでください</div>}
      </aside>
    </div>
  )
}

/** セット（A-6）：オートVJが選ぶ候補を、その日だけ絞る */
function SetBar() {
  const sets = useLibrary((s) => s.settings.vjSets)
  const activeId = useLibrary((s) => s.settings.vjSetActive)
  const active = sets.find((x) => x.id === activeId) ?? null
  return (
    <div className="shaders__sets">
      <span className="label">SET</span>
      <select className="mixselect" value={active?.id ?? ''} onChange={(e) => setActiveVjSet(e.target.value || null)} aria-label="使うセット">
        <option value="">ALL（全部から選ぶ）</option>
        {sets.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}（{s.ids.length}）
          </option>
        ))}
      </select>
      {active && <input className="input shaders__setname" value={active.name} onChange={(e) => renameVjSet(active.id, e.target.value)} aria-label="セットの名前" />}
      <button className="btn btn--small" onClick={() => newVjSet()} title="新しいセットを作る">
        ＋ NEW SET
      </button>
      {active && (
        <button
          className="btn btn--small"
          onClick={async () => {
            const ok = await askConfirm({ title: 'DELETE SET', message: `セット「${active.name}」を消しますか？\nシェーダーとシーンは消えません。`, okLabel: 'DELETE', danger: true })
            if (ok) deleteVjSet(active.id)
          }}
        >
          DELETE
        </button>
      )}
      <span className="small dim ellipsis">
        {active ? (active.ids.length === 0 ? '札の「+ SET」でシェーダーを入れると、オートVJはその中から選びます' : `オートVJは、このセットの ${active.ids.length} 本から選びます（曲の指定があればそちらが先）`) : 'セットを作ると、その日だけオートVJの候補を絞れます'}
      </span>
    </div>
  )
}

function ShaderCard({
  shader,
  thumb,
  error,
  onAir,
  candidate,
  selected,
  onSelect,
  onOutput,
  set,
  cost,
}: {
  shader: ShaderInfo
  thumb: string | undefined
  error: string | undefined
  onAir: boolean
  /** 今の盛り上がりでオートVJが選ぶ候補 */
  candidate: boolean
  selected: boolean
  onSelect: () => void
  onOutput: () => void
  /** 使っているセット（A-6）。あれば札にセットに入れるボタンを出す */
  set: VjSet | null
  /** 1080p の 1 フレームの見込み（ms、S-7） */
  cost: number | undefined
}) {
  const inSet = !!set && set.ids.includes(shader.id)
  // 乗せている間だけ動かす（S-3。ずっと動かすと重い）
  const [hover, setHover] = useState(false)
  const silent = useMemo(() => usedInputs(shader.source + (shader.passes ? '\n' + Object.values(shader.passes).join('\n') : '')).length === 0, [shader])
  return (
    <div
      className={`shader-card ${selected ? 'is-selected' : ''} ${shader.excluded ? 'is-excluded' : ''} ${set && !inSet ? 'is-outset' : ''}`}
      onClick={onSelect}
      onDoubleClick={onOutput}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
      title="ダブルクリックで出力"
    >
      <div className="shader-card__thumb">
        {thumb ? <img src={thumb} alt="" draggable={false} /> : <span className="label">{error ? 'COMPILE ERROR' : '…'}</span>}
        {hover && !error && (
          <div className="shader-card__live">
            <ShaderPreview shaderId={shader.id} overlay={isSceneKey(shader.id) ? 'all' : 'texOnly'} liveFx={false} />
          </div>
        )}
        {cost !== undefined && cost > HEAVY_MS && (
          <span className="tag tag--error shader-card__heavy" title={`1080p で 1 フレーム約 ${cost.toFixed(1)}ms の見込み（16.7ms を超えると 60fps が出ない）。JSON の renderScale を下げると軽くなります`}>
            HEAVY
          </span>
        )}
        {onAir && <span className="shader-card__onair label">ON AIR</span>}
        {error && <span className="tag tag--error shader-card__err">ERROR</span>}
        {candidate && (
          <span className="shader-card__cand label" title="今の盛り上がりで、オートVJが次に選ぶ候補">
            候補
          </span>
        )}
      </div>
      <div className="shader-card__meta">
        <span className="ellipsis shader-card__name">{shader.name}</span>
        {set && (
          <button
            className={`btn btn--small shader-card__set ${inSet ? 'is-on' : ''}`}
            onClick={(e) => {
              e.stopPropagation()
              toggleInVjSet(set.id, shader.id)
            }}
            title={inSet ? `セット「${set.name}」から外す` : `セット「${set.name}」に入れる`}
          >
            {inSet ? 'IN SET' : '+ SET'}
          </button>
        )}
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
        {silent ? 'NO AUDIO · ' : ''}
        {shader.tags.join(' · ') || '—'}
      </div>
    </div>
  )
}

function ShaderDetail({ shader, energy, candidate }: { shader: ShaderInfo; energy: number; candidate: boolean }) {
  const error = useShaders((s) => s.errors[shader.id])
  const onAir = useShaders((s) => s.currentId === shader.id)
  const thumb = useShaders((s) => s.thumbnails[shader.id])

  return (
    <div className="detail">
      <Frame className="detail__thumb">
        {error ? (
          thumb ? <img src={thumb} alt="" draggable={false} /> : <span className="label">NO PREVIEW</span>
        ) : (
          <ShaderPreview shaderId={shader.id} overlay={isSceneKey(shader.id) ? 'all' : 'texOnly'} liveFx={false} />
        )}
        <span className="detail__cue mono small">{onAir ? 'ON AIR' : 'CUE · 出力には出ていない'}</span>
      </Frame>
      <h2 className="detail__name">{shader.name}</h2>
      <div className="mono small dim ellipsis" title={shader.filePath}>
        {shader.fileName}
      </div>

      <div className="btn-row detail__actions">
        <button className={`btn ${onAir ? 'is-on' : ''}`} onClick={() => useShaders.getState().select(shader.id)}>
          {onAir ? 'ON AIR' : 'OUTPUT NOW'}
        </button>
        <button className="btn btn--ink" onClick={() => openShaderEditor(shader.id)} title="アプリの中のエディタで、今の音で動かしながら直す">
          EDIT
        </button>
        <button className="btn" onClick={() => void window.daru.shaders.openFile(shader.id)} title="既定のエディタで開く">
          OPEN
        </button>
        <button
          className={`btn ${shader.excluded ? 'is-on' : ''}`}
          onClick={() => useShaders.getState().toggleExcluded(shader.id)}
          title="オートVJで選ばない"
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

      <ThisTrack shaderId={shader.id} />

      {error && (
        <section className="detail__block detail__error">
          <span className="label">COMPILE ERROR</span>
          <ErrorLines id={shader.id} text={error} source={shader.source} />
          <p className="small dim">直前のシェーダーを表示し続けています。保存すると自動で読み直します。</p>
        </section>
      )}
      {shader.metaError && (
        <section className="detail__block detail__error">
          <span className="label">JSON ERROR</span>
          <pre>{shader.metaError}</pre>
        </section>
      )}

      <TagsEditor shader={shader} />
      <InputsAndCost shader={shader} />

      <EnergyRangeEditor shader={shader} energy={energy} candidate={candidate} />
      <ParamsEditor shader={shader} />
    </div>
  )
}

/** エラーの行（S-6）：行番号を押すとエディタでその行を開く。前後の行も出す */
function ErrorLines({ id, text, source }: { id: string; text: string; source: string }) {
  const lines = source.split(/\r?\n/)
  return (
    <div className="errlines">
      {errorLines(text).map((e, i) => (
        <div key={i} className="errlines__item">
          {e.line !== null ? (
            <button className="btn btn--small errlines__go" onClick={() => openShaderEditor(id, e.line)} title="エディタでこの行を開く">
              L{e.line}
            </button>
          ) : (
            <span className="mono small dim">—</span>
          )}
          <span className="small">{e.message}</span>
          {e.line !== null && e.line <= lines.length && (
            <pre className="errlines__ctx">
              {[e.line - 1, e.line, e.line + 1]
                .filter((n) => n >= 1 && n <= lines.length)
                .map((n) => `${String(n).padStart(4)}${n === e.line ? ' >' : '  '} ${lines[n - 1]}`)
                .join('\n')}
            </pre>
          )}
        </div>
      ))}
    </div>
  )
}

/** タグ（S-4）：足す・消す。シェーダーは同名の JSON に書く */
function TagsEditor({ shader }: { shader: ShaderInfo }) {
  const [text, setText] = useState('')
  const add = (): void => {
    const t = text.trim()
    if (!t) return
    useShaders.getState().setTags(shader.id, [...shader.tags, ...t.split(/[,、\s]+/)])
    setText('')
  }
  return (
    <section className="detail__block">
      <span className="label">TAGS</span>
      <div className="tagedit">
        {shader.tags.map((t) => (
          <span key={t} className="tag tagedit__tag">
            {t}
            <button className="icon-btn" onClick={() => useShaders.getState().setTags(shader.id, shader.tags.filter((x) => x !== t))} aria-label={`${t} を消す`}>
              ✕
            </button>
          </span>
        ))}
        <input
          className="input tagedit__input"
          value={text}
          placeholder="タグを足す"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') add()
          }}
          onBlur={add}
        />
      </div>
      <p className="small dim">曲の指定（A-5）やセットで、タグで選べます。</p>
    </section>
  )
}

/** 使っている音・拍の値（S-5）と重さ（S-7） */
function InputsAndCost({ shader }: { shader: ShaderInfo }) {
  const cost = useShaders((s) => s.costs[shader.id])
  const used = useMemo(() => usedInputs(shader.source + (shader.passes ? '\n' + Object.values(shader.passes).join('\n') : '')), [shader])
  return (
    <section className="detail__block">
      <span className="label">INPUTS</span>
      <div className="inputs">
        {used.length === 0 ? (
          <span className="small">音・拍の値を使っていません（音に反応しない）</span>
        ) : (
          used.map((n) => (
            <span key={n} className="tag mono">
              {n}
            </span>
          ))
        )}
      </div>
      <div className="small">
        重さ：{cost === undefined ? '—' : `1080p で 1 フレーム約 ${cost.toFixed(1)} ms の見込み`}
        {cost !== undefined && cost > HEAVY_MS && <span className="tr-warn"> · 重い。JSON の "renderScale": 0.5 で軽くなります{shader.renderScale ? `（今 ${shader.renderScale}）` : ''}</span>}
      </div>
    </section>
  )
}

/** 今鳴っている曲で、このシェーダーを固定する・使わない（A-5。曲の指定に書く） */
function ThisTrack({ shaderId }: { shaderId: string }) {
  const trackId = usePlayer((s) => s.currentTrackId)
  const track = useLibrary((s) => (trackId ? s.tracks[trackId] : undefined))
  const v = track?.visual
  const fixed = v?.fixed === shaderId
  const excluded = !!v?.excludeIds?.includes(shaderId)
  return (
    <section className="detail__block">
      <span className="label">THIS TRACK</span>
      <div className="small ellipsis">{track ? track.title : '鳴っている曲がありません'}</div>
      <div className="btn-row">
        <button
          className={`btn btn--small ${fixed ? 'is-on' : ''}`}
          disabled={!track}
          onClick={() => track && toggleTrackFixed(track.id, shaderId)}
          title="この曲の間は、このシェーダーだけを出す（もう一度で外す）"
        >
          この曲で固定
        </button>
        <button
          className={`btn btn--small ${excluded ? 'is-on' : ''}`}
          disabled={!track}
          onClick={() => track && toggleTrackExclude(track.id, shaderId)}
          title="この曲では、オートVJがこのシェーダーを選ばない（もう一度で戻す）"
        >
          この曲で使わない
        </button>
      </div>
      {v && <p className="small dim">この曲の指定：{describeRule(v, (id) => useShaders.getState().list.find((s) => s.id === id)?.name ?? id)}（TRACKS の VISUAL で変えられる）</p>}
    </section>
  )
}

/** 盛り上がりの範囲（オートVJがこのシェーダーを選ぶ energy）。つまみを離したときにシェーダーの JSON へ保存する */
function EnergyRangeEditor({ shader, energy, candidate }: { shader: ShaderInfo; energy: number; candidate: boolean }) {
  const [range, setRange] = useState<[number, number]>(shader.energyRange)
  useEffect(() => setRange(shader.energyRange), [shader.id, shader.energyRange])
  const [lo, hi] = range
  const commit = (): void => {
    if (range[0] !== shader.energyRange[0] || range[1] !== shader.energyRange[1]) useShaders.getState().setEnergyRange(shader.id, range)
  }
  const slider = (i: 0 | 1) => (
    <input
      type="range"
      className="energy__slider"
      min={0}
      max={1}
      step={0.05}
      value={range[i]}
      onChange={(e) => {
        const v = Number(e.target.value)
        setRange((r) => (i === 0 ? [Math.min(v, r[1]), r[1]] : [r[0], Math.max(v, r[0])]))
      }}
      onPointerUp={commit}
      onKeyUp={commit}
      onBlur={commit}
      aria-label={i === 0 ? '下限' : '上限'}
    />
  )
  return (
    <section className="detail__block">
      <span className="label">ENERGY RANGE</span>
      <div className="energy">
        <div className="energy__track">
          <span className="energy__range" style={{ left: `${lo * 100}%`, width: `${(hi - lo) * 100}%` }} />
          <span className="energy__now" style={{ left: `${Math.min(1, Math.max(0, energy)) * 100}%` }} title={`今の盛り上がり ${energy.toFixed(2)}`} />
        </div>
        <span className="mono small">
          {lo.toFixed(2)} – {hi.toFixed(2)}
        </span>
      </div>
      <div className="energy__sliders">
        <span className="mono small">MIN</span>
        {slider(0)}
        <span className="mono small">MAX</span>
        {slider(1)}
      </div>
      <div className="mono small energy__status">
        NOW {energy.toFixed(2)} · {candidate ? '候補（オートVJが次に選びうる）' : energy >= lo && energy <= hi ? '範囲内（直近に使ったため今は候補外）' : '範囲外'}
      </div>
      <p className="small dim">オートVJがこのシェーダーを選ぶ盛り上がりの範囲（0〜1）。縦線は今の盛り上がり。シェーダーと同名の JSON に保存する</p>
    </section>
  )
}

/** パラメータのスライダー（F-18）。値は settings.json に保存し、シェーダーの uniform に渡す */
function ParamsEditor({ shader }: { shader: ShaderInfo }) {
  // シェーダーは settings.json の値、シーンはシーンの値（どちらかが変わったら描き直す）
  useLibrary((s) => s.settings.shaderParams[shader.id])
  useLibrary((s) => s.settings.scenes)
  const saved = savedParams(shader.id)
  const shift = useShaders((s) => s.paramShift[shader.id])
  const { setParam, resetParams } = useShaders.getState()
  if (shader.params.length === 0) {
    return (
      <section className="detail__block">
        <span className="label">PARAMS</span>
        <p className="small dim">なし。同名の JSON の params に書くとスライダーが出る（README「シェーダーの書き方」）</p>
      </section>
    )
  }
  const valueOf = (p: ShaderParam) => shift?.[p.name] ?? saved?.[p.name] ?? p.default
  return (
    <section className="detail__block">
      <span className="label">PARAMS</span>
      <div className="params">
        {shader.params.map((p) => {
          const v = valueOf(p)
          return (
            <label key={p.name} className="params__row">
              <span className="mono small ellipsis" title={p.name}>
                {p.name}
              </span>
              {p.type === 'float' && typeof v === 'number' && (
                <>
                  <input
                    type="range"
                    min={p.min ?? 0}
                    max={p.max ?? 1}
                    step={((p.max ?? 1) - (p.min ?? 0)) / 200}
                    value={v}
                    onChange={(e) => setParam(shader.id, p.name, Number(e.target.value))}
                  />
                  <span className="mono small">{v.toFixed(2)}</span>
                </>
              )}
              {p.type === 'color' && Array.isArray(v) && (
                <>
                  <input type="color" value={toHex(v)} onChange={(e) => setParam(shader.id, p.name, fromHex(e.target.value))} />
                  <span className="mono small">{toHex(v)}</span>
                </>
              )}
              {p.type === 'bool' && (
                <>
                  <input type="checkbox" checked={!!v} onChange={(e) => setParam(shader.id, p.name, e.target.checked)} />
                  <span className="mono small">{v ? 'ON' : 'OFF'}</span>
                </>
              )}
            </label>
          )
        })}
      </div>
      <div className="btn-row">
        <button className="btn" onClick={() => resetParams(shader.id)} disabled={!saved && !shift}>
          RESET
        </button>
        {shift && <span className="small dim">オートVJが一時的に動かしています（手で動かすと戻ります）</span>}
      </div>
    </section>
  )
}

function toHex(rgb: number[]): string {
  return '#' + rgb.slice(0, 3).map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('')
}

function fromHex(hex: string): number[] {
  const n = parseInt(hex.slice(1), 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}
