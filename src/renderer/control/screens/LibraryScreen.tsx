import { openTimeline } from '../state/timelineEdit'
import { autoOrder } from '@shared/autoOrder'
import { VisualRuleEditor } from '../components/VisualRuleEditor'
import { describeRule } from '@shared/visualRule'
import { MixChip } from '../components/NextMix'
import { askConfirm } from '../components/ConfirmDialog'
import { useMemo, useState, useEffect, useRef } from 'react'
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import type { Playlist, Track } from '@shared/types'
import { playlistDurationMs, useLibrary } from '../state/library'
import { useAnalysis } from '../state/analysis'
import { playPlaylist, usePlayer } from '../state/player'
import { formatMs } from '../util/format'
import { PLAYLIST_TEMPO_MAX_PCT, parseTargetBpm, playlistTempo } from '@shared/playlistTempo'
import { matchOf } from '@shared/keyMatch'
import { camelot } from '@shared/beatDetect'

export function LibraryScreen({ onPlay }: { onPlay: () => void }) {
  const view = useLibrary((s) => s.view)
  const playlists = useLibrary((s) => s.playlists)
  const playlist = view.kind === 'playlist' ? playlists.find((p) => p.id === view.id) : undefined

  return (
    <div className="library">
      <Sidebar />
      <div className="library__main">
        {playlist ? <PlaylistView playlist={playlist} onPlay={onPlay} /> : <AllTracksView />}
        <DropArea targetPlaylistId={playlist?.id ?? null} />
      </div>
    </div>
  )
}

// ---------------- 左：プレイリスト一覧・取り込み ----------------

