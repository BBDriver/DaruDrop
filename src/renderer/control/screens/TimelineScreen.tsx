import { useEffect, useMemo, useRef, useState } from 'react'
import { barAtMs, msAtBar, type BeatGrid } from '@shared/beatgrid'
import { placeSegment, resizeSegment, segmentAt, type TimelineFade, type TimelineSegment } from '@shared/timeline'
import { isSceneKey } from '@shared/scene'
import type { WaveformData } from '../../audio/waveform'
import { askConfirm } from '../components/ConfirmDialog'
import { Frame } from '../components/Frame'
import { ShaderPreview } from '../components/ShaderPreview'
import { useDetailWaveform } from '../components/useDetailWaveform'
import { useLibrary } from '../state/library'
import { player, tempoInPlaylist, trackGrid, usePlayer } from '../state/player'
import { useShaders } from '../state/shaders'
import {
  addSegment,
  clearTimeline,
  fillTimeline,
  closeTimeline,
  deleteSegment,
  patchSegment,
  pushHistory,
  redoTimeline,
  revertTimeline,
  undoTimeline,
  saveTimeline,
  setDraft,
  timelineDirty,
  useTimelineEdit,
} from '../state/timelineEdit'

const FADES: [TimelineFade, string][] = [
  ['cut', 'CUT'],
  ['beat', '1 BEAT'],
  ['bar', '1 BAR'],
]
/** 見せ方（V-7） */
const STYLES: [NonNullable<TimelineSegment['style']>, string][] = [
  ['fade', 'FADE'],
  ['zoom', 'ZOOM'],
  ['glitch', 'GLITCH'],
  ['flash', 'FLASH'],
]
const SNAPS = [1, 2, 4, 8]
/** 1小節の幅（拡大 1 のとき） */
const BASE_PX = 10
const EDGE_PX = 6

