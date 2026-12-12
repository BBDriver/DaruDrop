// TRANSITION：2曲のつなぎの編集（F-12, F-13）。LIBRARY の曲と曲のあいだのつなぎのボタン（LIVE の EDIT）から開き、
// SAVE で保存してプレイリストへ戻る。
// 上に2曲の波形を拍でそろえて並べ、波形を左右にドラッグしてつなぎの位置（A の抜け始め・B の入り）を拍単位で動かす。
// 下に線（音量・EQ・フィルター・エコー・リバーブ）を1本ずつ行に並べ、点で編集する。線を編集すると種類は CUSTOM になる
import { useEffect, useMemo, useRef } from 'react'
import { barAtMs, beatAtMs, type BeatGrid } from '@shared/beatgrid'
import { beatMatchAllowed } from '@shared/tempoPlan'
import { LANES, LENGTH_BARS, LOOP_BARS, PRESETS, choiceLabel, laneValueAt, outShiftBeats, presetLabel, type CurveType, type LaneName } from '@shared/transition'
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
  type Snap,
} from '@shared/transitionEdit'
import type { Track } from '@shared/types'
import type { WaveformData } from '../../audio/waveform'
import { askConfirm } from '../components/ConfirmDialog'
import { Frame, Panel } from '../components/Frame'
import { DECK_COLORS } from '../components/Waveform'
import { useDetailWaveform } from '../components/useDetailWaveform'
import { useLibrary } from '../state/library'
import { player, trackGrid, usePlayer } from '../state/player'
import {
  PREVIEW_PLAYLIST,
  closeTransition,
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
/** 行の見出し（上下の目安つき） */
const LANE_TITLE: Record<LaneName, { name: string; hi: string; lo: string }> = {
  volume: { name: 'VOLUME', hi: '100%', lo: '0' },
  eqLow: { name: 'EQ LOW', hi: '0dB', lo: 'CUT' },
  eqMid: { name: 'EQ MID', hi: '0dB', lo: 'CUT' },
  eqHigh: { name: 'EQ HIGH', hi: '0dB', lo: 'CUT' },
  filter: { name: 'FILTER', hi: 'HPF', lo: 'LPF' },
  echo: { name: 'ECHO', hi: 'WET', lo: 'OFF' },
  reverb: { name: 'REVERB', hi: 'WET', lo: 'OFF' },
}
const CURVES: { id: CurveType; label: string }[] = [
  { id: 'linear', label: 'LINEAR' },
  { id: 'curve', label: 'CURVE' },
  { id: 'step', label: 'STEP' },
]

/** 吸着の1歩（拍）。0 は吸着なし。吸着なしのときのボタンの1歩は 1/4 拍 */
const snapStep = (snap: Snap, bpb: number): number => (snap === 'bar' ? bpb : snap)
const buttonStep = (snap: Snap, bpb: number): number => snapStep(snap, bpb) || 0.25
const roundBeats = (v: number): number => Math.round(v * 1000) / 1000

/** 編集する曲の組の候補：開いたプレイリストの、今の並びでとなりあう曲（くり返しなら最後→最初も） */
function usePairs(): { fromId: string; toId: string }[] {
  const playlists = useLibrary((s) => s.playlists)
  const repeat = useLibrary((s) => s.settings.repeat)
  const playlistId = useTransitionEdit((s) => s.playlistId)
  return useMemo(() => {
    const pl = playlists.find((p) => p.id === playlistId)
    if (!pl) return []
    const ids = pl.trackIds
    const pairs = ids.slice(0, -1).map((id, i) => ({ fromId: id, toId: ids[i + 1] }))
    if (repeat && ids.length > 1) pairs.push({ fromId: ids[ids.length - 1], toId: ids[0] })
    return pairs
  }, [playlists, playlistId, repeat])
}

/** 戻る：保存していない編集があれば確かめる */
async function backToPlaylist(): Promise<void> {
  if (isDirty(useTransitionEdit.getState()) && !(await askDiscard('戻り'))) return
  closeTransition()
}

/** 保存していない編集を捨ててよいか */
function askDiscard(action: string): Promise<boolean> {
  return askConfirm({
    title: 'UNSAVED CHANGES',
    message: `保存していない編集があります。保存せずに${action}ますか？`,
    okLabel: 'DISCARD',
    danger: true,
  })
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

  // 試聴が他の再生で終わった（STOP・LIVE で別の曲を鳴らした等）
  useEffect(() => {
    if (s.previewing && (status === 'stopped' || playlistId !== PREVIEW_PLAYLIST)) stopPreview()
  }, [s.previewing, status, playlistId])

  // 元に戻す・やり直し・保存・点の削除
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return
      const k = e.key.toLowerCase()
      if (e.ctrlKey && k === 'z' && !e.shiftKey) undo()
      else if (e.ctrlKey && (k === 'y' || (k === 'z' && e.shiftKey))) redo()
      else if (e.ctrlKey && k === 's') saveDraft()
      else if (e.key === 'Escape' && !useTransitionEdit.getState().selected) void backToPlaylist()
      else if (e.key === 'Escape') useTransitionEdit.setState({ selected: null })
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
  // 今の組の場所。並べ替えで組がとなりあわなくなっていても、A の曲の場所から前後へ移れる
  const exact = pairs.findIndex((p) => p.fromId === from.id && p.toId === to.id)
  const pairIndex = exact >= 0 ? exact : pairs.findIndex((p) => p.fromId === from.id)
  const playlistName = useLibrary((st) => st.playlists.find((p) => p.id === s.playlistId)?.name ?? null)
  const returnTo = s.returnTo
  const goPair = async (p: { fromId: string; toId: string }): Promise<void> => {
    if (dirty && !(await askDiscard('となりの組へ移り'))) return
    openTransition(p.fromId, p.toId, false, s.playlistId)
  }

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

  const loopBars = draft.spec.overlapBars > 0 ? (choice.loopBars ?? draft.spec.loopBars) : 0
  const outShift = outShiftBeats(choice, bpb)
  const inOffset = choice.inOffsetBeats ?? 0
  const step = buttonStep(s.snap, bpb)
  const sel = s.selected
  const selPoint = sel && draft.spec[sel.side][sel.lane]?.[sel.index]
  const isCustom = !!choice.custom

  return (
    <div className="transition-screen">
      <Panel
        label="TRANSITION"
        right={<span className={`tag ${dirty ? '' : 'tag--off'}`}>{dirty ? 'UNSAVED' : 'SAVED'}</span>}
      >
        <div className="tr-head">
          <div className="tr-pair">
            <button className="btn" onClick={backToPlaylist} title="編集を閉じて戻る（Esc）">
              ← {returnTo === 'LIBRARY' && playlistName ? playlistName : returnTo}
            </button>
            <button className="btn btn--small" disabled={pairIndex <= 0} onClick={() => goPair(pairs[pairIndex - 1])} title="前の組">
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
              onClick={() => goPair(pairs[pairIndex + 1])}
              title="次の組"
            >
              ▶
            </button>
            {exact < 0 && s.playlistId && <span className="tr-warn small">今の曲順ではとなりあっていない組です</span>}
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
                ■ STOP PREVIEW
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
            <button
              className="btn btn--primary"
              onClick={() => {
                if (dirty) saveDraft()
                closeTransition()
              }}
              title="保存してプレイリストへ戻る（保存だけなら Ctrl+S）"
            >
              {dirty ? 'SAVE & BACK' : 'DONE'}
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
                  className={`btn btn--small ${!isCustom && choice.preset === p.id ? 'is-on' : ''} ${isCustom && choice.preset === p.id ? 'is-base' : ''}`}
                  title={isCustom ? `${p.note}（選ぶと編集した線を捨ててこのプリセットに戻す）` : p.note}
                  onClick={() => commitDraft(applyPreset(draft, p.id, bpb))}
                >
                  {p.label}
                </button>
              ))}
              <button
                className={`btn btn--small ${isCustom ? 'is-on' : ''}`}
                disabled={!isCustom}
                title={isCustom ? `${presetLabel(choice.preset)} をもとに線を編集したつなぎ` : '下の線を編集すると CUSTOM になる'}
              >
                CUSTOM
              </button>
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
                  onClick={() => commitDraft(setLength(draft, n, bpb))}
                >
                  {n}
                </button>
              ))}
            </div>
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
            <span className="label">SNAP</span>
            <div className="seg">
              {SNAPS.map((sn) => (
                <button
                  key={String(sn.id)}
                  className={`btn btn--small ${s.snap === sn.id ? 'is-on' : ''}`}
                  onClick={() => useTransitionEdit.setState({ snap: sn.id })}
                  title="位置と点を拍に吸い付ける細かさ。OFF は吸着なし（Alt を押している間も吸着なし）"
                >
                  {sn.label}
                </button>
              ))}
            </div>
          </div>
          <PosControl
            deck="a"
            label="OUT"
            title="A（抜ける曲）のどこからつなぎ始めるか。既定（曲の終わり − 長さ）からのずれ"
            value={outShift}
            disabled={choice.preset === 'none'}
            step={step}
            onChange={(v) => commitDraft(withOutShift(draft, v))}
          />
          <PosControl
            deck="b"
            label="IN"
            title="B（入る曲）をどこから鳴らすか。最初の1拍目からのずれ（＋で曲の先から）"
            value={inOffset}
            step={step}
            onChange={(v) => commitDraft(withInOffset(draft, v))}
          />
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
        <EditCanvas from={from} to={to} outGrid={outGrid} inGrid={inGrid} outWave={outWave} inWave={inWave} layout={layout} draft={draft} bpb={bpb} />
      </Frame>

      <div className="tr-foot mono small">
        <span>
          {sel && selPoint
            ? `${sel.side === 'out' ? 'A' : 'B'} · ${LANE_TITLE[sel.lane].name} · ${Math.floor(selPoint.beat / bpb) + 1} 小節 ${fmt((selPoint.beat % bpb) + 1)} 拍 · ${fmt(selPoint.value)}`
            : `${choiceLabel(choice)}${isCustom ? `（${presetLabel(choice.preset)} ベース）` : ''} ${layout.preset === 'none' ? '' : `${layout.lengthBars} BAR`} · A ${formatTime(layout.startSec)} から（終わりの ${fmt(from.durationMs / 1000 - layout.startSec)} 秒前）· B ${formatTime(layout.inStartSec)} から`}
        </span>
        {layout.preset !== 'none' && layout.startSec + draft.spec.overlapBars * layout.beatsPerBar * layout.secPerBeat > from.durationMs / 1000 + 0.05 && (
          <span className="tr-warn">A がつなぎの終わりより先に終わります（A OUT を − に）</span>
        )}
        <span className="dim">波形を左右にドラッグで位置 · 線の上をクリックで点を追加 · ドラッグで移動 · 右クリックで削除 · Alt で吸着なし · 目盛りの ■ で長さ</span>
      </div>
    </div>
  )
}