function Sidebar() {
  const { playlists, view, tracks, importProgress, lastImport } = useLibrary()
  const { setView, createPlaylist, importFolders, rescan } = useLibrary.getState()
  const playingId = usePlayer((s) => s.playlistId)
  const trackCount = Object.keys(tracks).length

  return (
    <aside className="library__side">
      <section className="side-block">
        <header className="side-block__head">
          <span className="label">PLAYLISTS</span>
          <button
            className="btn btn--small"
            onClick={() => {
              const id = createPlaylist()
              renameNext = id
              setView({ kind: 'playlist', id })
            }}
          >
            + NEW
          </button>
        </header>
        <ul className="side-list">
          {playlists.map((p) => (
            <li key={p.id}>
              <button
                className={`side-item ${view.kind === 'playlist' && view.id === p.id ? 'is-on' : ''}`}
                onClick={() => setView({ kind: 'playlist', id: p.id })}
              >
                <span className="ellipsis">
                  {playingId === p.id ? '▶ ' : ''}
                  {p.name}
                </span>
                <span className="mono small">{p.trackIds.length}</span>
              </button>
            </li>
          ))}
          {playlists.length === 0 && <li className="side-empty small">まだありません</li>}
        </ul>
      </section>

      <section className="side-block">
        <header className="side-block__head">
          <span className="label">LIBRARY</span>
        </header>
        <ul className="side-list">
          <li>
            <button
              className={`side-item ${view.kind === 'all' ? 'is-on' : ''}`}
              onClick={() => setView({ kind: 'all' })}
            >
              <span>ALL TRACKS</span>
              <span className="mono small">{trackCount}</span>
            </button>
          </li>
        </ul>
        <div className="btn-col">
          <button className="btn" onClick={() => void importFolders()} disabled={!!importProgress}>
            + ADD FOLDER
          </button>
          <button className="btn" onClick={() => void rescan()} disabled={!!importProgress}>
            RESCAN
          </button>
        </div>
      </section>

      <section className="side-block">
        <header className="side-block__head">
          <span className="label">ANALYSIS</span>
        </header>
        {importProgress ? (
          <div className="progress">
            <div className="progress__bar">
              <span
                style={{
                  width: `${importProgress.total ? (importProgress.done / importProgress.total) * 100 : 0}%`,
                }}
              />
            </div>
            <div className="mono small">
              {importProgress.done}/{importProgress.total}
            </div>
            <div className="small ellipsis dim">{importProgress.current ?? ''}</div>
          </div>
        ) : lastImport ? (
          <div className="small">
            <div className="mono">
              +{lastImport.added} NEW / {lastImport.updated} UPDATED
            </div>
            {lastImport.failed.length > 0 && (
              <details className="failed">
                <summary className="mono">{lastImport.failed.length} FAILED</summary>
                <ul>
                  {lastImport.failed.map((f) => (
                    <li key={f.filePath} className="ellipsis" title={f.reason}>
                      {f.filePath}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        ) : (
          <AnalysisNote />
        )}
      </section>
    </aside>
  )
}

/** 取り込みがまだ無いとき：拍・キーの解析の進み具合 */
function AnalysisNote() {
  const { current, pending, done } = useAnalysis()
  const title = useLibrary((s) => (current ? (s.tracks[current]?.title ?? null) : null))
  const left = pending.length + (current ? 1 : 0)
  if (left === 0) return <div className="small dim">曲を取り込むと、裏で BPM・1拍目・キーを解析する</div>
  // 進み具合：今回の解析を始めてから終わった曲 ÷（終わった曲＋残り）
  const pct = Math.round((done / Math.max(1, done + left)) * 100)
  return (
    <div className="analysis-note">
      <div className="mono small">
        ANALYZING · 残り {left} 曲 · {pct}%
      </div>
      <div className="analysis-note__bar">
        <i style={{ width: `${pct}%` }} />
      </div>
      {title && <div className="small dim ellipsis">{title}</div>}
    </div>
  )
}

// ---------------- 右：プレイリストの曲順 ----------------

/** 作ったばかりのプレイリスト：開いたらすぐ名前を入力できるようにする */
let renameNext: string | null = null

function PlaylistView({ playlist, onPlay }: { playlist: Playlist; onPlay: () => void }) {
  const tracks = useLibrary((s) => s.tracks)
  const repeat = useLibrary((s) => s.settings.repeat)
  const { renamePlaylist, deletePlaylist, setPlaylistTracks, removeTrackFromPlaylist, setPlaylistShuffle } =
    useLibrary.getState()
  const playingTrack = usePlayer((s) => (s.playlistId === playlist.id ? s.currentTrackId : null))
  const failed = usePlayer((s) => s.failedTrackIds)
  const [name, setName] = useState(playlist.name)
  const [showVisual, setShowVisual] = useState(false)
  // 曲順のおまかせ（F-4）：並べる前の順を覚えておき、UNDO で戻す（並べた後に手で動かしたら消す）
  const [ordered, setOrdered] = useState<{ before: string[]; after: string[] } | null>(null)
  const canUndoOrder = !!ordered && ordered.after.join('\u0001') === playlist.trackIds.join('\u0001')
  const runAutoOrder = (): void => {
    const items = playlist.trackIds.map((id) => {
      const t = tracks[id]
      return { id, bpm: playlist.bpmOverrides?.[id] ?? t?.bpm ?? null, key: t?.key ?? t?.detectedKey ?? null }
    })
    const after = autoOrder(items)
    setOrdered({ before: playlist.trackIds, after })
    setPlaylistTracks(playlist.id, after)
  }
  const [editingFor, setEditingFor] = useState(playlist.id)
  if (editingFor !== playlist.id) {
    setEditingFor(playlist.id)
    setName(playlist.name)
  }
  // 名前が外から変わった（フォルダ名で作り直した・別の画面で変えた）ら合わせる
  const [shownName, setShownName] = useState(playlist.name)
  if (shownName !== playlist.name) {
    setShownName(playlist.name)
    setName(playlist.name)
  }
  const nameRef = useRef<HTMLInputElement>(null)
  const startRename = (): void => {
    nameRef.current?.focus()
    nameRef.current?.select()
  }
  useEffect(() => {
    if (renameNext === playlist.id) {
      renameNext = null
      startRename()
    }
  }, [playlist.id])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  const onDragEnd = (e: DragEndEvent): void => {
    const { active, over } = e
    if (!over || active.id === over.id) return
    const from = playlist.trackIds.indexOf(String(active.id))
    const to = playlist.trackIds.indexOf(String(over.id))
    if (from < 0 || to < 0) return
    setPlaylistTracks(playlist.id, arrayMove(playlist.trackIds, from, to))
  }

  const play = (startTrackId?: string): void => {
    playPlaylist(playlist.id, startTrackId)
    onPlay()
  }

  return (
    <section className="pl">
      <header className="pl__head">
        <input
          ref={nameRef}
          className="pl__name"
          title="クリックして名前を変える（Enter で確定、Esc で戻す）"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => (name.trim() ? renamePlaylist(playlist.id, name) : setName(playlist.name))}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
            else if (e.key === 'Escape') {
              setName(playlist.name)
              requestAnimationFrame(() => nameRef.current?.blur())
            }
          }}
          aria-label="プレイリスト名"
        />
        <button className="btn btn--small" onClick={startRename} title="プレイリストの名前を変える">
          RENAME
        </button>
        <button
          className={`btn btn--small ${showVisual ? 'is-on' : ''}`}
          onClick={() => setShowVisual((v) => !v)}
          title="このプレイリストの曲でオートVJが使うシェーダーの既定（曲ごとの指定は TRACKS）"
        >
          VISUAL{playlist.visual ? ' ●' : ''}
        </button>
        <span className="mono small dim">
          {playlist.trackIds.length} TRACKS · {formatMs(playlistDurationMs(playlist, tracks))}
        </span>
        <div className="pl__actions">
          <button className="btn btn--play" onClick={() => play()} disabled={playlist.trackIds.length === 0}>
            ▶ PLAY
          </button>
          <button
            className={`btn ${playlist.shuffle ? 'is-on' : ''}`}
            onClick={() => setPlaylistShuffle(playlist.id, !playlist.shuffle)}
          >
            SHUFFLE
          </button>
          {canUndoOrder ? (
            <button className="btn" onClick={() => { setPlaylistTracks(playlist.id, ordered!.before); setOrdered(null) }} title="おまかせで並べる前の順に戻す">
              UNDO ORDER
            </button>
          ) : (
            <button className="btn" onClick={runAutoOrder} disabled={playlist.trackIds.length < 3} title="キーの相性と BPM の近さで、つなぎやすい順に並べる（先頭の曲は動かさない）">
              AUTO ORDER
            </button>
          )}
          <button
            className="btn"
            onClick={async () => {
              const ok = await askConfirm({
                title: 'DELETE PLAYLIST',
                message: `プレイリスト「${playlist.name}」を削除しますか？\n曲データ（BPM・1拍目など）と、つなぎの設定は残ります。`,
                okLabel: 'DELETE',
                danger: true,
              })
              if (ok) deletePlaylist(playlist.id)
            }}
          >
            DELETE
          </button>
        </div>
      </header>

      {showVisual && (
        <div className="pl__visual">
          <VisualRuleEditor
            rule={playlist.visual}
            onChange={(r) => useLibrary.getState().setPlaylistVisual(playlist.id, r)}
            fallbackNote="指定なし：全部のシェーダーから選ぶ。曲ごとの指定（TRACKS の VISUAL）があれば、そちらが優先"
          />
        </div>
      )}

      {playlist.trackIds.length === 0 ? (
        <div className="empty">
          <p>曲がありません。</p>
          <p className="small dim">
            「+ ADD FOLDER」で取り込むか、下の枠にファイル・フォルダをドロップしてください。ALL
            TRACKSから追加することもできます。
          </p>
        </div>
      ) : (
        // DndContext は中に div を作るので、table の外に置く
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th className="col-handle" />
                <th className="col-no">#</th>
                <th>TITLE</th>
                <th>ARTIST</th>
                <th className="col-num col-bpm" title="クリックで、このプレイリストで鳴らす BPM を変えられる（音程はそのまま）">
                  BPM
                </th>
                <th className="col-num">KEY</th>
                <th className="col-num">TIME</th>
                <th className="col-num">MATCH</th>
                <th className="col-x" />
              </tr>
            </thead>
            <SortableContext items={playlist.trackIds} strategy={verticalListSortingStrategy}>
                {playlist.trackIds.map((id, i) => (
                  <SortableRow
                    key={id}
                    id={id}
                    playlistId={playlist.id}
                    index={i}
                    track={tracks[id]}
                    nextId={
                      playlist.trackIds[i + 1] ??
                      (repeat && playlist.trackIds.length > 1 ? playlist.trackIds[0] : null)
                    }
                    playing={playingTrack === id}
                    failed={failed.includes(id)}
                    onPlay={() => play(id)}
                    onRemove={() => removeTrackFromPlaylist(playlist.id, id)}
                  />
                ))}
            </SortableContext>
          </table>
        </div>
        </DndContext>
      )}
    </section>
  )
}

/** 表の列の数（曲と曲のあいだの行を全部の列にまたがせる） */
const PL_COLS = 9

/** プレイリストの1曲：曲の行と、その下に次の曲へのつなぎの行（Spotify の Mix のように曲と曲のあいだに出す）。並べ替えはまとめて動く */
function SortableRow({
  id,
  playlistId,
  index,
  track,
  nextId,
  playing,
  failed,
  onPlay,
  onRemove,
}: {
  id: string
  playlistId: string
  index: number
  track: Track | undefined
  nextId: string | null
  playing: boolean
  failed: boolean
  onPlay: () => void
  onRemove: () => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id })
  const style = {
    transform: CSS.Translate.toString(transform),
    transition,
  }
  return (
    <tbody ref={setNodeRef} style={style} className={`pl-item ${isDragging ? 'is-dragging' : ''}`}>
    <tr
      className={`${playing ? 'is-playing' : ''} ${isDragging ? 'is-dragging' : ''} ${failed ? 'is-failed' : ''}`}
      onDoubleClick={onPlay}
      title="ダブルクリックでここから再生"
    >
      <td className="col-handle" {...attributes} {...listeners} title="ドラッグで並べ替え">
        ⋮⋮
      </td>
      <td className="col-no mono">{playing ? '▶' : String(index + 1).padStart(2, '0')}</td>
      <td className="ellipsis">
        {track?.title ?? '(見つからない曲)'}
        {track?.visual && (
          <span className="vmark mono small" title={`この曲のシェーダーの指定：${describeRule(track.visual, (id) => id)}`}>
            {track.visual.fixed ? '▣' : '◧'}
          </span>
        )}
        {track && (
          <button
            className={`tlmark mono ${track.timeline?.length ? 'is-on' : ''}`}
            onClick={(e) => (e.stopPropagation(), openTimeline(track.id))}
            onDoubleClick={(e) => e.stopPropagation()}
            title={track.timeline?.length ? `タイムライン：${track.timeline.length} 区間（押して編集）` : 'タイムラインを開く（小節にシーン・シェーダーを割り当てる）'}
          >
            TL
          </button>
        )}
      </td>
      <td className="ellipsis dim">{track?.artist ?? ''}</td>
      <td className="col-num mono col-bpm">
        <BpmCell playlistId={playlistId} trackId={id} track={track} />
      </td>
      <td className={`col-num mono ${track?.key ? '' : 'dim'}`} title={track?.key ? undefined : '自動判定したキー（TRACKS で確定できる）'}>
        {keyLabel(track)}
      </td>
      <td className="col-num mono">{failed ? 'SKIP' : <PlaylistTime playlistId={playlistId} trackId={id} track={track} />}</td>
      <td className="col-num mono">
        <MatchCell playlistId={playlistId} fromId={id} toId={nextId} />
      </td>
      <td className="col-x">
        <button className="icon-btn" onClick={onRemove} title="プレイリストから外す">
          ×
        </button>
      </td>
    </tr>
    {nextId && (
      <tr className="mixrow">
        <td className="col-handle" />
        <td colSpan={PL_COLS - 1}>
          <MixChip fromId={id} toId={nextId} playlistId={playlistId} />
        </td>
      </tr>
    )}
    </tbody>
  )
}


/** このプレイリストでの曲の速さ（BPM を変えていなければ 1） */
function useTempo(playlistId: string, trackId: string, track: Track | undefined): number {
  const playlist = useLibrary((s) => s.playlists.find((p) => p.id === playlistId))
  return playlistTempo(playlist, trackId, track?.bpm)
}

/** 曲の長さ。BPM を変えた曲は鳴らす速さでの長さ */
function PlaylistTime({ playlistId, trackId, track }: { playlistId: string; trackId: string; track: Track | undefined }) {
  const tempo = useTempo(playlistId, trackId, track)
  return <>{formatMs((track?.durationMs ?? 0) / tempo)}</>
}

/**
 * BPM の欄。クリックで、このプレイリストで鳴らす BPM を入れられる（例：136 の曲を 150 で）。
 * 曲そのものの BPM は変えない。空にするか元の BPM を入れると元に戻る
 */
function BpmCell({ playlistId, trackId, track }: { playlistId: string; trackId: string; track: Track | undefined }) {
  const target = useLibrary((s) => s.playlists.find((p) => p.id === playlistId)?.bpmOverrides?.[trackId])
  const tempo = useTempo(playlistId, trackId, track)
  const base = track?.bpm ?? null
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  /** 理由の札を出す位置（表の欄は外にはみ出したものを切るので、画面に固定して出す） */
  const inputRef = useRef<HTMLInputElement>(null)
  const errorAt = error && inputRef.current ? inputRef.current.getBoundingClientRect() : null
  const playingHere = usePlayer((s) => s.playlistId === playlistId && Object.values(s.deckTracks).includes(trackId))
  const fmt = (v: number): string => (Math.round(v * 10) / 10).toString()

  const open = (): void => {
    if (!base) return
    setText(target ? fmt(target) : fmt(base))
    setError(null)
    setEditing(true)
  }
  const commit = (): void => {
    const r = parseTargetBpm(text, base)
    if (!r.ok) {
      setError(r.reason)
      return
    }
    useLibrary.getState().setPlaylistBpm(playlistId, trackId, r.bpm)
    setEditing(false)
  }

  if (editing) {
    return (
      <span className="bpm-edit">
        <input
          ref={inputRef}
          className={`bpm-edit__input ${error ? 'is-error' : ''}`}
          autoFocus
          value={text}
          inputMode="decimal"
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            setText(e.target.value)
            setError(null)
          }}
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Enter') commit()
            else if (e.key === 'Escape') setEditing(false)
          }}
          onBlur={() => {
            // 外をクリックしたら、正しい値なら決定、だめなら元のまま閉じる
            const r = parseTargetBpm(text, base)
            if (r.ok) useLibrary.getState().setPlaylistBpm(playlistId, trackId, r.bpm)
            setEditing(false)
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          title={`このプレイリストで鳴らす BPM（元 ${base ? fmt(base) : '—'} の ±${PLAYLIST_TEMPO_MAX_PCT}%）。Enter で決定、空にすると元に戻す`}
        />
        {error && errorAt && (
          <span className="bpm-edit__error" style={{ top: Math.round(errorAt.bottom + 4), right: Math.round(window.innerWidth - errorAt.right) }}>
            {error}
          </span>
        )}
      </span>
    )
  }
  if (!base) return <span title="BPM が分からない曲は変えられません（TRACKS で BPM を入れてください）">—</span>
  const changed = Math.abs(tempo - 1) > 1e-6
  return (
    <button
      className={`bpm-cell ${changed ? 'is-changed' : ''}`}
      onClick={open}
      onDoubleClick={(e) => e.stopPropagation()}
      title={
        changed
          ? `元の BPM ${fmt(base)} を、このプレイリストでは ${fmt(base * tempo)} で鳴らす（音程はそのまま）。クリックで変える${playingHere ? '。鳴っている曲は次に鳴らすときから' : ''}`
          : 'クリックで、このプレイリストで鳴らす BPM を変える（音程はそのまま）'
      }
    >
      {changed ? (
        <>
          <span className="dim">{fmt(base)}</span> → {fmt(base * tempo)}
        </>
      ) : (
        fmt(base)
      )}
    </button>
  )
}



