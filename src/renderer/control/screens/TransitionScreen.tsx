// TRANSITION：2曲のつなぎの編集（F-12, F-13）。上に抜ける曲、下に入る曲の波形を拍でそろえて並べ、
// 音量・EQ・フィルターの線を点で編集する。その場で試聴して保存する
import { useEffect, useMemo, useRef } from 'react'
import { barAtMs, beatAtMs, type BeatGrid } from '@shared/beatgrid'
import { beatMatchAllowed } from '@shared/tempoPlan'
import { LANES, LENGTH_BARS, LOOP_BARS, PRESETS, laneValueAt, presetLabel, type CurveType, type LaneName } from '@shared/transition'
import {
  SNAPS,
  addPoint,
  applyPreset,
  hitPoint,
  mixLayout,
  movePoint,
  removePoint,
  secAtMixBeat,
  setCurve,
  setLength,
  snapBeat,
  type EditDraft,
  type MixLayout,
  type Side,
} from '@shared/transitionEdit'
import type { Track } from '@shared/types'
import type { WaveformData } from '../../audio/waveform'
import { Frame, Panel } from '../components/Frame'
import { DECK_COLORS } from '../components/Waveform'
import { useDetailWaveform } from '../components/useDetailWaveform'
import { useLibrary } from '../state/library'
import { player, trackGrid, usePlayer } from '../state/player'
import {
  PREVIEW_PLAYLIST,
  commitDraft,
  isDirty,
  openTransition,
  outBeatsPerBar,
  redo,
  revertDraft,
  saveDraft,
  startPreview,
  stopPreview,
  undo,
  useTransitionEdit,
} from '../state/transitionEdit'

const LANE_ORDER: LaneName[] = ['volume', 'eqLow', 'eqMid', 'eqHigh', 'filter', 'echo', 'reverb']
const CURVES: { id: CurveType; label: string }[] = [
  { id: 'linear', label: 'LINEAR' },
  { id: 'curve', label: 'CURVE' },
  { id: 'step', label: 'STEP' },
]

/** 編集する曲の組の候補：再生中（なければ最初）のプレイリストの、となりあう曲 */
function usePairs(): { fromId: string; toId: string }[] {
  const playlists = useLibrary((s) => s.playlists)
  const playlistId = usePlayer((s) => s.playlistId)
  return useMemo(() => {
    const pl = playlists.find((p) => p.id === playlistId) ?? playlists[0]
    if (!pl) return []
    const ids = pl.trackIds
    return ids.slice(0, -1).map((id, i) => ({ fromId: id, toId: ids[i + 1] }))
  }, [playlists, playlistId])
}

export function TransitionScreen() {
  const s = useTransitionEdit()
  const tracks = useLibrary((st) => st.tracks)
  const pairs = usePairs()
  const status = usePlayer((st) => st.status)
  const playlistId = usePlayer((st) => st.playlistId)

  // 何も開いていなければ、再生中の曲から次の曲（なければ最初の組）を開く
  useEffect(() => {
    if (s.fromId && s.toId && tracks[s.fromId] && tracks[s.toId]) return
    const st = player.getState()
    const first = st.currentTrackId && st.nextTrackId ? { fromId: st.currentTrackId, toId: st.nextTrackId } : pairs[0]
    if (first) openTransition(first.fromId, first.toId, false)
  }, [s.fromId, s.toId, tracks, pairs])

  // 試聴が他の再生で終わった（LIVE で別の曲を鳴らした等）
  useEffect(() => {
    if (s.previewing && (status === 'stopped' || playlistId !== PREVIEW_PLAYLIST)) stopPreview()
  }, [s.previewing, status, playlistId])

  // 元に戻す・やり直し・点の削除
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return
      const k = e.key.toLowerCase()
      if (e.ctrlKey && k === 'z' && !e.shiftKey) undo()
      else if (e.ctrlKey && (k === 'y' || (k === 'z' && e.shiftKey))) redo()
      else if (e.ctrlKey && k === 's') saveDraft()
      else if ((e.key === 'Delete' || e.key === 'Backspace') && !e.ctrlKey) {
        const st = useTransitionEdit.getState()
        if (!st.selected || !st.draft) return
        commitDraft(removePoint(st.draft, st.selected.side, st.selected.lane, st.selected.index))
        useTransitionEdit.setState({ selected: null })
      } else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const from = s.fromId ? tracks[s.fromId] : undefined
  const to = s.toId ? tracks[s.toId] : undefined
  if (!from || !to || !s.draft) {
    return (
      <div className="transition-screen">
        <Panel label="TRANSITION">
          <div className="empty">プレイリストに曲が2曲以上あると、曲と曲のつなぎを編集できます</div>
        </Panel>
      </div>
    )
  }
  return <Editor from={from} to={to} draft={s.draft} pairs={pairs} />
}

