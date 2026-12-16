import { openTimeline } from '../state/timelineEdit'
import { refreshMedia, useLayers } from '../state/layers'
import type { TrackMv } from '@shared/mv'
import { VisualRuleEditor } from '../components/VisualRuleEditor'
import { setTrackVisual } from '../state/visual'
// TRACKS：曲ごとの拍グリッド・BPM・キーの確認と手直し（F-05〜F-07, F-23）
import { useEffect, useMemo, useRef, useState } from 'react'
import { barAtMs, beatAtMs, explicitSections, msAtBeat, type BeatGrid } from '@shared/beatgrid'
import { camelot } from '@shared/beatDetect'
import type { Track } from '@shared/types'
import type { DeckId } from '../../audio/Deck'
import { formatBpm } from '../components/BeatPanel'
import { Frame, Panel } from '../components/Frame'
import { DECK_COLORS } from '../components/Waveform'
import { useAnalysis } from '../state/analysis'
import {
  addMeter,
  moveDownbeatTo,
  nudgeBeat,
  removeMeter,
  scaleBeat,
  setBaseMeter,
  setBpm,
  setKey,
  tap,
} from '../state/beatEdit'
import { useLibrary } from '../state/library'
import { useDetailWaveform } from '../components/useDetailWaveform'
import { player, playPlaylist, trackGrid, usePlayer } from '../state/player'
import { formatMs } from '../util/format'
import { VideoCacheBadge } from '../components/VideoCacheBadge'

type Filter = 'all' | 'todo' | 'failed'

/** 手で確かめていない曲（BPM が自動のまま、またはキーが未入力） */
function isTodo(t: Track): boolean {
  return !(t.bpmSource === 'manual' || t.bpmSource === 'tap') || !t.key
}