/** キーの表示（カメロット表記つき）。確定していなければ自動判定した値 */
function keyLabel(t: Track | undefined): string {
  const k = t ? (t.key ?? t.detectedKey) : null
  if (!k) return '—'
  const c = camelot(k)
  return c ? `${k} ${c}` : k
}

/** MATCH 列：次の曲との相性（キーのカメロット表記とテンポの差）。BPM を変えた曲は鳴らす BPM で比べる */
function MatchCell({ playlistId, fromId, toId }: { playlistId: string; fromId: string; toId: string | null }) {
  const a = useLibrary((s) => s.tracks[fromId])
  const b = useLibrary((s) => (toId ? s.tracks[toId] : undefined))
  const playlist = useLibrary((s) => s.playlists.find((p) => p.id === playlistId))
  const maxPct = useLibrary((s) => s.settings.beatMatchMaxPct)
  if (!toId || !a || !b) return <span className="dim">—</span>
  const side = (t: Track, id: string) => ({
    camelot: camelot(t.key ?? t.detectedKey),
    bpm: t.bpm ? t.bpm * playlistTempo(playlist, id, t.bpm) : null,
  })
  const r = matchOf(side(a, fromId), side(b, toId), maxPct)
  return (
    <span className={`match match--${r.level}`} title={`次の曲との相性：${r.note}`}>
      {r.text}
    </span>
  )
}