/** A の抜け始めのずれ（合計の拍）を書く。古い shiftBars は拍に直して shiftBeats にまとめる */
function withOutShift(d: EditDraft, beats: number): EditDraft {
  const { shiftBars: _b, shiftBeats: _s, ...rest } = d.choice
  const v = roundBeats(beats)
  return { ...d, choice: v ? { ...rest, shiftBeats: v } : rest }
}
/** B の入りのずれ（拍）を書く */
function withInOffset(d: EditDraft, beats: number): EditDraft {
  const { inOffsetBeats: _i, ...rest } = d.choice
  const v = roundBeats(Math.max(-64, Math.min(2048, beats)))
  return { ...d, choice: v ? { ...rest, inOffsetBeats: v } : rest }
}

/** 位置のずれ（拍）：− / + ボタンと値、0 に戻す */
function PosControl(props: { deck: 'a' | 'b'; label: string; title: string; value: number; step: number; disabled?: boolean; onChange: (v: number) => void }) {
  const { value, step, disabled, onChange } = props
  return (
    <div className="tr-group" title={props.title}>
      <span className={`tr-deck tr-deck--${props.deck}`}>{props.deck.toUpperCase()}</span>
      <span className="label">{props.label}</span>
      <button className="btn btn--small" disabled={disabled} onClick={() => onChange(value - step)} title={`${fmt(step)} 拍 前へ`}>
        −
      </button>
      <span className="mono tr-num">{`${value > 0 ? '+' : ''}${fmt(value)} BEAT`}</span>
      <button className="btn btn--small" disabled={disabled} onClick={() => onChange(value + step)} title={`${fmt(step)} 拍 後ろへ`}>
        +
      </button>
      <button className="btn btn--small" disabled={disabled || value === 0} onClick={() => onChange(0)} title="既定の位置に戻す">
        0
      </button>
    </div>
  )
}