function Editor({ from, to, draft, pairs }: { from: Track; to: Track; draft: EditDraft; pairs: { fromId: string; toId: string }[] }) {
  const s = useTransitionEdit()
  const maxPct = useLibrary((st) => st.settings.beatMatchMaxPct)
  const outGrid = trackGrid(from)
  const inGrid = trackGrid(to)
  const outWave = useDetailWaveform(from.id)
  const inWave = useDetailWaveform(to.id)
  const bpb = outBeatsPerBar(from.id)
  const layout = mixLayout(draft.choice, outGrid, from.durationMs / 1000, inGrid, to.durationMs / 1000)
  const choice = draft.choice
  const dirty = isDirty(s)
  const pairIndex = pairs.findIndex((p) => p.fromId === from.id && p.toId === to.id)

  // ビートマッチングの見込み
  const outBpm = 60 / layout.secPerBeat
  const inBpm = inGrid ? barAtMs(inGrid, layout.inStartSec * 1000 + 1).bpm : null
  const inMeter = inGrid ? barAtMs(inGrid, layout.inStartSec * 1000 + 1).beatsPerBar : null
  const bm = inBpm && inMeter && outGrid ? beatMatchAllowed(outBpm, inBpm, layout.beatsPerBar, inMeter, maxPct) : null
  const bmText = !bm
    ? 'BPM が分からない'
    : !bm.ok
      ? `OFF · ${bm.reason}`
      : Math.abs(bm.tempo - 1) < 0.0005
        ? 'SAME BPM'
        : `${bm.tempo >= 1 ? '+' : ''}${((bm.tempo - 1) * 100).toFixed(1)}% で入る`

  const setChoice = (next: EditDraft): void => commitDraft(next)
  const loopBars = draft.spec.overlapBars > 0 ? (choice.loopBars ?? draft.spec.loopBars) : 0
  const shiftBy = (n: number): void => commitDraft({ ...draft, choice: { ...choice, shiftBars: (choice.shiftBars ?? 0) + n } })
  const sel = s.selected
  const selPoint = sel && draft.spec[sel.side][sel.lane]?.[sel.index]

  return (
    <div className="transition-screen">
      <Panel
        label="TRANSITION"
        right={<span className={`tag ${dirty ? '' : 'tag--off'}`}>{dirty ? 'UNSAVED' : 'SAVED'}</span>}
      >
        <div className="tr-head">
          <div className="tr-pair">
            <button className="btn btn--small" disabled={pairIndex <= 0} onClick={() => openTransition(pairs[pairIndex - 1].fromId, pairs[pairIndex - 1].toId)}>
              ◀
            </button>
            <span className="tr-deck tr-deck--a">A</span>
            <span className="tr-title" title={from.filePath}>{from.title ?? from.filePath}</span>
            <span className="mono dim">{from.bpm ? `${from.bpm}` : '—'}</span>
            <span className="mono">→</span>
            <span className="tr-deck tr-deck--b">B</span>
            <span className="tr-title" title={to.filePath}>{to.title ?? to.filePath}</span>
            <span className="mono dim">{to.bpm ? `${to.bpm}` : '—'}</span>
            <button
              className="btn btn--small"
              disabled={pairIndex < 0 || pairIndex >= pairs.length - 1}
              onClick={() => openTransition(pairs[pairIndex + 1].fromId, pairs[pairIndex + 1].toId)}
            >
              ▶
            </button>
          </div>
          <div className="btn-row">
            <button className="btn" disabled={s.past.length === 0} onClick={undo} title="元に戻す（Ctrl+Z）">
              UNDO
            </button>
            <button className="btn" disabled={s.future.length === 0} onClick={redo} title="やり直し（Ctrl+Y）">
              REDO
            </button>
            {s.previewing ? (
              <button className="btn is-on" onClick={stopPreview}>
                ■ STOP
              </button>
            ) : (
              <button
                className="btn"
                onClick={() => void startPreview(Math.max(0, layout.startSec - 2 * layout.secPerBeat * layout.beatsPerBar))}
                title="つなぎの 2 小節前から、編集中の線で鳴らす"
              >
                ▶ PREVIEW
              </button>
            )}
            <button className="btn" disabled={!dirty} onClick={revertDraft} title="保存したところまで戻す">
              REVERT
            </button>
            <button className={`btn ${dirty ? 'btn--primary' : ''}`} disabled={!dirty} onClick={saveDraft} title="保存（Ctrl+S）">
              SAVE
            </button>
          </div>
        </div>

        <div className="tr-controls">
          <div className="tr-group">
            <span className="label">TYPE</span>
            <div className="seg">
              {PRESETS.map((p) => (
                <button
                  key={p.id}
                  className={`btn btn--small ${choice.preset === p.id ? 'is-on' : ''}`}
                  title={p.note}
                  onClick={() => setChoice(applyPreset(draft, p.id, bpb))}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>
          <div className="tr-group">
            <span className="label">LEN</span>
            <div className="seg">
              {LENGTH_BARS.map((n) => (
                <button
                  key={n}
                  className={`btn btn--small ${choice.preset !== 'none' && choice.lengthBars === n ? 'is-on' : ''}`}
                  disabled={choice.preset === 'none'}
                  onClick={() => setChoice(setLength(draft, n, bpb))}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>
          <div className="tr-group">
            <span className="label">POS</span>
            <button className="btn btn--small" disabled={choice.preset === 'none'} onClick={() => shiftBy(-1)} title="1 小節早く始める">
              −1
            </button>
            <span className="mono tr-num">{`${(choice.shiftBars ?? 0) > 0 ? '+' : ''}${choice.shiftBars ?? 0} BAR`}</span>
            <button className="btn btn--small" disabled={choice.preset === 'none'} onClick={() => shiftBy(1)} title="1 小節遅く始める">
              +1
            </button>
          </div>
          <div className="tr-group">
            <span className="label">LOOP</span>
            <div className="seg">
              {LOOP_BARS.map((n) => (
                <button
                  key={n}
                  className={`btn btn--small ${loopBars === n ? 'is-on' : ''}`}
                  disabled={draft.spec.overlapBars === 0}
                  title="抜ける曲を、つなぎの頭から何小節ぶんくり返すか（0 はしない）"
                  onClick={() => commitDraft({ ...draft, choice: { ...choice, loopBars: n } })}
                >
                  {n === 0 ? 'OFF' : n}
                </button>
              ))}
            </div>
          </div>
          <div className="tr-group">
            <span className="label">SYNC</span>
            <button
              className={`btn btn--small ${choice.beatMatch !== false ? 'is-on' : ''}`}
              onClick={() => commitDraft({ ...draft, choice: { ...choice, beatMatch: choice.beatMatch === false } })}
              title="ビートマッチング：入る曲を伸縮して拍をそろえ、つなぎの後に元のテンポへ戻す"
            >
              BEAT MATCH
            </button>
            <span className="small dim">{choice.beatMatch === false ? 'この組は OFF' : bmText}</span>
          </div>
        </div>

        <div className="tr-controls">
          <div className="tr-group">
            <span className="label">LANE</span>
            <div className="seg">
              {LANE_ORDER.map((l) => (
                <button
                  key={l}
                  className={`btn btn--small ${s.lane === l ? 'is-on' : ''}`}
                  onClick={() => useTransitionEdit.setState({ lane: l, selected: null })}
                >
                  {LANES[l].label}
                </button>
              ))}
            </div>
          </div>
          <div className="tr-group">
            <span className="label">SNAP</span>
            <div className="seg">
              {SNAPS.map((sn) => (
                <button
                  key={String(sn.id)}
                  className={`btn btn--small ${s.snap === sn.id ? 'is-on' : ''}`}
                  onClick={() => useTransitionEdit.setState({ snap: sn.id })}
                  title="点を拍に吸い付ける細かさ（Alt を押している間は吸着なし）"
                >
                  {sn.label}
                </button>
              ))}
            </div>
          </div>
          <div className="tr-group">
            <span className="label">CURVE</span>
            <div className="seg">
              {CURVES.map((c) => (
                <button
                  key={c.id}
                  className={`btn btn--small ${selPoint?.curve === c.id ? 'is-on' : ''}`}
                  disabled={!sel}
                  title="選んだ点から次の点までのつなぎ方"
                  onClick={() => sel && commitDraft(setCurve(draft, sel.side, sel.lane, sel.index, c.id))}
                >
                  {c.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </Panel>

      <Frame className="tr-canvas-frame">
        <LaneCanvas
          from={from}
          to={to}
          outGrid={outGrid}
          inGrid={inGrid}
          outWave={outWave}
          inWave={inWave}
          layout={layout}
          draft={draft}
          bpb={bpb}
        />
      </Frame>

      <div className="tr-foot mono small">
        <span>
          {sel && selPoint
            ? `${sel.side === 'out' ? 'A (OUT)' : 'B (IN)'} · ${LANES[sel.lane].label} · BEAT ${fmt(selPoint.beat)}（${Math.floor(selPoint.beat / bpb) + 1} 小節 ${fmt((selPoint.beat % bpb) + 1)} 拍）· ${fmt(selPoint.value)}`
            : `${presetLabel(layout.preset)} ${layout.preset === 'none' ? '' : `${layout.lengthBars} BAR`} · 開始 ${formatTime(layout.startSec)}（A の終わりの ${fmt(from.durationMs / 1000 - layout.startSec)} 秒前）`}
        </span>
        <span className="dim">線にマウスを乗せてクリックで点を追加 · ドラッグで移動 · 右クリックで削除 · 同じ拍に2点で縦に跳ぶ · 目盛りの ■ をドラッグで位置・長さ</span>
      </div>
    </div>
  )
}

const fmt = (v: number): string => (Math.round(v * 100) / 100).toString()
function formatTime(sec: number): string {
  const s = Math.max(0, sec)
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}.${String(Math.floor((s % 1) * 10))}`
}

// ---- 編集エリア（キャンバス） ----

const RULER = 24
const PANEL = 160
const GAP = 12
const PAD = 14
const HEIGHT = RULER + PANEL * 2 + GAP

const sideColor = (side: Side): string => (side === 'out' ? DECK_COLORS.A.mid : DECK_COLORS.B.mid)

function LaneCanvas(props: {
  from: Track
  to: Track
  outGrid: BeatGrid | null
  inGrid: BeatGrid | null
  outWave: WaveformData | null
  inWave: WaveformData | null
  layout: MixLayout
  draft: EditDraft
  bpb: number
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const p = useRef(props)
  p.current = props
  /** ドラッグ中のもの */
  const drag = useRef<
    | { kind: 'point'; side: Side; lane: LaneName; index: number; before: EditDraft; moved: boolean }
    | { kind: 'start' | 'end'; x0: number; before: EditDraft; bars: number }
    | null
  >(null)
  const hover = useRef<{ x: number; y: number; alt: boolean } | null>(null)

  // 表示する拍の範囲：つなぎの 2 小節前から 2 小節後まで（重ねないつなぎは前後 4 小節）
  const view = (): { b0: number; b1: number; overlapBeats: number } => {
    const { draft, bpb } = p.current
    const overlapBeats = draft.spec.overlapBars * bpb
    return overlapBeats > 0 ? { b0: -2 * bpb, b1: overlapBeats + 2 * bpb, overlapBeats } : { b0: -4 * bpb, b1: 4 * bpb, overlapBeats: 0 }
  }

  useEffect(() => {
    const canvas = canvasRef.current!
    const g = canvas.getContext('2d')!
    let raf = 0
    const frame = (): void => {
      raf = requestAnimationFrame(frame)
      draw(canvas, g)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [])

  /** 画面座標（CSS px）の変換 */
  const geo = (canvas: HTMLCanvasElement) => {
    const w = canvas.clientWidth
    const { b0, b1, overlapBeats } = view()
    const xOf = (beat: number): number => ((beat - b0) / (b1 - b0)) * w
    const beatOf = (x: number): number => b0 + (x / w) * (b1 - b0)
    const top = (side: Side): number => (side === 'out' ? RULER : RULER + PANEL + GAP)
    const yOf = (side: Side, lane: LaneName, v: number): number => {
      const L = LANES[lane]
      return top(side) + PAD + (1 - (v - L.min) / (L.max - L.min)) * (PANEL - 2 * PAD)
    }
    const valueOf = (side: Side, lane: LaneName, y: number): number => {
      const L = LANES[lane]
      return L.min + (1 - (y - top(side) - PAD) / (PANEL - 2 * PAD)) * (L.max - L.min)
    }
    const sideAt = (y: number): Side | null => (y >= RULER && y < RULER + PANEL ? 'out' : y >= RULER + PANEL + GAP && y < HEIGHT ? 'in' : null)
    return { w, b0, b1, overlapBeats, xOf, beatOf, top, yOf, valueOf, sideAt }
  }

  function draw(canvas: HTMLCanvasElement, g: CanvasRenderingContext2D): void {
    const dpr = window.devicePixelRatio || 1
    const W = Math.max(1, Math.round(canvas.clientWidth * dpr))
    const H = Math.round(HEIGHT * dpr)
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W
      canvas.height = H
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    const P = p.current
    const st = useTransitionEdit.getState()
    const G = geo(canvas)
    const { w, xOf, beatOf, top, yOf } = G
    const bpb = P.bpb
    g.clearRect(0, 0, w, HEIGHT)

    // 目盛りの帯
    g.fillStyle = '#f5f5f2'
    g.fillRect(0, 0, w, RULER)
    g.fillStyle = '#111111'
    g.fillRect(0, RULER - 1, w, 1)

    for (const side of ['out', 'in'] as Side[]) {
      const y0 = top(side)
      g.fillStyle = '#ffffff'
      g.fillRect(0, y0, w, PANEL)
      // つなぎの区間を薄く色づける
      if (G.overlapBeats > 0) {
        g.fillStyle = side === 'out' ? 'rgba(61,107,224,0.05)' : 'rgba(229,96,47,0.05)'
        g.fillRect(xOf(0), y0, xOf(G.overlapBeats) - xOf(0), PANEL)
      }
    }

    // 拍・小節の線と小節番号
    g.font = '11px "IBM Plex Mono", monospace'
    g.textBaseline = 'middle'
    for (let b = Math.ceil(G.b0); b <= G.b1; b++) {
      const x = Math.round(xOf(b)) + 0.5
      const isBar = ((b % bpb) + bpb) % bpb === 0
      g.fillStyle = isBar ? 'rgba(17,17,17,0.35)' : 'rgba(17,17,17,0.09)'
      for (const side of ['out', 'in'] as Side[]) g.fillRect(x - 0.5, top(side), 1, PANEL)
      if (isBar) {
        const bar = Math.floor(b / bpb)
        g.fillStyle = '#111111'
        g.fillRect(x - 0.5, RULER - 7, 1, 6)
        g.fillText(bar >= 0 ? String(bar + 1) : String(bar), x + 3, RULER / 2 - 1)
      }
    }

    // 波形（拍でそろえる）
    const loopBeats = (P.draft.spec.overlapBars > 0 ? (P.draft.choice.loopBars ?? P.draft.spec.loopBars) : 0) * bpb
    drawWave(g, G, 'out', P.outWave, P.from.durationMs / 1000, (b) =>
      secAtMixBeat(P.outGrid, P.layout.outBeat0, P.layout.startSec, P.layout.secPerBeat, loopBeats > 0 && b >= loopBeats ? b % loopBeats : b),
    )
    // ループの区間の印（くり返す区間の頭ごとに点線）
    if (loopBeats > 0) {
      g.strokeStyle = DECK_COLORS.A.mid
      g.setLineDash([3, 3])
      for (let b = 0; b <= G.overlapBeats; b += loopBeats) {
        const x = Math.round(xOf(b)) + 0.5
        g.beginPath()
        g.moveTo(x, top('out'))
        g.lineTo(x, top('out') + PANEL)
        g.stroke()
      }
      g.setLineDash([])
      g.fillStyle = DECK_COLORS.A.mid
      g.fillText(`LOOP ${loopBeats / bpb} BAR`, xOf(0) + 6, top('out') + PANEL - 10)
    }
    drawWave(g, G, 'in', P.inWave, P.to.durationMs / 1000, (b) =>
      b < 0 ? -1 : secAtMixBeat(P.inGrid, P.layout.inBeat0, P.layout.inStartSec, P.layout.secPerBeat, b),
    )

    // 開始・終わりの線と目盛りのつまみ
    const marks = G.overlapBeats > 0 ? [0, G.overlapBeats] : [0]
    for (const b of marks) {
      const x = Math.round(xOf(b))
      g.fillStyle = '#111111'
      g.fillRect(x - 1, RULER, 2, HEIGHT - RULER)
      g.fillRect(x - 5, 2, 10, 10)
    }

    // 線（編集中の線を強調、ほかの線は薄く）
    for (const side of ['out', 'in'] as Side[]) {
      const lanes = P.draft.spec[side]
      for (const lane of LANE_ORDER) {
        const active = side === st.side && lane === st.lane
        const pts = lanes[lane]
        if (!active && !pts?.length) continue
        const neutral = LANES[lane].neutral
        g.beginPath()
        const xa = Math.max(0, xOf(0))
        const xb = Math.min(w, xOf(Math.max(G.overlapBeats, 0)))
        if (G.overlapBeats > 0) {
          for (let x = xa; x <= xb; x += 1) {
            const v = laneValueAt(pts, beatOf(x), neutral)
            const y = yOf(side, lane, v)
            if (x === xa) g.moveTo(x, y)
            else g.lineTo(x, y)
          }
        } else {
          const y = yOf(side, lane, neutral)
          g.moveTo(xa, y)
          g.lineTo(xa + 1, y)
        }
        g.strokeStyle = active ? sideColor(side) : 'rgba(85,85,85,0.45)'
        g.lineWidth = active ? 2 : 1
        g.stroke()
        if (active) {
          ;(pts ?? []).forEach((pt, i) => {
            const x = xOf(pt.beat)
            const y = yOf(side, lane, pt.value)
            const sel = st.selected && st.selected.side === side && st.selected.lane === lane && st.selected.index === i
            g.fillStyle = sel ? sideColor(side) : '#ffffff'
            g.strokeStyle = '#111111'
            g.lineWidth = 1
            g.fillRect(x - 4, y - 4, 8, 8)
            g.strokeRect(x - 3.5, y - 3.5, 7, 7)
          })
          // 線の名前
          g.fillStyle = sideColor(side)
          g.fillText(`${side === 'out' ? 'A' : 'B'} · ${LANES[lane].label}`, 6, top(side) + 10)
        }
      }
    }

    // 追加の案内（線の上にマウスがあるとき）
    const hv = hover.current
    if (hv && !drag.current && G.overlapBeats > 0) {
      const side = G.sideAt(hv.y)
      if (side && side === st.side) {
        const add = addCandidate(G, side, hv.x, hv.y, hv.alt)
        if (add) {
          const x = xOf(add.beat)
          const y = yOf(side, st.lane, add.value)
          g.strokeStyle = sideColor(side)
          g.lineWidth = 1
          g.strokeRect(x - 3.5, y - 3.5, 7, 7)
          g.fillStyle = '#111111'
          g.fillText('+ 追加', x + 8, y - 10)
        }
      }
    }

    // 試聴中の再生位置
    const ph = playhead(P)
    if (ph !== null && ph >= G.b0 && ph <= G.b1) {
      const x = Math.round(xOf(ph))
      g.fillStyle = '#e5602f'
      g.fillRect(x - 0.5, RULER, 1, HEIGHT - RULER)
    }
  }

  /** マウスの位置に点を足すなら、どこに足すか（線の近くにいるときだけ） */
  function addCandidate(G: ReturnType<typeof geo>, side: Side, x: number, y: number, alt: boolean): { beat: number; value: number } | null {
    const st = useTransitionEdit.getState()
    const P = p.current
    const pts = P.draft.spec[side][st.lane]
    const raw = G.beatOf(x)
    if (raw < -0.01 || raw > G.overlapBeats + 0.01) return null
    const lineY = G.yOf(side, st.lane, laneValueAt(pts, raw, LANES[st.lane].neutral))
    if (Math.abs(lineY - y) > 8) return null
    if (pts && hitPoint(pts, x, y, (b, v) => [G.xOf(b), G.yOf(side, st.lane, v)], 8) >= 0) return null
    const beat = Math.max(0, Math.min(G.overlapBeats, alt ? raw : snapBeat(raw, st.snap, P.bpb)))
    return { beat, value: laneValueAt(pts, beat, LANES[st.lane].neutral) }
  }

  const local = (e: React.PointerEvent | React.MouseEvent): { x: number; y: number } => {
    const r = canvasRef.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const canvas = canvasRef.current!
    const G = geo(canvas)
    const { x, y } = local(e)
    const P = p.current
    // 目盛りのつまみ：開始（位置）・終わり（長さ）
    if (y < RULER) {
      const near = (b: number): boolean => Math.abs(G.xOf(b) - x) <= 8
      if (G.overlapBeats > 0 && near(G.overlapBeats)) drag.current = { kind: 'end', x0: x, before: P.draft, bars: 0 }
      else if (P.draft.choice.preset !== 'none' && near(0)) drag.current = { kind: 'start', x0: x, before: P.draft, bars: 0 }
      if (drag.current) canvas.setPointerCapture(e.pointerId)
      return
    }
    const side = G.sideAt(y)
    if (!side || G.overlapBeats <= 0) return
    const st = useTransitionEdit.getState()
    if (side !== st.side) useTransitionEdit.setState({ side, selected: null })
    const lane = st.lane
    const pts = P.draft.spec[side][lane] ?? []
    const hit = hitPoint(pts, x, y, (b, v) => [G.xOf(b), G.yOf(side, lane, v)], 8)
    if (hit >= 0) {
      if (e.button === 2) {
        commitDraft(removePoint(P.draft, side, lane, hit))
        useTransitionEdit.setState({ selected: null })
        return
      }
      useTransitionEdit.setState({ selected: { side, lane, index: hit } })
      drag.current = { kind: 'point', side, lane, index: hit, before: P.draft, moved: false }
      canvas.setPointerCapture(e.pointerId)
      return
    }
    if (e.button !== 0) return
    const add = addCandidate(G, side, x, y, e.altKey)
    if (add) {
      // 足してそのままドラッグできる。足す・動かすを「元に戻す」の1歩にまとめる
      const r = addPoint(P.draft, side, lane, add.beat, add.value, P.bpb)
      commitDraft(r.draft, false)
      useTransitionEdit.setState({ selected: { side, lane, index: r.index } })
      drag.current = { kind: 'point', side, lane, index: r.index, before: P.draft, moved: true }
      canvas.setPointerCapture(e.pointerId)
      return
    }
    useTransitionEdit.setState({ selected: null })
  }

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const { x, y } = local(e)
    hover.current = { x, y, alt: e.altKey }
    const d = drag.current
    if (!d) return
    const G = geo(canvasRef.current!)
    const P = p.current
    const st = useTransitionEdit.getState()
    if (d.kind === 'point') {
      const raw = G.beatOf(x)
      const beat = e.altKey ? raw : snapBeat(raw, st.snap, P.bpb)
      const r = movePoint(P.draft, d.side, d.lane, d.index, beat, G.valueOf(d.side, d.lane, y), P.bpb)
      d.index = r.index
      d.moved = true
      commitDraft(r.draft, false)
      useTransitionEdit.setState({ selected: { side: d.side, lane: d.lane, index: r.index } })
      return
    }
    // つまみ：小節単位で動かす
    const beatsPerPx = (G.b1 - G.b0) / G.w
    const bars = Math.round(((x - d.x0) * beatsPerPx) / P.bpb)
    if (bars === d.bars) return
    d.bars = bars
    const before = d.before
    if (d.kind === 'start') {
      commitDraft({ ...before, choice: { ...before.choice, shiftBars: (before.choice.shiftBars ?? 0) + bars } }, false)
    } else {
      // 終わりを動かす：開始はそのまま、長さを変える（開始が動かないよう、位置のずれも同じだけ足す）
      const len = Math.max(1, Math.min(64, before.choice.lengthBars + bars))
      const resized = setLength(before, len, P.bpb)
      const delta = len - before.choice.lengthBars
      commitDraft({ ...resized, choice: { ...resized.choice, shiftBars: (before.choice.shiftBars ?? 0) + delta } }, false)
    }
  }

  const onPointerUp = (): void => {
    const d = drag.current
    drag.current = null
    if (!d) return
    const now = useTransitionEdit.getState().draft
    if (!now) return
    if (d.kind === 'point' ? d.moved : d.bars !== 0) commitDraft(now, true, d.before)
  }

  return (
    <canvas
      ref={canvasRef}
      className="tr-canvas"
      style={{ height: HEIGHT }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onPointerLeave={() => (hover.current = null)}
      onContextMenu={(e) => e.preventDefault()}
    />
  )
}

/** 波形：拍 b の位置に、曲の中の secAt(b) 秒のあたりの音を描く（拍で並べるので、テンポが違っても拍がそろう） */
function drawWave(
  g: CanvasRenderingContext2D,
  G: { w: number; beatOf: (x: number) => number; top: (s: Side) => number; overlapBeats: number },
  side: Side,
  wave: WaveformData | null,
  durSec: number,
  secAt: (beat: number) => number,
): void {
  const y0 = G.top(side)
  const mid = y0 + PANEL / 2
  const amp = PANEL / 2 - 6
  if (!wave) {
    g.fillStyle = '#9a9a96'
    g.fillText('LOADING…', 8, mid)
    return
  }
  const colors = side === 'out' ? DECK_COLORS.A : DECK_COLORS.B
  const bins = wave.bins
  for (let x = 0; x < G.w; x++) {
    const b = G.beatOf(x)
    const s0 = secAt(b)
    const s1 = secAt(G.beatOf(x + 1))
    if (s0 < 0 || s0 > durSec) continue
    // 鳴っていないところ（抜けた後・入る前）は薄く
    const live = side === 'out' ? b <= G.overlapBeats : b >= 0
    let i0 = Math.floor((s0 / durSec) * bins)
    let i1 = Math.max(i0 + 1, Math.ceil((s1 / durSec) * bins))
    i0 = Math.max(0, i0)
    i1 = Math.min(bins, i1)
    let o = 0
    let m = 0
    let c = 0
    for (let i = i0; i < i1; i++) {
      if (wave.outer[i] > o) o = wave.outer[i]
      if (wave.mid[i] > m) m = wave.mid[i]
      if (wave.core[i] > c) c = wave.core[i]
    }
    g.globalAlpha = live ? 1 : 0.3
    g.fillStyle = colors.outer
    g.fillRect(x, mid - o * amp, 1, o * amp * 2)
    g.fillStyle = colors.mid
    g.fillRect(x, mid - m * amp, 1, m * amp * 2)
    g.fillStyle = colors.core
    g.fillRect(x, mid - c * amp, 1, c * amp * 2)
  }
  g.globalAlpha = 1
}

/** 試聴中の再生位置（つなぎの拍位置）。試聴していなければ null */
function playhead(P: { from: Track; to: Track; outGrid: BeatGrid | null; inGrid: BeatGrid | null; layout: MixLayout }): number | null {
  if (!useTransitionEdit.getState().previewing) return null
  for (const id of ['A', 'B'] as const) {
    const d = player.decks[id]
    if (d.trackId === P.from.id && d.isRunning) {
      const pos = player.getHeardPosition(id)
      if (P.outGrid && P.layout.outBeat0 !== null) return beatAtMs(P.outGrid, pos * 1000) - P.layout.outBeat0
      return (pos - P.layout.startSec) / P.layout.secPerBeat
    }
  }
  for (const id of ['A', 'B'] as const) {
    const d = player.decks[id]
    if (d.trackId === P.to.id && d.isRunning) {
      const pos = player.getHeardPosition(id)
      if (P.inGrid && P.layout.inBeat0 !== null) return beatAtMs(P.inGrid, pos * 1000) - P.layout.inBeat0
      return (pos - P.layout.inStartSec) / P.layout.secPerBeat
    }
  }
  return null
}