export function TracksScreen() {
  const tracks = useLibrary((s) => s.tracks)
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const current = usePlayer((s) => s.currentTrackId)
  const [selected, setSelected] = useState<string | null>(current)

  const list = useMemo(() => {
    const q = query.trim().toLowerCase()
    return Object.values(tracks)
      .filter((t) => (filter === 'todo' ? isTodo(t) : filter === 'failed' ? !!t.analysisError : true))
      .filter((t) => !q || `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(q))
      .sort((a, b) => a.title.localeCompare(b.title, 'ja'))
  }, [tracks, filter, query])

  const counts = useMemo(() => {
    const all = Object.values(tracks)
    return { all: all.length, todo: all.filter(isTodo).length, failed: all.filter((t) => t.analysisError).length }
  }, [tracks])

  const sel = selected ? tracks[selected] : undefined

  return (
    <div className="tracks">
      {sel ? <TrackEditor key={sel.id} track={sel} /> : <div className="empty">下の表から曲を選んでください。</div>}

      <section className="pl tracks__list">
        <header className="pl__head">
          <span className="pl__title">TRACKS</span>
          <div className="seg">
            <button className={`btn btn--small ${filter === 'all' ? 'is-on' : ''}`} onClick={() => setFilter('all')}>
              ALL {counts.all}
            </button>
            <button
              className={`btn btn--small ${filter === 'todo' ? 'is-on' : ''}`}
              onClick={() => setFilter('todo')}
              title="BPM が自動のまま、またはキーが未入力の曲"
            >
              未確認 {counts.todo}
            </button>
            <button className={`btn btn--small ${filter === 'failed' ? 'is-on' : ''}`} onClick={() => setFilter('failed')}>
              FAILED {counts.failed}
            </button>
          </div>
          <AnalysisStatus />
          <div className="pl__actions">
            <input className="input" placeholder="検索" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
        </header>
        <div className="table-wrap">
          <table className="table tracks-table">
            <thead>
              <tr>
                <th>TITLE</th>
                <th>ARTIST</th>
                <th className="col-num">BPM</th>
                <th className="col-src" title="確定：BPM を手で決めてキーも入っている／未確認：BPM が自動のまま、またはキーが未入力">
                  状態
                </th>
                <th className="col-num">KEY</th>
                <th className="col-num">CAM</th>
                <th className="col-num">SIG</th>
                <th className="col-num">1ST</th>
                <th className="col-num">TIME</th>
              </tr>
            </thead>
            <tbody>
              {list.map((t) => (
                <TrackRow key={t.id} t={t} selected={t.id === selected} playing={t.id === current} onSelect={() => setSelected(t.id)} />
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}

function TrackRow({ t, selected, playing, onSelect }: { t: Track; selected: boolean; playing: boolean; onSelect: () => void }) {
  const analyzing = useAnalysis((s) => s.current === t.id || s.pending.includes(t.id))
  const key = t.key ?? t.detectedKey
  const g = trackGrid(t)
  const sig = g ? [...new Set(g.sections.map((s) => `${s.beatsPerBar}/4`))].join('·') : '—'
  return (
    <tr className={`${selected ? 'is-selected' : ''} ${playing ? 'is-playing' : ''}`} onClick={onSelect} title={t.filePath}>
      <td className="ellipsis">
        {playing && (
          <span className="tracks-table__playing" title="再生中">
            ▶{' '}
          </span>
        )}
        {t.title}
      </td>
      <td className="ellipsis dim">{t.artist}</td>
      <td className="col-num mono">{t.bpm ? formatBpm(t.bpm) : '—'}</td>
      <td className="col-src small" title={`BPM：${bpmSourceText(t)} · 1拍目：${offsetSourceText(t)}`}>
        <TrackState t={t} analyzing={analyzing} />
      </td>
      <td className={`col-num mono ${t.key ? '' : 'dim'}`}>{key ?? '—'}</td>
      <td className={`col-num mono ${t.key ? '' : 'dim'}`}>{camelot(key) ?? '—'}</td>
      <td className="col-num mono">{sig}</td>
      <td className="col-num mono">{t.beatOffsetMs !== null ? `${Math.round(t.beatOffsetMs)}` : '—'}</td>
      <td className="col-num mono">{formatMs(t.durationMs)}</td>
    </tr>
  )
}

/** 状態の列：解析中・失敗・BPM未入力・未確認・確定 */
function TrackState({ t, analyzing }: { t: Track; analyzing: boolean }) {
  if (analyzing) return <span className="dim">解析中…</span>
  if (t.analysisError) return <span className="tag tag--error">失敗</span>
  if (!t.bpm) return <span className="track-state track-state--todo">BPM未入力</span>
  if (isTodo(t)) return <span className="track-state track-state--todo">未確認</span>
  return <span className="track-state">確定</span>
}

const bpmSourceText = (t: Track): string =>
  t.bpmSource === 'manual' ? '手入力' : t.bpmSource === 'tap' ? 'タップ' : t.bpmSource === 'detected' ? '自動' : '—'
const offsetSourceText = (t: Track): string => (t.beatOffsetSource === 'manual' ? '手で調整' : t.beatOffsetSource ? '自動' : '—')


function AnalysisStatus() {
  const { current, pending } = useAnalysis()
  if (!current && pending.length === 0) return null
  return <span className="mono small dim">ANALYZING · 残り {pending.length + (current ? 1 : 0)}</span>
}

// ---------------------------------------------------------------------------

/** 曲が載っているデッキ（なければ null） */
function useDeckOf(trackId: string): DeckId | null {
  return usePlayer((s) => (s.deckTracks.A === trackId ? 'A' : s.deckTracks.B === trackId ? 'B' : null))
}

function TrackEditor({ track }: { track: Track }) {
  const deck = useDeckOf(track.id)
  const status = usePlayer((s) => s.status)
  const metronome = usePlayer((s) => s.metronome)
  const reanalyze = useAnalysis((s) => s.reanalyze)
  const analyzing = useAnalysis((s) => s.current === track.id || s.pending.includes(track.id))
  const grid = trackGrid(track)
  const sections = explicitSections(track)
  const [tapCount, setTapCount] = useState(0)
  const [zoomBars, setZoomBars] = useState(8)
  const [follow, setFollow] = useState(true)
  const playingHere = deck !== null && status === 'playing'

  const playHere = (): void => {
    // この曲を一時停止しているなら、その位置から続ける
    if (deck !== null && status === 'paused') {
      void player.play()
      return
    }
    const lib = useLibrary.getState()
    const pl =
      lib.playlists.find((p) => p.id === usePlayer.getState().playlistId && p.trackIds.includes(track.id)) ??
      lib.playlists.find((p) => p.trackIds.includes(track.id))
    if (pl) playPlaylist(pl.id, track.id)
    else void player.playPlaylist(`track:${track.id}`, [track.id], false)
  }

  return (
    <section className="tracked">
      <header className="tracked__head">
        <div className="tracked__title">
          <div className="ellipsis tracked__name">{track.title}</div>
          <div className="ellipsis dim small">{track.artist || ' '}</div>
        </div>
        <span className="mono small dim">
          {analyzing
            ? 'ANALYZING…'
            : track.analysisError
              ? `解析失敗：${track.analysisError}`
              : track.analyzedAt
                ? `検出 ${track.detectedBpm ? `${formatBpm(track.detectedBpm)} BPM` : '—'} · BPM ${bpmSourceText(track)} · 1拍目 ${offsetSourceText(track)}`
                : '未解析'}
        </span>
        <div className="btn-group">
          <button
            className={`btn btn--play ${playingHere ? 'is-on' : ''}`}
            onClick={() => (playingHere ? void player.pause() : playHere())}
            title={playingHere ? '一時停止（もう一度押すと続きから）' : 'この曲を再生する（一時停止中なら続きから。プレイリストに入っていればその位置から）'}
          >
            {playingHere ? '❚❚ PAUSE' : '▶ PLAY'}
          </button>
          <button className="btn" onClick={() => player.stop()} disabled={status === 'stopped'} title="止める">
            ■ STOP
          </button>
          <button
            className={`btn ${metronome ? 'is-on' : ''}`}
            onClick={() => player.setMetronome(!metronome)}
            title="拍ごとにクリックを鳴らす（小節の頭は高い音）。耳で拍のずれを確かめる"
          >
            CLICK
          </button>
          <button className={`btn ${track.timeline?.length ? 'is-on' : ''}`} onClick={() => openTimeline(track.id)} title="タイムライン：この曲の小節にシーン・シェーダーを割り当てる">
            TIMELINE{track.timeline?.length ? ` · ${track.timeline.length}` : ''}
          </button>
          <button className={`btn ${follow ? 'is-on' : ''}`} onClick={() => setFollow(!follow)} title="再生位置に合わせて表示を動かす">
            FOLLOW
          </button>
          <button className="btn" onClick={() => setZoomBars((z) => Math.min(64, z * 2))} title="縮小">
            −
          </button>
          <span className="mono small zoomlabel">{zoomBars} BARS</span>
          <button className="btn" onClick={() => setZoomBars((z) => Math.max(1, z / 2))} title="拡大">
            ＋
          </button>
        </div>
      </header>

      <GridEditor track={track} grid={grid} deck={deck} zoomBars={zoomBars} follow={follow} />

      <div className="tracked__controls">
        <Panel label="1ST BEAT">
          <div className="btn-group">
            <button className="btn" onClick={() => nudgeBeat(track.id, -10)} disabled={!grid}>
              −10ms
            </button>
            <button className="btn" onClick={() => nudgeBeat(track.id, -1)} disabled={!grid}>
              −1
            </button>
            <span className="mono tracked__offset">{track.beatOffsetMs !== null ? `${track.beatOffsetMs.toFixed(1)}ms` : '—'}</span>
            <button className="btn" onClick={() => nudgeBeat(track.id, 1)} disabled={!grid}>
              +1
            </button>
            <button className="btn" onClick={() => nudgeBeat(track.id, 10)} disabled={!grid}>
              +10ms
            </button>
          </div>
          <p className="small dim">波形の上の目盛り（小節番号の帯）をドラッグしても動かせます。</p>
        </Panel>

        <Panel label="TEMPO">
          <div className="btn-group">
            <BpmInput track={track} />
            <button
              className="btn"
              onClick={() => setTapCount(tap())}
              disabled={!playingHere}
              title="再生中にスペースキーでもたたけます（拍に合わせて4回以上で BPM、1回でも拍の位置を合わせる）"
            >
              TAP{tapCount > 0 && playingHere ? ` ${tapCount}` : ''}
            </button>
            <button className="btn" onClick={() => scaleBeat(track.id, 2)} disabled={!grid} title="倍テン（]）">
              ×2
            </button>
            <button className="btn" onClick={() => scaleBeat(track.id, 0.5)} disabled={!grid} title="半テン（[）">
              ÷2
            </button>
          </div>
          <button className="btn btn--small" onClick={() => reanalyze(track.id)} disabled={analyzing} title="手で直した BPM・1拍目・キーも自動検出の値に戻します">
            自動検出のやり直し
          </button>
        </Panel>

        <Panel label="METER">
          <div className="btn-group">
            <span className="label">BASE</span>
            <select
              className="mixselect meter-select"
              value={sections[0]?.beatsPerBar ?? 4}
              disabled={!grid}
              onChange={(e) => setBaseMeter(track.id, Number(e.target.value))}
            >
              {[2, 3, 4, 5, 6, 7].map((n) => (
                <option key={n} value={n}>
                  {n}/4
                </option>
              ))}
            </select>
            <MeterMarkButton track={track} deck={deck} />
          </div>
          {sections.length > 1 && (
            <ul className="meter-list">
              {sections.slice(1).map((s, i) => (
                <li key={s.startMs}>
                  <span className="mono small">
                    {formatMs(s.startMs)} 〜 {s.beatsPerBar}/4 · {formatBpm(Math.round(s.bpm * 100) / 100)}
                  </span>
                  <button className="icon-btn" onClick={() => removeMeter(track.id, i + 1)} title="この印を消す">
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel label="KEY">
          <KeyInput track={track} />
        </Panel>

        <Panel label="VISUAL" className="tracked__visual" right={<span className="small dim">この曲でオートVJが使うシェーダー</span>}>
          <VisualRuleEditor
            rule={track.visual}
            onChange={(r) => setTrackVisual(track.id, r)}
            fallbackNote="指定なし：鳴らしているプレイリストの既定（LIBRARY の VISUAL）、それも無ければ全部のシェーダーから選ぶ"
          />
        </Panel>

        <MvPanel track={track} />
      </div>
    </section>
  )
}

/**
 * この曲の MV（素材フォルダの動画）と頭出し。シーン・既定の重ねに「MV」のレイヤーを置くと、
 * 曲の再生位置に合わせて流れる
 */
function MvPanel({ track }: { track: Track }) {
  const media = useLayers((s) => s.media)
  useEffect(() => {
    void refreshMedia()
  }, [])
  const videos = media?.files.filter((f) => f.kind === 'video') ?? []
  const mv = track.mv ?? null
  const [text, setText] = useState(String(mv?.offsetMs ?? 0))
  useEffect(() => setText(String(mv?.offsetMs ?? 0)), [mv?.offsetMs])
  const save = (next: TrackMv | null): void => void window.daru.updateTrack(track.id, { mv: next })
  const nudge = (d: number): void => {
    if (mv) save({ ...mv, offsetMs: mv.offsetMs + d })
  }
  return (
    <Panel label="MV" right={<span className="small dim">曲の再生位置に合わせて流す動画</span>}>
      <div className="form-row form-row--stack">
        <span className="label">VIDEO</span>
        <select className="mixselect" value={mv?.file ?? ''} onChange={(e) => save(e.target.value ? { file: e.target.value, offsetMs: mv?.offsetMs ?? 0 } : null)}>
          <option value="">なし</option>
          {mv && !videos.some((f) => f.path === mv.file) && <option value={mv.file}>{mv.file}（見つからない）</option>}
          {videos.map((f) => (
            <option key={f.path} value={f.path}>
              {f.path}
            </option>
          ))}
        </select>
        <span className="small dim">
          素材フォルダの動画（MP4・WebM）から選ぶ。音は出さない。MP4・MOV は途切れずに流せるよう、裏で VJ 用に作り直します {mv && <VideoCacheBadge file={mv.file} long />}
        </span>
      </div>
      <div className="form-row form-row--stack">
        <span className="label">OFFSET</span>
        <div className="btn-row">
          {[-100, -10, -1].map((d) => (
            <button key={d} className="btn btn--small" disabled={!mv} onClick={() => nudge(d)}>
              {d}
            </button>
          ))}
          <input
            className="input mv-offset"
            value={text}
            disabled={!mv}
            onChange={(e) => setText(e.target.value)}
            onBlur={() => {
              const v = Math.round(Number(text))
              if (mv && Number.isFinite(v)) save({ ...mv, offsetMs: v })
              else setText(String(mv?.offsetMs ?? 0))
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
              if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                e.preventDefault()
                nudge((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 100 : 10))
              }
            }}
          />
          <span className="mono small">ms</span>
          {[1, 10, 100].map((d) => (
            <button key={d} className="btn btn--small" disabled={!mv} onClick={() => nudge(d)}>
              +{d}
            </button>
          ))}
        </div>
        <span className="small dim">曲の 0 秒のときの MV の位置。MV の頭に曲より長い前置きがあれば＋、曲が先に始まるなら−（↑↓ で 10ms、Shift で 100ms）</span>
      </div>
      <p className="small dim">VISUAL › SCENES（または OVERLAY）に「＋ MV」のレイヤーを置くと、この曲を鳴らしている間、曲の位置に合わせて流れます。つなぎの間は2曲の MV が音と同じく入れ替わります。</p>
    </Panel>
  )
}

function BpmInput({ track }: { track: Track }) {
  const [text, setText] = useState(track.bpm ? String(track.bpm) : '')
  useEffect(() => setText(track.bpm ? String(Math.round(track.bpm * 1000) / 1000) : ''), [track.bpm])
  const commit = (): void => {
    const v = Number(text)
    if (Number.isFinite(v) && v >= 30 && v <= 300 && v !== track.bpm) setBpm(track.id, v)
    else setText(track.bpm ? String(track.bpm) : '')
  }
  return (
    <label className="field">
      <span className="label">BPM</span>
      <input
        className="input mono field__num"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
    </label>
  )
}

function KeyInput({ track }: { track: Track }) {
  const [text, setText] = useState(track.key ?? '')
  const [bad, setBad] = useState(false)
  useEffect(() => setText(track.key ?? ''), [track.key])
  const commit = (): void => {
    if (text === (track.key ?? '')) return
    const ok = setKey(track.id, text)
    setBad(!ok)
  }
  return (
    <div className="keyrow">
      <input
        className={`input mono field__num ${bad ? 'is-bad' : ''}`}
        placeholder={track.detectedKey ?? 'Am / 8A'}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
      />
      <span className="mono">{camelot(track.key ?? track.detectedKey) ?? '—'}</span>
      {!track.key && track.detectedKey && (
        <button className="btn btn--small" onClick={() => setKey(track.id, track.detectedKey!)} title="自動判定の候補を確定する">
          USE {track.detectedKey}
        </button>
      )}
      {bad && <span className="small tag tag--error">読めない書き方です</span>}
    </div>
  )
}

/** 再生位置（なければ表示の真ん中）に拍子の印を足す */
function MeterMarkButton({ track, deck }: { track: Track; deck: DeckId | null }) {
  const [n, setN] = useState(3)
  const grid = trackGrid(track)
  return (
    <>
      <select className="mixselect meter-select" value={n} onChange={(e) => setN(Number(e.target.value))} disabled={!grid}>
        {[2, 3, 4, 5, 6, 7].map((x) => (
          <option key={x} value={x}>
            {x}/4
          </option>
        ))}
      </select>
      <button
        className="btn"
        disabled={!grid || !deck}
        title="再生位置に一番近い拍から、この拍子の区間を始める（再生中の曲だけ）"
        onClick={() => deck && addMeter(track.id, player.getSourcePosition(deck) * 1000, n)}
      >
        + MARK
      </button>
    </>
  )
}

// ---------------------------------------------------------------------------

/** 細かい波形（1秒あたり 200 本）。1曲ずつ作って、最近の数曲だけ覚えておく */
const RULER_H = 20

/**
 * 拍グリッドの編集エリア。波形の上に拍（細線）・小節（太線と番号）・1拍目の印・拍子区間の黄色の帯を描く。
 * 上の目盛り（小節番号の帯）をドラッグすると拍グリッド全体が動く。波形をクリックするとその位置へシーク（再生中の曲のみ）。
 */
function GridEditor({
  track,
  grid,
  deck,
  zoomBars,
  follow,
}: {
  track: Track
  grid: BeatGrid | null
  deck: DeckId | null
  zoomBars: number
  follow: boolean
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const overviewRef = useRef<HTMLCanvasElement>(null)
  const detail = useDetailWaveform(track.id)
  const durationSec = track.durationMs / 1000
  /** 表示の左端（秒） */
  const viewStart = useRef(0)
  const drag = useRef<{ x0: number; startMs0: number; dx: number } | null>(null)
  const props = useRef({ track, grid, deck, zoomBars, follow, detail, durationSec })
  props.current = { track, grid, deck, zoomBars, follow, detail, durationSec }

  /** 表示の幅（秒） */
  const spanSec = (): number => {
    const { grid: g, zoomBars: z, durationSec: d } = props.current
    if (!g) return Math.min(d || 30, z * 4)
    const sec = barAtMs(g, viewStart.current * 1000 + 1)
    return Math.min(Math.max(d, 1), (z * sec.beatsPerBar * 60) / sec.bpm)
  }

  useEffect(() => {
    const canvas = canvasRef.current!
    const ov = overviewRef.current!
    const g2 = canvas.getContext('2d')!
    const o2 = ov.getContext('2d')!
    let raf = 0
    const frame = (): void => {
      const p = props.current
      const dpr = window.devicePixelRatio || 1
      const w = Math.max(1, Math.floor(canvas.clientWidth * dpr))
      const h = Math.max(1, Math.floor(canvas.clientHeight * dpr))
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w
        canvas.height = h
      }
      const span = spanSec()
      const heard = p.deck ? player.getSourcePosition(p.deck) : null
      if (heard !== null && p.follow && !drag.current) {
        // 再生位置が左から 30% のところに来るように
        viewStart.current = heard - span * 0.3
      }
      viewStart.current = Math.max(-span * 0.1, Math.min(viewStart.current, Math.max(0, p.durationSec - span * 0.9)))
      const t0 = viewStart.current
      const xOf = (sec: number): number => ((sec - t0) / span) * w
      g2.clearRect(0, 0, w, h)
      const rh = RULER_H * dpr
      // 目盛りの帯
      g2.fillStyle = '#f5f5f2'
      g2.fillRect(0, 0, w, rh)
      g2.fillStyle = '#111111'
      g2.fillRect(0, rh - 1, w, 1)

      // 拍子区間の黄色の帯（基本と違う拍子の区間、または2つ目以降の区間）
      const dragShiftSec = drag.current ? drag.current.dx / w * span : 0
      if (p.grid) {
        const secs = p.grid.sections
        secs.forEach((s, i) => {
          if (i === 0 && s.beatsPerBar === 4) return
          const a = xOf(s.startMs / 1000 + dragShiftSec)
          const b = i + 1 < secs.length ? xOf(secs[i + 1].startMs / 1000 + dragShiftSec) : w
          g2.fillStyle = 'rgba(255,224,138,0.55)'
          g2.fillRect(a, rh, b - a, h - rh)
          g2.fillStyle = '#111111'
          g2.font = `${11 * dpr}px "IBM Plex Mono", monospace`
          g2.fillText(`${s.beatsPerBar}/4`, a + 4 * dpr, rh + 12 * dpr)
        })
      }

      // 波形
      const mid = rh + (h - rh) / 2
      const amp = (h - rh) / 2 - 2
      const d = p.detail
      if (d && p.durationSec > 0) {
        const binsPerSec = d.bins / p.durationSec
        const layer = (vals: Float32Array, color: string): void => {
          g2.fillStyle = color
          g2.beginPath()
          g2.moveTo(0, mid)
          const top: number[] = []
          for (let x = 0; x < w; x++) {
            const s0 = t0 + (x / w) * span
            const s1 = t0 + ((x + 1) / w) * span
            let v = 0
            for (let i = Math.floor(s0 * binsPerSec); i <= Math.floor(s1 * binsPerSec); i++) v = Math.max(v, vals[i] ?? 0)
            top.push(v)
            g2.lineTo(x, mid - v * amp)
          }
          for (let x = w - 1; x >= 0; x--) g2.lineTo(x, mid + top[x] * amp)
          g2.closePath()
          g2.fill()
        }
        const c = DECK_COLORS[p.deck ?? 'A']
        layer(d.outer, c.outer)
        layer(d.mid, c.mid)
        layer(d.core, c.core)
      } else {
        g2.fillStyle = '#9a9a96'
        g2.font = `${12 * dpr}px "IBM Plex Mono", monospace`
        g2.fillText('LOADING WAVEFORM…', 10 * dpr, mid)
      }
      g2.fillStyle = '#111111'
      g2.fillRect(0, Math.floor(mid), w, 1)

      // 拍と小節の線
      if (p.grid) {
        const g = p.grid
        const fromBeat = Math.floor(beatAtMs(g, (t0 - dragShiftSec) * 1000))
        const toBeat = Math.ceil(beatAtMs(g, (t0 + span - dragShiftSec) * 1000))
        g2.font = `${11 * dpr}px "IBM Plex Mono", monospace`
        for (let k = fromBeat; k <= toBeat && k - fromBeat < 2000; k++) {
          const ms = msAtBeat(g, k)
          const x = Math.round(xOf(ms / 1000 + dragShiftSec))
          if (x < -2 || x > w + 2) continue
          const pos = barAtMs(g, ms + 0.01)
          const isBar = pos.beatInBar < 0.01
          if (isBar) {
            g2.fillStyle = pos.bar === 0 ? '#e5602f' : '#111111'
            g2.fillRect(x, 0, Math.max(1, Math.round(dpr * (pos.bar === 0 ? 2 : 1))), h)
            const showLabel = p.zoomBars <= 16 || pos.bar % 4 === 0
            if (showLabel) {
              g2.fillStyle = '#111111'
              g2.fillText(String(pos.bar + 1), x + 3 * dpr, 14 * dpr)
            }
            if (pos.bar === 0) {
              // 1拍目の印（三角）
              g2.fillStyle = '#e5602f'
              g2.beginPath()
              g2.moveTo(x - 6 * dpr, 0)
              g2.lineTo(x + 6 * dpr, 0)
              g2.lineTo(x, 9 * dpr)
              g2.closePath()
              g2.fill()
            }
          } else if (p.zoomBars <= 32) {
            g2.fillStyle = 'rgba(17,17,17,0.28)'
            g2.fillRect(x, rh, 1, h - rh)
          }
        }
      }

      // 再生位置（聞こえている位置）
      if (heard !== null) {
        const x = Math.round(xOf(heard))
        g2.fillStyle = '#111111'
        g2.fillRect(x - 1, 0, Math.max(2, Math.round(dpr * 2)), h)
      }

      // 全体表示（表示中の範囲の枠）
      const ow = Math.max(1, Math.floor(ov.clientWidth * dpr))
      const oh = Math.max(1, Math.floor(ov.clientHeight * dpr))
      if (ov.width !== ow || ov.height !== oh) {
        ov.width = ow
        ov.height = oh
      }
      o2.clearRect(0, 0, ow, oh)
      if (d && p.durationSec > 0) {
        o2.fillStyle = DECK_COLORS[p.deck ?? 'A'].mid
        for (let x = 0; x < ow; x++) {
          const i0 = Math.floor((x / ow) * d.bins)
          const i1 = Math.floor(((x + 1) / ow) * d.bins)
          let v = 0
          for (let i = i0; i <= i1; i++) v = Math.max(v, d.outer[i] ?? 0)
          o2.fillRect(x, oh / 2 - (v * oh) / 2, 1, v * oh)
        }
        const a = (t0 / p.durationSec) * ow
        const b = ((t0 + span) / p.durationSec) * ow
        o2.strokeStyle = '#111111'
        o2.lineWidth = Math.max(1, dpr)
        o2.strokeRect(a, 0.5, b - a, oh - 1)
        if (heard !== null) {
          o2.fillStyle = '#111111'
          o2.fillRect((heard / p.durationSec) * ow, 0, Math.max(1, dpr), oh)
        }
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [])

  const toSec = (clientX: number, el: HTMLElement): number => {
    const r = el.getBoundingClientRect()
    return viewStart.current + ((clientX - r.left) / r.width) * spanSec()
  }

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const r = e.currentTarget.getBoundingClientRect()
    const y = e.clientY - r.top
    if (y <= RULER_H && grid) {
      // 目盛りの帯：拍グリッドをつかんで動かす
      e.currentTarget.setPointerCapture(e.pointerId)
      drag.current = { x0: e.clientX, startMs0: explicitSections(track)[0]?.startMs ?? 0, dx: 0 }
      return
    }
    // 波形：その位置へシーク（この曲が鳴っているときだけ）。拍の頭に吸い付ける（Alt で吸い付けない）
    if (!deck || deck !== usePlayer.getState().activeDeck) return
    let sec = toSec(e.clientX, e.currentTarget)
    if (grid && !e.altKey) sec = msAtBeat(grid, Math.round(beatAtMs(grid, sec * 1000))) / 1000
    void player.seek(Math.max(0, sec))
  }
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    if (!drag.current) return
    const r = e.currentTarget.getBoundingClientRect()
    drag.current.dx = ((e.clientX - drag.current.x0) / r.width) * e.currentTarget.width
  }
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const dr = drag.current
    if (!dr) return
    drag.current = null
    const r = e.currentTarget.getBoundingClientRect()
    const deltaSec = ((e.clientX - dr.x0) / r.width) * spanSec()
    if (Math.abs(deltaSec) > 0.0005) moveDownbeatTo(track.id, dr.startMs0 + deltaSec * 1000)
  }
  const onWheel = (e: React.WheelEvent<HTMLCanvasElement>): void => {
    // 横スクロール（ホイール）。FOLLOW 中は再生位置に戻る
    viewStart.current += (e.deltaY + e.deltaX) * 0.002 * spanSec()
  }
  const onOverview = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const r = e.currentTarget.getBoundingClientRect()
    const sec = ((e.clientX - r.left) / r.width) * durationSec
    viewStart.current = sec - spanSec() / 2
  }

  return (
    <div className="gridedit">
      <Frame className="gridedit__frame">
        <canvas
          ref={canvasRef}
          className="gridedit__canvas"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onWheel={onWheel}
        />
      </Frame>
      <canvas ref={overviewRef} className="gridedit__overview" onPointerDown={onOverview} title="クリックでその位置を表示" />
      {!grid && <p className="small dim">BPM が分かっていません。解析が終わるのを待つか、BPM を入力するか、再生中に TAP してください。</p>}
    </div>
  )
}