const fmt = (v: number): string => (Math.round(v * 100) / 100).toString()
function formatTime(sec: number): string {
  const s = Math.max(0, sec)
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}.${String(Math.floor((s % 1) * 10))}`
}

// ---- 編集エリア（キャンバス） ----

/** 左の見出しの幅 */
const LABEL_W = 112
const RULER = 24
const WAVE_H = 96
const WAVE_GAP = 4
/** 波形と線の行のあいだ */
const SECTION_GAP = 14
/** 線の行：A と B の2段 */
const SUB_H = 40
const ROW_GAP = 6
const SUB_PAD = 5
const WAVES_BOTTOM = RULER + WAVE_H * 2 + WAVE_GAP
const LANES_TOP = WAVES_BOTTOM + SECTION_GAP
const HEIGHT = LANES_TOP + LANE_ORDER.length * (SUB_H * 2 + ROW_GAP)

const sideColor = (side: Side): string => (side === 'out' ? DECK_COLORS.A.mid : DECK_COLORS.B.mid)
const SIDES: Side[] = ['out', 'in']

type Zone = { kind: 'ruler' } | { kind: 'wave'; side: Side } | { kind: 'lane'; side: Side; lane: LaneName } | null

interface CanvasProps {
  from: Track
  to: Track
  outGrid: BeatGrid | null
  inGrid: BeatGrid | null
  outWave: WaveformData | null
  inWave: WaveformData | null
  layout: MixLayout
  draft: EditDraft
  bpb: number
}

function EditCanvas(props: CanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const p = useRef(props)
  p.current = props
  /** ドラッグ中のもの */
  const drag = useRef<
    | { kind: 'point'; side: Side; lane: LaneName; index: number; before: EditDraft; moved: boolean }
    | { kind: 'end'; x0: number; before: EditDraft; bars: number }
    | { kind: 'slide'; side: Side; x0: number; before: EditDraft; beats: number }
    | null
  >(null)
  const hover = useRef<{ x: number; y: number; alt: boolean } | null>(null)

  // 表示する拍の範囲：つなぎの 2 小節前から 2 小節後まで（重ねないつなぎは前後 4 小節）。
  // 長さのつまみをドラッグしている間は範囲を止めておく（つまみがマウスについてくるように）
  const viewRef = useRef<{ b0: number; b1: number } | null>(null)
  const view = (): { b0: number; b1: number; overlapBeats: number } => {
    const { draft, bpb } = p.current
    const overlapBeats = draft.spec.overlapBars * bpb
    if (drag.current?.kind === 'end' && viewRef.current) return { ...viewRef.current, overlapBeats }
    const v = overlapBeats > 0 ? { b0: -2 * bpb, b1: overlapBeats + 2 * bpb } : { b0: -4 * bpb, b1: 4 * bpb }
    viewRef.current = v
    return { ...v, overlapBeats }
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
    const plotW = Math.max(1, w - LABEL_W)
    const { b0, b1, overlapBeats } = view()
    const xOf = (beat: number): number => LABEL_W + ((beat - b0) / (b1 - b0)) * plotW
    const beatOf = (x: number): number => b0 + ((x - LABEL_W) / plotW) * (b1 - b0)
    const waveTop = (side: Side): number => (side === 'out' ? RULER : RULER + WAVE_H + WAVE_GAP)
    const subTop = (lane: LaneName, side: Side): number =>
      LANES_TOP + LANE_ORDER.indexOf(lane) * (SUB_H * 2 + ROW_GAP) + (side === 'out' ? 0 : SUB_H)
    const yOf = (side: Side, lane: LaneName, v: number): number => {
      const L = LANES[lane]
      return subTop(lane, side) + SUB_PAD + (1 - (v - L.min) / (L.max - L.min)) * (SUB_H - 2 * SUB_PAD)
    }
    const valueOf = (side: Side, lane: LaneName, y: number): number => {
      const L = LANES[lane]
      return L.min + (1 - (y - subTop(lane, side) - SUB_PAD) / (SUB_H - 2 * SUB_PAD)) * (L.max - L.min)
    }
    const zoneAt = (x: number, y: number): Zone => {
      if (y < RULER) return { kind: 'ruler' }
      if (x < LABEL_W) return null
      if (y < RULER + WAVE_H) return { kind: 'wave', side: 'out' }
      if (y >= RULER + WAVE_H + WAVE_GAP && y < WAVES_BOTTOM) return { kind: 'wave', side: 'in' }
      if (y < LANES_TOP) return null
      const i = Math.floor((y - LANES_TOP) / (SUB_H * 2 + ROW_GAP))
      const inRow = y - LANES_TOP - i * (SUB_H * 2 + ROW_GAP)
      if (i < 0 || i >= LANE_ORDER.length || inRow >= SUB_H * 2) return null
      return { kind: 'lane', lane: LANE_ORDER[i], side: inRow < SUB_H ? 'out' : 'in' }
    }
    return { w, plotW, b0, b1, overlapBeats, xOf, beatOf, waveTop, subTop, yOf, valueOf, zoneAt }
  }
  type Geo = ReturnType<typeof geo>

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
    const { w, xOf, waveTop, subTop } = G
    const bpb = P.bpb
    g.clearRect(0, 0, w, HEIGHT)
    g.font = '11px "IBM Plex Mono", monospace'
    g.textBaseline = 'middle'

    // 目盛りの帯
    g.fillStyle = '#f5f5f2'
    g.fillRect(0, 0, w, RULER)
    g.fillStyle = '#111111'
    g.fillRect(0, RULER - 1, w, 1)

    // 行の背景（波形2本と、線の行）
    const rows: { y: number; h: number; side: Side }[] = [
      { y: waveTop('out'), h: WAVE_H, side: 'out' },
      { y: waveTop('in'), h: WAVE_H, side: 'in' },
    ]
    for (const lane of LANE_ORDER) for (const side of SIDES) rows.push({ y: subTop(lane, side), h: SUB_H, side })
    for (const r of rows) {
      g.fillStyle = '#ffffff'
      g.fillRect(LABEL_W, r.y, w - LABEL_W, r.h)
      if (G.overlapBeats > 0) {
        g.fillStyle = r.side === 'out' ? 'rgba(61,107,224,0.05)' : 'rgba(229,96,47,0.05)'
        g.fillRect(xOf(0), r.y, xOf(G.overlapBeats) - xOf(0), r.h)
      }
    }

    // 拍・小節の線と小節番号
    for (let b = Math.ceil(G.b0); b <= G.b1; b++) {
      const x = Math.round(xOf(b)) + 0.5
      const isBar = ((b % bpb) + bpb) % bpb === 0
      g.fillStyle = isBar ? 'rgba(17,17,17,0.35)' : 'rgba(17,17,17,0.09)'
      for (const r of rows) g.fillRect(x - 0.5, r.y, 1, r.h)
      if (isBar) {
        const bar = Math.floor(b / bpb)
        g.fillStyle = '#111111'
        g.fillRect(x - 0.5, RULER - 7, 1, 6)
        g.fillText(bar >= 0 ? String(bar + 1) : String(bar), x + 3, RULER / 2 - 1)
      }
    }

    // 波形（拍でそろえる。音量の線で振れ幅を変える）
    const loopBeats = (P.draft.spec.overlapBars > 0 ? (P.draft.choice.loopBars ?? P.draft.spec.loopBars) : 0) * bpb
    const vol = (side: Side) => (b: number): number =>
      G.overlapBeats > 0 && b >= 0 && b <= G.overlapBeats ? laneValueAt(P.draft.spec[side].volume, b, 1) : 1
    drawWave(g, G, 'out', P.outWave, P.from.durationMs / 1000, vol('out'), (b) =>
      secAtMixBeat(P.outGrid, P.layout.outBeat0, P.layout.startSec, P.layout.secPerBeat, loopBeats > 0 && b >= loopBeats ? b % loopBeats : b),
    )
    drawWave(g, G, 'in', P.inWave, P.to.durationMs / 1000, vol('in'), (b) =>
      secAtMixBeat(P.inGrid, P.layout.inBeat0, P.layout.inStartSec, P.layout.secPerBeat, b),
    )
    if (loopBeats > 0) {
      g.strokeStyle = DECK_COLORS.A.mid
      g.setLineDash([3, 3])
      for (let b = 0; b <= G.overlapBeats; b += loopBeats) {
        const x = Math.round(xOf(b)) + 0.5
        g.beginPath()
        g.moveTo(x, waveTop('out'))
        g.lineTo(x, waveTop('out') + WAVE_H)
        g.stroke()
      }
      g.setLineDash([])
      g.fillStyle = DECK_COLORS.A.mid
      g.fillText(`LOOP ${loopBeats / bpb} BAR`, xOf(0) + 6, waveTop('out') + WAVE_H - 10)
    }

    // 見出しの列
    g.fillStyle = '#f5f5f2'
    g.fillRect(0, RULER, LABEL_W, HEIGHT - RULER)
    g.fillStyle = '#111111'
    g.fillRect(LABEL_W - 1, RULER, 1, HEIGHT - RULER)
    for (const side of SIDES) {
      const y = waveTop(side) + 14
      g.fillStyle = sideColor(side)
      g.fillRect(8, y - 7, 14, 14)
      g.fillStyle = '#ffffff'
      g.fillText(side === 'out' ? 'A' : 'B', 11, y)
      g.fillStyle = '#111111'
      g.fillText(side === 'out' ? 'OUT' : 'IN', 28, y)
      g.fillStyle = '#9a9a96'
      g.fillText('⇆ DRAG', 28, y + 16)
    }
    g.fillStyle = '#111111'
    g.fillRect(0, LANES_TOP - SECTION_GAP / 2, w, 1)
    for (const lane of LANE_ORDER) {
      const t = LANE_TITLE[lane]
      const yA = subTop(lane, 'out')
      const yB = subTop(lane, 'in')
      g.fillStyle = '#111111'
      g.font = '600 11px "IBM Plex Mono", monospace'
      g.fillText(t.name, 8, yA + 12)
      g.font = '11px "IBM Plex Mono", monospace'
      g.fillStyle = '#9a9a96'
      g.fillText(`${t.hi} / ${t.lo}`, 8, yB + SUB_H - 12)
      for (const side of SIDES) {
        const y = subTop(lane, side)
        g.fillStyle = sideColor(side)
        g.fillRect(LABEL_W - 16, y + 4, 10, SUB_H - 8)
      }
      // A と B のあいだの細線、行の下の線
      g.fillStyle = 'rgba(17,17,17,0.12)'
      g.fillRect(LABEL_W, yB, w - LABEL_W, 1)
      g.fillStyle = 'rgba(17,17,17,0.35)'
      g.fillRect(0, yB + SUB_H, w, 1)
    }

    // 開始・終わりの線と目盛りの印（終わりのつまみで長さ）
    const marks = G.overlapBeats > 0 ? [0, G.overlapBeats] : [0]
    for (const b of marks) {
      const x = Math.round(xOf(b))
      g.fillStyle = '#111111'
      g.fillRect(x - 1, RULER, 2, HEIGHT - RULER)
      if (b > 0) g.fillRect(x - 5, 2, 10, 10)
      else {
        // 開始は ▼ の印だけ（位置は波形のドラッグで動かす）
        g.beginPath()
        g.moveTo(x - 5, 3)
        g.lineTo(x + 5, 3)
        g.lineTo(x, 12)
        g.closePath()
        g.fill()
      }
    }

    // 線
    if (G.overlapBeats > 0) {
      for (const lane of LANE_ORDER) {
        for (const side of SIDES) {
          const pts = P.draft.spec[side][lane]
          const neutral = LANES[lane].neutral
          // 何もかからない値の目安
          const ny = Math.round(G.yOf(side, lane, neutral)) + 0.5
          g.strokeStyle = 'rgba(17,17,17,0.15)'
          g.setLineDash([2, 3])
          g.beginPath()
          g.moveTo(LABEL_W, ny)
          g.lineTo(w, ny)
          g.stroke()
          g.setLineDash([])
          g.beginPath()
          const xa = Math.max(LABEL_W, xOf(0))
          const xb = Math.min(w, xOf(G.overlapBeats))
          for (let x = xa; x <= xb; x += 1) {
            const y = G.yOf(side, lane, laneValueAt(pts, G.beatOf(x), neutral))
            if (x === xa) g.moveTo(x, y)
            else g.lineTo(x, y)
          }
          g.strokeStyle = sideColor(side)
          g.lineWidth = pts?.length ? 2 : 1
          g.globalAlpha = pts?.length ? 1 : 0.5
          g.stroke()
          g.globalAlpha = 1
          g.lineWidth = 1
          ;(pts ?? []).forEach((pt, i) => {
            const x = xOf(pt.beat)
            const y = G.yOf(side, lane, pt.value)
            const sel = st.selected && st.selected.side === side && st.selected.lane === lane && st.selected.index === i
            g.fillStyle = sel ? sideColor(side) : '#ffffff'
            g.strokeStyle = '#111111'
            g.fillRect(x - 4, y - 4, 8, 8)
            g.strokeRect(x - 3.5, y - 3.5, 7, 7)
          })
        }
      }
    } else {
      g.fillStyle = '#9a9a96'
      g.fillText('重ねないつなぎ（CUT・NONE）には線がありません。TYPE で重ねるつなぎを選ぶと編集できます', LABEL_W + 12, LANES_TOP + 16)
    }

    // 追加の案内（線の上にマウスがあるとき）
    const hv = hover.current
    if (hv && !drag.current && G.overlapBeats > 0) {
      const z = G.zoneAt(hv.x, hv.y)
      if (z?.kind === 'lane') {
        const add = addCandidate(G, z.side, z.lane, hv.x, hv.y, hv.alt)
        if (add) {
          const x = xOf(add.beat)
          const y = G.yOf(z.side, z.lane, add.value)
          g.strokeStyle = sideColor(z.side)
          g.strokeRect(x - 3.5, y - 3.5, 7, 7)
          g.fillStyle = '#111111'
          g.fillText('+', x + 7, y - 7)
        }
      }
    }

    // ドラッグ中の位置のずれ
    const d = drag.current
    if (d?.kind === 'slide') {
      g.fillStyle = '#111111'
      g.fillText(`${d.beats > 0 ? '+' : ''}${fmt(d.beats)} BEAT`, LABEL_W + 8, waveTop(d.side) + WAVE_H - 12)
    }

    // 再生位置（試聴中、またはこの2曲のどちらかを鳴らしているとき）
    const ph = playhead(P)
    if (ph !== null && ph >= G.b0 && ph <= G.b1) {
      const x = Math.round(xOf(ph))
      g.fillStyle = '#e5602f'
      g.fillRect(x - 0.5, RULER, 1, HEIGHT - RULER)
    }
  }

  /** マウスの位置に点を足すなら、どこに足すか（線の近くにいるときだけ） */
  function addCandidate(G: Geo, side: Side, lane: LaneName, x: number, y: number, alt: boolean): { beat: number; value: number } | null {
    const st = useTransitionEdit.getState()
    const P = p.current
    const pts = P.draft.spec[side][lane]
    const raw = G.beatOf(x)
    if (raw < -0.01 || raw > G.overlapBeats + 0.01) return null
    const lineY = G.yOf(side, lane, laneValueAt(pts, raw, LANES[lane].neutral))
    if (Math.abs(lineY - y) > 8) return null
    if (pts && hitPoint(pts, x, y, (b, v) => [G.xOf(b), G.yOf(side, lane, v)], 8) >= 0) return null
    const beat = Math.max(0, Math.min(G.overlapBeats, alt ? raw : snapBeat(raw, st.snap, P.bpb)))
    return { beat, value: laneValueAt(pts, beat, LANES[lane].neutral) }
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
    const z = G.zoneAt(x, y)
    if (!z) return
    // 目盛りの終わりのつまみ：長さ
    if (z.kind === 'ruler') {
      if (G.overlapBeats > 0 && Math.abs(G.xOf(G.overlapBeats) - x) <= 8) {
        drag.current = { kind: 'end', x0: x, before: P.draft, bars: 0 }
        canvas.setPointerCapture(e.pointerId)
      }
      return
    }
    // 波形：左右にドラッグして位置を動かす
    if (z.kind === 'wave') {
      if (e.button !== 0) return
      if (z.side === 'out' && P.draft.choice.preset === 'none') return
      drag.current = { kind: 'slide', side: z.side, x0: x, before: P.draft, beats: 0 }
      canvas.setPointerCapture(e.pointerId)
      return
    }
    if (G.overlapBeats <= 0) return
    const { side, lane } = z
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
    const add = addCandidate(G, side, lane, x, y, e.altKey)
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
    const canvas = canvasRef.current!
    const { x, y } = local(e)
    hover.current = { x, y, alt: e.altKey }
    const G = geo(canvas)
    const P = p.current
    const d = drag.current
    if (!d) {
      const z = G.zoneAt(x, y)
      canvas.style.cursor =
        z?.kind === 'wave' && !(z.side === 'out' && P.draft.choice.preset === 'none')
          ? 'ew-resize'
          : z?.kind === 'ruler' && G.overlapBeats > 0 && Math.abs(G.xOf(G.overlapBeats) - x) <= 8
            ? 'ew-resize'
            : z?.kind === 'lane'
              ? 'crosshair'
              : 'default'
      return
    }
    const st = useTransitionEdit.getState()
    const beatsPerPx = (G.b1 - G.b0) / G.plotW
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
    if (d.kind === 'slide') {
      // 波形を右へ動かす＝その曲の中身が遅れて聞こえる＝曲の中のもっと前の位置でつなぐ
      const raw = (x - d.x0) * beatsPerPx
      const stepB = e.altKey ? 0 : snapStep(st.snap, P.bpb)
      const beats = roundBeats(stepB ? Math.round(raw / stepB) * stepB : raw)
      if (beats === d.beats) return
      d.beats = beats
      const c = d.before.choice
      commitDraft(
        d.side === 'out' ? withOutShift(d.before, outShiftBeats(c, P.bpb) - beats) : withInOffset(d.before, (c.inOffsetBeats ?? 0) - beats),
        false,
      )
      return
    }
    // 終わりのつまみ：小節単位で長さを変える（開始はそのまま）
    const bars = Math.round(((x - d.x0) * beatsPerPx) / P.bpb)
    if (bars === d.bars) return
    d.bars = bars
    const before = d.before
    const len = Math.max(1, Math.min(64, before.choice.lengthBars + bars))
    const resized = setLength(before, len, P.bpb)
    // 既定の開始は「終わり − 長さ」なので、長さを変えた分だけずらして開始を止めておく
    const delta = (len - before.choice.lengthBars) * P.bpb
    commitDraft(withOutShift(resized, outShiftBeats(before.choice, P.bpb) + delta), false)
  }

  const onPointerUp = (): void => {
    const d = drag.current
    drag.current = null
    if (!d) return
    const now = useTransitionEdit.getState().draft
    if (!now) return
    const changed = d.kind === 'point' ? d.moved : d.kind === 'slide' ? d.beats !== 0 : d.bars !== 0
    if (changed) commitDraft(now, true, d.before)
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
  G: { w: number; beatOf: (x: number) => number; waveTop: (s: Side) => number; overlapBeats: number },
  side: Side,
  wave: WaveformData | null,
  durSec: number,
  gainAt: (beat: number) => number,
  secAt: (beat: number) => number,
): void {
  const y0 = G.waveTop(side)
  const mid = y0 + WAVE_H / 2
  const amp = WAVE_H / 2 - 6
  if (!wave) {
    g.fillStyle = '#9a9a96'
    g.fillText('LOADING…', LABEL_W + 8, mid)
    return
  }
  const colors = side === 'out' ? DECK_COLORS.A : DECK_COLORS.B
  const bins = wave.bins
  for (let x = LABEL_W; x < G.w; x++) {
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
    const k = live ? Math.max(0.04, gainAt(b)) : 1
    g.globalAlpha = live ? 1 : 0.25
    g.fillStyle = colors.outer
    g.fillRect(x, mid - o * amp * k, 1, o * amp * 2 * k)
    g.fillStyle = colors.mid
    g.fillRect(x, mid - m * amp * k, 1, m * amp * 2 * k)
    g.fillStyle = colors.core
    g.fillRect(x, mid - c * amp * k, 1, c * amp * 2 * k)
  }
  g.globalAlpha = 1
}

/** 再生位置（つなぎの拍位置）。この2曲のどちらも鳴っていなければ null */
function playhead(P: { from: Track; to: Track; outGrid: BeatGrid | null; inGrid: BeatGrid | null; layout: MixLayout }): number | null {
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