// ---------------- 右：全曲一覧 ----------------

function AllTracksView() {
  const tracks = useLibrary((s) => s.tracks)
  const playlists = useLibrary((s) => s.playlists)
  const { addTracksToPlaylist, createPlaylist, setView } = useLibrary.getState()
  const [query, setQuery] = useState('')
  const [target, setTarget] = useState<string>('')
  const targetId = playlists.some((p) => p.id === target) ? target : (playlists[0]?.id ?? '')
  const targetPl = playlists.find((p) => p.id === targetId)

  const list = useMemo(() => {
    const q = query.trim().toLowerCase()
    const all = Object.values(tracks).sort(
      (a, b) => a.artist.localeCompare(b.artist, 'ja') || a.title.localeCompare(b.title, 'ja'),
    )
    if (!q) return all
    return all.filter((t) => `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(q))
  }, [tracks, query])

  const addAll = (): void => {
    const ids = list.map((t) => t.id)
    if (targetPl) addTracksToPlaylist(targetPl.id, ids)
    else setView({ kind: 'playlist', id: createPlaylist(undefined, ids) })
  }

  return (
    <section className="pl">
      <header className="pl__head">
        <span className="pl__title">ALL TRACKS</span>
        <input
          className="input"
          placeholder="検索（曲名・アーティスト・アルバム）"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="pl__actions">
          <label className="label">
            ADD TO{' '}
            <select className="input" value={targetId} onChange={(e) => setTarget(e.target.value)}>
              {playlists.length === 0 && <option value="">（新しいプレイリスト）</option>}
              {playlists.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <button className="btn" onClick={addAll} disabled={list.length === 0}>
            + ADD {query ? 'RESULTS' : 'ALL'}
          </button>
        </div>
      </header>

      {list.length === 0 ? (
        <div className="empty">
          <p>{query ? '見つかりません。' : '曲がありません。'}</p>
          {!query && <p className="small dim">「+ ADD FOLDER」で音源フォルダを取り込んでください。</p>}
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>TITLE</th>
                <th>ARTIST</th>
                <th>ALBUM</th>
                <th className="col-num">BPM</th>
                <th className="col-num">KEY</th>
                <th className="col-num">TIME</th>
                <th className="col-add" />
              </tr>
            </thead>
            <tbody>
              {list.map((t) => {
                const inTarget = targetPl?.trackIds.includes(t.id) ?? false
                return (
                  <tr key={t.id} title={t.filePath}>
                    <td className="ellipsis">{t.title}</td>
                    <td className="ellipsis dim">{t.artist}</td>
                    <td className="ellipsis dim">{t.album}</td>
                    <td className="col-num mono">{t.bpm ?? '—'}</td>
                    <td className="col-num mono">{t.key ?? '—'}</td>
                    <td className="col-num mono">{formatMs(t.durationMs)}</td>
                    <td className="col-add">
                      <button
                        className="btn btn--small"
                        disabled={inTarget}
                        onClick={() =>
                          targetPl
                            ? addTracksToPlaylist(targetPl.id, [t.id])
                            : setView({ kind: 'playlist', id: createPlaylist(undefined, [t.id]) })
                        }
                      >
                        {inTarget ? 'ADDED' : '+ ADD'}
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

// ---------------- ドロップ領域 ----------------

function DropArea({ targetPlaylistId }: { targetPlaylistId: string | null }) {
  const [over, setOver] = useState(false)
  const importDropped = useLibrary((s) => s.importDropped)
  const busy = useLibrary((s) => !!s.importProgress)

  return (
    <div
      className={`drop ${over ? 'is-over' : ''}`}
      onDragOver={(e) => {
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        const paths = [...e.dataTransfer.files].map((f) => window.daru.getPathForFile(f)).filter(Boolean)
        void importDropped(paths, targetPlaylistId)
      }}
    >
      <span className="label">DROP</span>
      <span>
        {busy
          ? '取り込み中…'
          : targetPlaylistId
            ? 'ファイル・フォルダをここにドロップ → 取り込んでこのプレイリストに追加'
            : 'ファイル・フォルダをここにドロップ → ライブラリに取り込む'}
      </span>
    </div>
  )
}