/** MUSIC › TIMELINE：曲の小節に、シーン・シェーダーを割り当てる（無い所はオートVJ） */
export function TimelineScreen() {
  const trackId = useTimelineEdit((s) => s.trackId)
  const track = useLibrary((s) => (trackId ? s.tracks[trackId] : undefined))
  const returnTo = useTimelineEdit((s) => s.returnTo)
  const draft = useTimelineEdit((s) => s.draft)
  const selected = useTimelineEdit((s) => s.selected)
  const brush = useTimelineEdit((s) => s.brush)
  const dirty = useTimelineEdit((s) => timelineDirty(s))
  const canUndo = useTimelineEdit((s) => s.past.length > 0)
  const canRedo = useTimelineEdit((s) => s.future.length > 0)
  const playing = usePlayer((s) => s.status === 'playing' && s.currentTrackId === trackId)
  const list = useShaders((s) => s.list)
  const [zoom, setZoom] = useState(1)
  const [snap, setSnap] = useState(4)
  const grid = trackGrid(track)
  const wave = useDetailWaveform(trackId)

  const totalBars = useMemo(() => (grid && track ? Math.max(1, Math.ceil(barAtMs(grid, track.durationMs).bar + 1)) : 0), [grid, track])
  const sel = draft.find((s) => s.start === selected) ?? null

  const back = async (): Promise<void> => {
    if (timelineDirty() && !(await askConfirm({ title: '保存していない変更があります', message: '変更を捨てて戻りますか？', okLabel: '捨てる', danger: true }))) return
    revertTimeline()
    closeTimeline()
  }

  // キーの操作で使う値（イベントは一度だけ付けるので ref で読む）
  const keyRef = useRef({ snap, totalBars })
  keyRef.current = { snap, totalBars }

  // Ctrl+S で保存、Ctrl+Z・Ctrl+Shift+Z（Ctrl+Y）で戻す・やり直す、Delete で選んだ区間を消す、
  // ←→ で選んだ区間を動かす、Shift+←→ で長さを変える（SNAP の小節ずつ）、Esc で戻る
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement
      const mod = e.ctrlKey || e.metaKey
      if (mod && (e.key === 's' || e.key === 'S')) {
        e.preventDefault()
        e.stopPropagation()
        saveTimeline()
      } else if (!typing && mod && (e.key === 'z' || e.key === 'Z')) {
        e.preventDefault()
        e.stopPropagation()
        if (e.shiftKey) redoTimeline()
        else undoTimeline()
      } else if (!typing && mod && (e.key === 'y' || e.key === 'Y')) {
        e.preventDefault()
        e.stopPropagation()
        redoTimeline()
      } else if (!typing && !mod && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        if (useTimelineEdit.getState().selected === null) return
        e.preventDefault()
        e.stopPropagation()
        const d = (e.key === 'ArrowLeft' ? -1 : 1) * (e.altKey ? 1 : keyRef.current.snap)
        if (e.shiftKey) nudgeSelected(0, d, keyRef.current.totalBars)
        else nudgeSelected(d, 0, keyRef.current.totalBars)
      } else if (!typing && (e.key === 'Delete' || e.key === 'Backspace')) {
        const s = useTimelineEdit.getState().selected
        if (s !== null) {
          e.preventDefault()
          e.stopPropagation()
          deleteSegment(s)
        }
      } else if (!typing && e.key === 'Escape') {
        e.stopPropagation()
        void back()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  if (!track) {
    return (
      <div className="empty">
        <p>曲が選ばれていません。</p>
        <button className="btn" onClick={closeTimeline}>
          ← BACK
        </button>
      </div>
    )
  }

  // 1曲だけ聞く：次の曲へつながず、曲の終わりで止める。プレイリストで BPM を変えた曲は、その速さで鳴らす
  // （鳴らす位置は伸縮した後の秒なので、元の曲の秒を速さの倍率で割る）
  const playFrom = (bar: number): void => {
    if (!grid) return
    const lib = useLibrary.getState()
    const pl =
      lib.playlists.find((p) => p.id === usePlayer.getState().playlistId && p.trackIds.includes(track.id)) ?? lib.playlists.find((p) => p.trackIds.includes(track.id))
    const tempo = pl ? tempoInPlaylist(pl.id, track.id) : 1
    const sec = Math.max(0, msAtBar(grid, bar) / 1000 / (tempo > 0 ? tempo : 1))
    if (pl) void player.playPlaylist(pl.id, pl.trackIds, false, track.id, sec, true)
    else void player.playPlaylist(`track:${track.id}`, [track.id], false, track.id, sec, true)
  }

  return (
    <div className="timeline">
      <div className="tl-bar">
        <button className="btn btn--small" onClick={() => void back()} title="戻る（Esc）">
          ← {returnTo ?? 'TRACKS'}
        </button>
        <span className="label">TIMELINE</span>
        <span className="tl-bar__title ellipsis">
          {track.title} <span className="dim small">{track.artist}</span>
        </span>
        <span className="mono small dim">{track.bpm ? `${track.bpm.toFixed(1)} BPM · ${totalBars} BARS` : ''}</span>
        <span className={`small ${dirty ? 'scene-bar__state is-dirty' : 'dim'}`}>{dirty ? '● 未保存' : '保存済み'}</span>
        <span className="scene-bar__gap" />
        <span className="label">SNAP</span>
        <div className="btn-group">
          {SNAPS.map((n) => (
            <button key={n} className={`btn btn--small ${snap === n ? 'is-on' : ''}`} onClick={() => setSnap(n)} title={`${n} 小節ごとに吸い付く`}>
              {n}
            </button>
          ))}
        </div>
        <button className="btn btn--small" onClick={() => setZoom((z) => Math.max(1, z / 2))} title="縮小">
          −
        </button>
        <button className="btn btn--small" onClick={() => setZoom((z) => Math.min(16, z * 2))} title="拡大">
          ＋
        </button>
        <button className="btn btn--small" disabled={!grid} onClick={() => playFrom(sel?.start ?? 0)} title="選んだ区間の頭（選んでいなければ曲の頭）から鳴らす">
          ▶ {sel ? `BAR ${sel.start + 1} から` : '頭から'}
        </button>
        <button className="btn btn--small" disabled={!playing} onClick={() => player.stop()} title="止める">
          ■
        </button>
        <button className="btn btn--small" disabled={!canUndo} onClick={undoTimeline} title="元に戻す（Ctrl+Z）">
          UNDO
        </button>
        <button className="btn btn--small" disabled={!canRedo} onClick={redoTimeline} title="やり直す（Ctrl+Shift+Z）">
          REDO
        </button>
        <button
          className="btn btn--small"
          disabled={draft.length === 0}
          onClick={() => void askConfirm({ title: '割り当てを全部消しますか？', message: '保存するまでは REVERT で戻せます。', okLabel: '消す', danger: true }).then((ok) => ok && clearTimeline())}
        >
          CLEAR
        </button>
        <button
          className="btn btn--small"
          disabled={totalBars === 0 || (draft.length === 0 && !brush)}
          onClick={() => fillTimeline(totalBars)}
          title="空いている小節を、置いてあるもの（何も無ければ下で選んでいるもの）を順に繰り返して 8 小節ずつ埋める。保存するまでは REVERT で戻せる"
        >
          FILL
        </button>
        <button className="btn btn--small" disabled={!dirty} onClick={revertTimeline}>
          REVERT
        </button>
        <button className="btn btn--small" disabled={!dirty} onClick={saveTimeline} title="保存（Ctrl+S）">
          SAVE
        </button>
        <button
          className="btn btn--small btn--ink"
          onClick={() => {
            saveTimeline()
            closeTimeline()
          }}
        >
          SAVE & BACK
        </button>
      </div>

      <div className="tl-body">
        <section className="tl-main">
          {!grid ? (
            <p className="small dim">この曲は BPM・1拍目が決まっていないので、小節に割り当てられません。TRACKS で BPM と1拍目を決めてください。</p>
          ) : (
            <Lane grid={grid} durationMs={track.durationMs} wave={wave} totalBars={totalBars} zoom={zoom} snap={snap} trackId={track.id} />
          )}
          <p className="small dim tl-hint">
            下の帯で左右にドラッグすると区間を作ります（クリックだけなら SNAP の長さ）。区間は真ん中をドラッグで移動、端をドラッグで長さ、Delete で削除。選んだ区間は ←→ で移動、Shift+←→ で長さ（SNAP ずつ。Alt を足すと 1 小節ずつ）。Ctrl+Z で戻せます。ここで鳴らすと、曲の終わりまで次の曲へつながずに鳴ります。割り当てていない所はオートVJが選びます（AUTO VJ が ON のとき。HOLD 中は止まる）。
          </p>
          <Palette />
        </section>
        <aside className="tl-side">
          <SegmentDetail seg={sel} list={list} totalBars={totalBars} snap={snap} onPlay={playFrom} />
        </aside>
      </div>
    </div>
  )
}

/** 波形・小節の目盛り・区間の帯 */
function Lane({ grid, durationMs, wave, totalBars, zoom, snap, trackId }: { grid: BeatGrid; durationMs: number; wave: WaveformData | null; totalBars: number; zoom: number; snap: number; trackId: string }) {
  const draft = useTimelineEdit((s) => s.draft)
  const selected = useTimelineEdit((s) => s.selected)
  const brush = useTimelineEdit((s) => s.brush)
  const list = useShaders((s) => s.list)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const headRef = useRef<HTMLDivElement>(null)
  const laneRef = useRef<HTMLDivElement>(null)
  const [ghost, setGhost] = useState<{ a: number; b: number } | null>(null)
  // 拡大 1 倍で枠の幅いっぱい（1 小節が狭すぎるときは BASE_PX）。幅は 1px 単位に丸める
  const scrollRef = useRef<HTMLDivElement>(null)
  const [boxW, setBoxW] = useState(0)
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setBoxW(Math.floor(el.clientWidth)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const fitPx = boxW > 0 ? Math.max(BASE_PX, (boxW - 4) / totalBars) : BASE_PX
  const width = Math.min(16000, Math.round(totalBars * fitPx * zoom))
  const px = width / totalBars
  const nameOf = (id: string): string => list.find((x) => x.id === id)?.name ?? `${id}（見つからない）`

  // 波形（小節の位置に合わせて描く）
  useEffect(() => {
    const c = canvasRef.current
    if (!c) return
    const h = 96
    c.width = width
    c.height = h
    const g = c.getContext('2d')!
    g.clearRect(0, 0, width, h)
    if (!wave) return
    const durSec = durationMs / 1000
    const layer = (arr: Float32Array, color: string): void => {
      g.fillStyle = color
      for (let x = 0; x < width; x++) {
        const bar = x / px
        const b0 = Math.floor(bar)
        const ms = msAtBar(grid, b0) + (bar - b0) * (msAtBar(grid, b0 + 1) - msAtBar(grid, b0))
        const i = Math.floor((ms / 1000 / durSec) * wave.bins)
        if (i < 0 || i >= wave.bins) continue
        const v = Math.min(1, arr[i]) * (h / 2 - 2)
        g.fillRect(x, h / 2 - v, 1, v * 2)
      }
    }
    layer(wave.outer, '#bfd0f5')
    layer(wave.mid, '#3d6be0')
    layer(wave.core, '#0b1f66')
  }, [wave, width, px, grid, durationMs])

  // 再生位置（この曲が鳴っているとき）
  useEffect(() => {
    let raf = 0
    const frame = (): void => {
      const b = player.getBeat()
      const el = headRef.current
      if (el) {
        if (b && b.trackId === trackId) {
          const pos = b.bar + b.beatInBar / Math.max(1, b.beatsPerBar)
          el.style.display = 'block'
          el.style.transform = `translateX(${Math.round(pos * px)}px)`
        } else el.style.display = 'none'
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [px, trackId])

  const barAt = (clientX: number): number => {
    const r = laneRef.current!.getBoundingClientRect()
    return Math.max(0, Math.min(totalBars, (clientX - r.left) / px))
  }
  const snapDown = (bar: number): number => Math.floor(bar / snap) * snap

  const onLaneDown = (e: React.PointerEvent): void => {
    if (e.button !== 0) return
    const target = brush ?? list[0]?.id
    if (!target) return
    const lane = laneRef.current!
    lane.setPointerCapture(e.pointerId)
    const a0 = snapDown(barAt(e.clientX))
    let a = a0
    let b = Math.min(totalBars, a0 + snap)
    setGhost({ a, b })
    const move = (ev: PointerEvent): void => {
      const cur = barAt(ev.clientX)
      if (cur >= a0) {
        a = a0
        b = Math.min(totalBars, Math.max(a0 + snap, Math.ceil(cur / snap) * snap))
      } else {
        a = snapDown(cur)
        b = a0 + snap
      }
      setGhost({ a, b })
    }
    const up = (): void => {
      lane.removeEventListener('pointermove', move)
      lane.removeEventListener('pointerup', up)
      setGhost(null)
      if (b > a) addSegment({ start: a, bars: b - a, target, fade: 'cut' })
    }
    lane.addEventListener('pointermove', move)
    lane.addEventListener('pointerup', up)
  }

  const onSegDown = (e: React.PointerEvent, seg: TimelineSegment): void => {
    if (e.button !== 0) return
    e.stopPropagation()
    const el = e.currentTarget as HTMLElement
    const r = el.getBoundingClientRect()
    const mode = e.clientX - r.left < EDGE_PX ? 'start' : r.right - e.clientX < EDGE_PX ? 'end' : 'move'
    const orig = useTimelineEdit.getState().draft
    const startX = e.clientX
    setDraft(orig, seg.start)
    // 区間が動くと帯の部品が作り直されるので、ドラッグは window で追う（離すまで続けて動かせる）
    let pushed = false
    const move = (ev: PointerEvent): void => {
      const d = Math.round((ev.clientX - startX) / px / snap) * snap
      if (d !== 0 && !pushed) {
        // UNDO に積むのは、実際に動かし始めたときに1回だけ（積む前の形は orig）
        pushed = true
        useTimelineEdit.setState({ draft: orig })
        pushHistory()
      }
      if (d === 0) return setDraft(orig, seg.start)
      let next: TimelineSegment[]
      if (mode === 'move') {
        // 移動はほかの区間を飛び越えない（ぶつかったら止まる）
        const others = orig.filter((x) => x.start !== seg.start)
        const ns = Math.max(0, Math.min(totalBars - seg.bars, seg.start + d))
        const hit = others.some((o) => ns < o.start + o.bars && o.start < ns + seg.bars)
        next = hit ? orig : placeSegment(others, { ...seg, start: ns })
        return setDraft(next, hit ? seg.start : ns)
      }
      if (mode === 'start') next = resizeSegment(orig, seg.start, seg.start + d, seg.bars - d)
      else next = resizeSegment(orig, seg.start, seg.start, Math.min(totalBars - seg.start, seg.bars + d))
      const moved = next.find((x) => x.target === seg.target && x.start <= seg.start + seg.bars && x.start + x.bars >= seg.start)
      setDraft(next, moved?.start ?? seg.start)
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const ticks = []
  const every = pxPerBarStep(px)
  for (let bar = 0; bar <= totalBars; bar += every) ticks.push(bar)

  return (
    <div ref={scrollRef} className="tl-scroll">
      <div className="tl-canvas" style={{ width }}>
        <div className="tl-ruler">
          {ticks.map((bar) => (
            <span key={bar} className="tl-ruler__tick mono" style={{ left: bar * px }}>
              {bar + 1}
            </span>
          ))}
        </div>
        <div className="tl-wave">
          <canvas ref={canvasRef} />
          {Array.from({ length: Math.floor(totalBars / 8) + 1 }, (_, i) => (
            <span key={i} className="tl-wave__line" style={{ left: i * 8 * px }} />
          ))}
        </div>
        <div ref={laneRef} className="tl-lane" onPointerDown={onLaneDown}>
          {draft.map((s) => (
            <div
              key={s.start}
              className={`tl-seg ${isSceneKey(s.target) ? 'is-scene' : ''} ${s.start === selected ? 'is-selected' : ''}`}
              style={{ left: s.start * px, width: Math.max(2, s.bars * px) }}
              onPointerDown={(e) => onSegDown(e, s)}
              title={`${nameOf(s.target)} · BAR ${s.start + 1}–${s.start + s.bars} · ${s.fade.toUpperCase()}`}
            >
              <span className="tl-seg__name ellipsis">
                {s.fade !== 'cut' && '◁ '}
                {nameOf(s.target)}
              </span>
            </div>
          ))}
          {ghost && <div className="tl-seg is-ghost" style={{ left: ghost.a * px, width: (ghost.b - ghost.a) * px }} />}
        </div>
        <div ref={headRef} className="tl-head" />
      </div>
    </div>
  )
}

/** 目盛りの数字の間隔（詰まりすぎないように） */
function pxPerBarStep(px: number): number {
  for (const n of [1, 2, 4, 8, 16, 32]) if (n * px >= 36) return n
  return 64
}

/** 新しい区間に入れるもの（シーン・シェーダー）。区間を選んでいるときは、押すとその区間を差し替える */
function Palette() {
  const list = useShaders((s) => s.list)
  const errors = useShaders((s) => s.errors)
  const brush = useTimelineEdit((s) => s.brush)
  const scenes = list.filter((x) => isSceneKey(x.id))
  const shaders = list.filter((x) => !isSceneKey(x.id))
  const cur = brush ?? list[0]?.id ?? null
  // 押しても、置いてある区間は変えない（差し替えは右の「出すもの」で）
  const pick = (id: string): void => useTimelineEdit.setState({ brush: id })
  const chip = (id: string, name: string, scene: boolean) => (
    <button key={id} className={`tl-chip ${scene ? 'is-scene' : ''} ${cur === id ? 'is-on' : ''}`} disabled={!!errors[id]} onClick={() => pick(id)}>
      {name}
    </button>
  )
  return (
    <div className="tl-palette">
      <span className="label">USE</span>
      <span className="small dim">新しい区間に入れるもの（置いた区間の差し替えは、右の「出すもの」で）</span>
      <div className="tl-palette__row">
        <span className="label">SCENES</span>
        {scenes.length === 0 ? <span className="small dim">なし（VISUAL › SCENES で作れる）</span> : scenes.map((s) => chip(s.id, s.name, true))}
      </div>
      <div className="tl-palette__row">
        <span className="label">SHADERS</span>
        {shaders.map((s) => chip(s.id, s.name, false))}
      </div>
    </div>
  )
}

function SegmentDetail({ seg, list, totalBars, snap, onPlay }: { seg: TimelineSegment | null; list: { id: string; name: string }[]; totalBars: number; snap: number; onPlay: (bar: number) => void }) {
  const brush = useTimelineEdit((s) => s.brush)
  const draft = useTimelineEdit((s) => s.draft)
  const showId = seg?.target ?? brush ?? list[0]?.id ?? null
  const coverage = draft.reduce((n, s) => n + s.bars, 0)
  return (
    <div className="detail">
      <Frame className="layers__preview">
        {showId && <ShaderPreview shaderId={showId} overlay={isSceneKey(showId) ? 'all' : 'texOnly'} liveFx={false} />}
        <span className="layers__corner mono small">PREVIEW · 出力には出ていない</span>
      </Frame>
      {!seg ? (
        <>
          <p className="small dim">区間を選ぶと、ここで中身・切り替え方・位置を変えられます。上の絵は、新しい区間に入れるもの（{list.find((x) => x.id === showId)?.name ?? '—'}）です。</p>
          <p className="mono small">
            {draft.length} SEGMENTS · {coverage}/{totalBars} BARS（残りはオートVJ）
          </p>
        </>
      ) : (
        <>
          <div className="layers__head layers__head--flat">
            <span className="label">SEGMENT</span>
            <span className="btn-row">
              <button className="btn btn--small" onClick={() => onPlay(seg.start)} title="この区間の頭から鳴らす">
                ▶ PLAY
              </button>
              <button className="btn btn--small" onClick={() => deleteSegment(seg.start)} title="消す（Delete）">
                DELETE
              </button>
            </span>
          </div>
          <label className="params__row">
            <span className="small">出すもの</span>
            <select className="input" value={seg.target} onChange={(e) => patchSegment(seg.start, { target: e.target.value })}>
              {!list.some((x) => x.id === seg.target) && <option value={seg.target}>{seg.target}（見つからない）</option>}
              <optgroup label="SCENES">
                {list
                  .filter((x) => isSceneKey(x.id))
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
              </optgroup>
              <optgroup label="SHADERS">
                {list
                  .filter((x) => !isSceneKey(x.id))
                  .map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
              </optgroup>
            </select>
          </label>
          <div className="params__row">
            <span className="small">切り替え方</span>
            <div className="btn-group">
              {FADES.map(([v, n]) => (
                <button key={v} className={`btn btn--small ${seg.fade === v ? 'is-on' : ''}`} onClick={() => patchSegment(seg.start, { fade: v })}>
                  {n}
                </button>
              ))}
            </div>
          </div>
          <div className="params__row">
            <span className="small">見せ方</span>
            <div className="btn-group">
              {STYLES.map(([v, n]) => (
                <button key={v} className={`btn btn--small ${(seg.style ?? 'fade') === v ? 'is-on' : ''}`} disabled={seg.fade === 'cut'} onClick={() => patchSegment(seg.start, { style: v === 'fade' ? undefined : v })} title={seg.fade === 'cut' ? 'CUT のときは一瞬で切り替わる' : undefined}>
                  {n}
                </button>
              ))}
            </div>
          </div>
          <BarField label="始まり（小節）" value={seg.start + 1} min={1} max={totalBars} onChange={(v) => moveTo(seg, v - 1, seg.bars)} onStep={(d) => nudgeSelected(d, 0, totalBars)} snap={snap} />
          <BarField label="長さ（小節）" value={seg.bars} min={1} max={totalBars} onChange={(v) => moveTo(seg, seg.start, v)} onStep={(d) => nudgeSelected(0, d, totalBars)} snap={snap} />
          <p className="small dim">
            BAR {seg.start + 1}–{seg.start + seg.bars}。区間の頭の小節で切り替わり、区間の後はオートVJに戻ります。
          </p>
        </>
      )}
    </div>
  )
}

/** 選んだ区間を dMove 小節動かす（ほかの区間は飛び越えず、ぶつかる手前で止める）・長さを dLen 小節変える */
function nudgeSelected(dMove: number, dLen: number, totalBars: number): void {
  const st = useTimelineEdit.getState()
  const seg = st.draft.find((x) => x.start === st.selected)
  if (!seg) return
  if (dMove !== 0) {
    const others = st.draft.filter((x) => x.start !== seg.start)
    let ns = Math.max(0, Math.min(totalBars - seg.bars, seg.start + dMove))
    // ぶつかるなら、ぶつかる手前まで
    for (const o of others) {
      if (ns < o.start + o.bars && o.start < ns + seg.bars) ns = dMove > 0 ? Math.min(ns, o.start - seg.bars) : Math.max(ns, o.start + o.bars)
    }
    if (ns === seg.start || ns < 0) return
    pushHistory()
    setDraft(placeSegment(others, { ...seg, start: ns }), ns)
    return
  }
  if (dLen !== 0) {
    const bars = Math.max(1, Math.min(totalBars - seg.start, seg.bars + dLen))
    const next = resizeSegment(st.draft, seg.start, seg.start, bars)
    if (JSON.stringify(next) === JSON.stringify(st.draft)) return
    pushHistory()
    setDraft(next, seg.start)
  }
}

function moveTo(seg: TimelineSegment, start: number, bars: number): void {
  pushHistory()
  const draft = useTimelineEdit.getState().draft
  const next = resizeSegment(draft, seg.start, start, bars)
  const moved = segmentAt(next, Math.max(0, start)) ?? next.find((x) => x.target === seg.target)
  setDraft(next, moved?.start ?? null)
}

function BarField({ label, value, min, max, onChange, onStep, snap }: { label: string; value: number; min: number; max: number; onChange: (v: number) => void; onStep: (d: number) => void; snap: number }) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = (): void => {
    const v = Math.round(Number(text))
    if (Number.isFinite(v) && v >= min && v <= max) onChange(v)
    else setText(String(value))
  }
  return (
    <label className="params__row">
      <span className="small">{label}</span>
      <input
        className="input"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
          else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            onStep((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? snap : 1))
          }
        }}
      />
      <span className="btn-row tl-steps">
        <button className="btn btn--small" onClick={(e) => (e.preventDefault(), onStep(-snap))} title={`−${snap} 小節`}>
          −{snap}
        </button>
        <button className="btn btn--small" onClick={(e) => (e.preventDefault(), onStep(-1))} title="−1 小節">
          −1
        </button>
        <button className="btn btn--small" onClick={(e) => (e.preventDefault(), onStep(1))} title="+1 小節">
          +1
        </button>
        <button className="btn btn--small" onClick={(e) => (e.preventDefault(), onStep(snap))} title={`+${snap} 小節`}>
          +{snap}
        </button>
      </span>
    </label>
  )
}
