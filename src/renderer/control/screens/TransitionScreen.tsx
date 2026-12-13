// TRANSITION：2曲のつなぎの編集（F-12, F-13）。LIBRARY の曲と曲のあいだのつなぎのボタン（LIVE の EDIT）から開き、
// SAVE で保存してプレイリストへ戻る。画面イメージ（案B）の構成：
//   上の行（戻る・曲の組・元に戻す・試聴・保存）
//   大きな枠：上に A、下に B の波形。線は波形の上に直接重ね、編集中の線だけ点で動かせる。波形を左右にドラッグでつなぎの位置
//   枠の下：凡例・長さ・吸着・線の形・位置のずれ
//   プリセットの帯（オート〜なし ＋ CUSTOM）
//   カスタマイズメニュー（VOLUME・EQ・FILTER・EFFECT・LOOP・BEATMATCH）。欄を選ぶとその線を編集できる
import { useEffect, useMemo, useRef } from 'react'
import { barAtMs, beatAtMs, scaleGridTime, type BeatGrid } from '@shared/beatgrid'
import { camelot } from '@shared/beatDetect'
import { beatMatchAllowed } from '@shared/tempoPlan'
import { LANES, LOOP_BARS, PRESETS, laneValueAt, outShiftBeats, presetLabel, type CurveType, type LaneName, type PresetId } from '@shared/transition'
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
import { GROUP_LANES, MENU, PRESET_OPTION, applyOption, detectOption, type MenuGroup } from '@shared/transitionMenu'
import type { Track } from '@shared/types'
import type { WaveformData } from '../../audio/waveform'
import { askConfirm } from '../components/ConfirmDialog'
import { Frame, Panel } from '../components/Frame'
import { DECK_COLORS } from '../components/Waveform'
import { useDetailWaveform } from '../components/useDetailWaveform'
import { useLibrary } from '../state/library'
import { player, tempoInPlaylist, trackGrid, usePlayer } from '../state/player'
import {
  PREVIEW_PLAYLIST,
  applyDefaultDraft,
  autoReasonOf,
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

const LANE_NAME: Record<LaneName, string> = {
  volume: 'VOLUME',
  eqLow: 'EQ LOW',
  eqMid: 'EQ MID',
  eqHigh: 'EQ HIGH',
  filter: 'FILTER',
  echo: 'ECHO',
  reverb: 'REVERB',
}
/** プリセットの帯の名前（画面イメージどおり日本語） */
const PRESET_JA: Record<PresetId, string> = {
  fade: 'フェード',
  bassSwap: 'ベース入れ替え',
  filterRise: 'フィルターライズ',
  echoOut: 'エコーアウト',
  cut: 'カット',
  loopOut: 'ループアウト',
  none: 'なし',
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
const fmt = (v: number): string => (Math.round(v * 100) / 100).toString()

/** 編集を下書きに書く。編集したら「既定に任せる（オート）」はやめる */
function put(d: EditDraft, record = true, before?: EditDraft): void {
  const { useDefault: _u, ...rest } = d
  commitDraft(rest, record, before)
}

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

/** 速さを変えた曲の拍グリッド（時刻を縮める） */
function scaledGrid(g: BeatGrid | null, tempo: number): BeatGrid | null {
  return g ? scaleGridTime(g, tempo) : null
}

/** BPM の表示。プレイリストで変えていれば「136.0→150.0」 */
function bpmText(bpm: number, tempo: number): string {
  return Math.abs(tempo - 1) < 1e-6 ? bpm.toFixed(1) : `${bpm.toFixed(1)}→${(bpm * tempo).toFixed(1)}`
}

/** キーの表示（カメロット表記があればそれ） */
function keyText(t: Track): string {
  const k = t.key ?? t.detectedKey
  return camelot(k) ?? k ?? '—'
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
        put(removePoint(st.draft, st.selected.side, st.selected.lane, st.selected.index))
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
  const defaultIsAuto = useLibrary((st) => st.settings.mixDefaultPreset === 'auto')
  // プレイリストで BPM を変えた曲は、その速さで鳴らす。拍グリッドと長さも同じ倍率で縮め、
  // 再生エンジンと同じ時刻で計算する（波形は長さに対する割合で描くので、そのままでよい）
  const outTempo = useLibrary(() => tempoInPlaylist(s.playlistId, from.id))
  const inTempo = useLibrary(() => tempoInPlaylist(s.playlistId, to.id))
  const outGrid = useMemo(() => scaledGrid(trackGrid(from), outTempo), [from, outTempo])
  const inGrid = useMemo(() => scaledGrid(trackGrid(to), inTempo), [to, inTempo])
  const fromDur = from.durationMs / 1000 / outTempo
  const toDur = to.durationMs / 1000 / inTempo
  const outWave = useDetailWaveform(from.id)
  const inWave = useDetailWaveform(to.id)
  const bpb = outBeatsPerBar(from.id)
  const layout = mixLayout(draft.choice, outGrid, fromDur, inGrid, toDur)
  const choice = draft.choice
  const dirty = isDirty(s)
  // 今の組の場所。並べ替えで組がとなりあわなくなっていても、A の曲の場所から前後へ移れる
  const exact = pairs.findIndex((p) => p.fromId === from.id && p.toId === to.id)
  const pairIndex = exact >= 0 ? exact : pairs.findIndex((p) => p.fromId === from.id)
  const playlistName = useLibrary((st) => st.playlists.find((p) => p.id === s.playlistId)?.name ?? null)
  const goPair = async (p: { fromId: string; toId: string }): Promise<void> => {
    if (dirty && !(await askDiscard('となりの組へ移り'))) return
    openTransition(p.fromId, p.toId, false, s.playlistId)
  }

  // ビートマッチングの見込み
  const outBpm = 60 / layout.secPerBeat
  const inBpm = inGrid ? barAtMs(inGrid, layout.inStartSec * 1000 + 1).bpm : null
  const inMeter = inGrid ? barAtMs(inGrid, layout.inStartSec * 1000 + 1).beatsPerBar : null
  const bm = inBpm && inMeter && outGrid ? beatMatchAllowed(outBpm, inBpm, layout.beatsPerBar, inMeter, maxPct) : null
  const bmOn = choice.beatMatch !== false
  const matched = bmOn && bm?.ok && Math.abs(bm.tempo - 1) >= 0.0005
  const bmText = !bm
    ? 'BPM が分からない'
    : !bm.ok
      ? bm.reason
      : Math.abs(bm.tempo - 1) < 0.0005
        ? 'SAME BPM'
        : `A ${fmt(outBpm)}→${fmt(inBpm!)} · ${bm.tempo >= 1 ? '+' : ''}${((bm.tempo - 1) * 100).toFixed(1)}%`

  const overlap = draft.spec.overlapBars > 0
  const loopBars = overlap ? (choice.loopBars ?? draft.spec.loopBars) : 0
  const outShift = outShiftBeats(choice, bpb)
  const inOffset = choice.inOffsetBeats ?? 0
  const step = buttonStep(s.snap, bpb)
  const sel = s.selected
  const selPoint = sel && draft.spec[sel.side][sel.lane]?.[sel.index]
  const isCustom = !!choice.custom
  const useDefault = !!draft.useDefault
  const lane = s.lane
  const autoReason = useDefault && defaultIsAuto ? autoReasonOf(from.id, to.id) : undefined

  // 凡例：編集中の線と、点のあるほかの線
  const shownLanes = (Object.keys(LANES) as LaneName[]).filter((n) => n === lane || draft.spec.out[n]?.length || draft.spec.in[n]?.length)

  /** 長さを変える（開始の位置はそのまま） */
  const changeLength = (len: number): void => {
    const n = Math.max(1, Math.min(64, len))
    if (n === choice.lengthBars) return
    const resized = setLength(draft, n, bpb)
    put(withOutShift(resized, outShift + (n - choice.lengthBars) * bpb))
  }

  return (
    <div className="transition-screen">
      {/* 1. 上の行 */}
      <div className="tr-top">
        <button className="btn" onClick={backToPlaylist} title="編集を閉じて戻る（Esc）">
          ← {s.returnTo === 'LIBRARY' && playlistName ? playlistName : s.returnTo}
        </button>
        <button className="btn tr-sq" disabled={pairIndex <= 0} onClick={() => goPair(pairs[pairIndex - 1])} title="前の組">
          ◀
        </button>
        <div className="tr-pair">
          <span className="tr-deck tr-deck--a">A</span>
          <span className="tr-title" title={from.filePath}>
            {from.title || from.filePath}
          </span>
          <span className="tr-meta">
            {from.bpm ? bpmText(from.bpm, outTempo) : '—'} · {keyText(from)}
          </span>
          <span className="mono">→</span>
          <span className="tr-deck tr-deck--b">B</span>
          <span className="tr-title" title={to.filePath}>
            {to.title || to.filePath}
          </span>
          <span className="tr-meta">
            {to.bpm ? (matched ? `${(to.bpm * inTempo).toFixed(1)}→${outBpm.toFixed(1)}` : bpmText(to.bpm, inTempo)) : '—'} · {keyText(to)}
          </span>
        </div>
        <button
          className="btn tr-sq"
          disabled={pairIndex < 0 || pairIndex >= pairs.length - 1}
          onClick={() => goPair(pairs[pairIndex + 1])}
          title="次の組"
        >
          ▶
        </button>
        {exact < 0 && s.playlistId && <span className="tr-warn small">今の曲順ではとなりあっていない組です</span>}
        <div className="grow" />
        <span className={`tr-state ${dirty ? '' : 'is-saved'}`}>{dirty ? 'UNSAVED' : 'SAVED'}</span>
        <button className="btn tr-sq" disabled={s.past.length === 0} onClick={undo} title="元に戻す（Ctrl+Z）" aria-label="元に戻す">
          ↶
        </button>
        <button className="btn tr-sq" disabled={s.future.length === 0} onClick={redo} title="やり直し（Ctrl+Y）" aria-label="やり直し">
          ↷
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
        <button
          className="btn btn--ink"
          onClick={() => {
            if (dirty) saveDraft()
            closeTransition()
          }}
          title="保存してプレイリストへ戻る（保存だけなら Ctrl+S）"
        >
          {dirty ? 'SAVE & BACK' : 'DONE'}
        </button>
      </div>

      {/* 2. 大きな枠 */}
      <Frame className="tr-stage">
        <EditCanvas from={from} to={to} fromDur={fromDur} toDur={toDur} outTempo={outTempo} inTempo={inTempo} outGrid={outGrid} inGrid={inGrid} outWave={outWave} inWave={inWave} layout={layout} draft={draft} bpb={bpb} />
      </Frame>

      {/* 3. 枠の下 */}
      <div className="tr-sub">
        {overlap &&
          shownLanes.map((n) => (
            <span key={n} className={`tr-legend ${n === lane ? 'is-edit' : ''}`}>
              <i />
              {LANE_NAME[n]}
            </span>
          ))}
        {overlap && <span className="tr-sep" />}
        <span className="tr-len">
          <span className="k">LENGTH</span>
          <button className="btn tr-mini" disabled={choice.preset === 'none' || choice.lengthBars <= 1} onClick={() => changeLength(choice.lengthBars - 1)} aria-label="1小節短く">
            −
          </button>
          <span className="tr-len__v">{choice.preset === 'none' ? '—' : `${layout.lengthBars} BARS`}</span>
          <button className="btn tr-mini" disabled={choice.preset === 'none' || choice.lengthBars >= 64} onClick={() => changeLength(choice.lengthBars + 1)} aria-label="1小節長く">
            ＋
          </button>
        </span>
        <label className="tr-dd" title="位置と点を拍に吸い付ける細かさ。OFF は吸着なし（Alt を押している間も吸着なし）">
          <span className="k">SNAP</span>
          <select value={String(s.snap)} onChange={(e) => useTransitionEdit.setState({ snap: (SNAPS.find((x) => String(x.id) === e.target.value)?.id ?? 1) as Snap })}>
            {SNAPS.map((sn) => (
              <option key={String(sn.id)} value={String(sn.id)}>
                {sn.label}
              </option>
            ))}
          </select>
        </label>
        <label className="tr-dd" title="選んだ点から次の点までの線の形">
          <span className="k">CURVE</span>
          <select
            disabled={!selPoint}
            value={selPoint?.curve ?? ''}
            onChange={(e) => sel && put(setCurve(draft, sel.side, sel.lane, sel.index, e.target.value as CurveType))}
          >
            {!selPoint && <option value="">点を選ぶ</option>}
            {CURVES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </label>
        <div className="grow" />
        {layout.preset !== 'none' && layout.startSec + draft.spec.overlapBars * layout.beatsPerBar * layout.secPerBeat > fromDur + 0.05 && (
          <span className="tr-warn small">A がつなぎの終わりより先に終わります（A OUT を − に）</span>
        )}
        <PosControl
          deck="a"
          label="OUT"
          title="A（抜ける曲）のどこからつなぎ始めるか。既定（曲の終わり − 長さ）からのずれ。波形のドラッグでも動かせる"
          value={outShift}
          disabled={choice.preset === 'none'}
          step={step}
          onChange={(v) => put(withOutShift(draft, v))}
        />
        <PosControl
          deck="b"
          label="IN"
          title="B（入る曲）をどこから鳴らすか。最初の1拍目からのずれ（＋で曲の先から）。波形のドラッグでも動かせる"
          value={inOffset}
          step={step}
          onChange={(v) => put(withInOffset(draft, v))}
        />
      </div>

      {/* 4. プリセットの帯 */}
      <div className="tr-presets">
        <button
          className={useDefault ? 'is-on' : ''}
          onClick={applyDefaultDraft}
          title={
            defaultIsAuto
              ? `この組の設定を消して、曲の BPM・キー・曲尾と曲頭を見て自動で選ぶ${autoReason ? `（今は ${autoReason}）` : ''}`
              : 'この組の設定を消して、SETTINGS の既定のつなぎを使う'
          }
        >
          {defaultIsAuto ? 'オート' : '既定'}
        </button>
        {PRESETS.map((p) => {
          const on = !useDefault && !isCustom && choice.preset === p.id
          const base = (useDefault || isCustom) && choice.preset === p.id
          return (
            <button
              key={p.id}
              className={`${on ? 'is-on' : ''} ${base ? 'is-base' : ''}`}
              title={isCustom ? `${p.note}（選ぶと編集した線を捨ててこのプリセットに戻す）` : p.note}
              onClick={() => put(applyPreset(draft, p.id, bpb))}
            >
              {PRESET_JA[p.id]}
            </button>
          )
        })}
        <span
          className={`tr-presets__custom ${isCustom && !useDefault ? 'is-on' : ''}`}
          title={isCustom ? `${presetLabel(choice.preset)} をもとに線を編集したつなぎ` : '線を編集すると CUSTOM になる'}
        >
          CUSTOM
        </span>
      </div>

      {/* 5. カスタマイズメニュー */}
      <div className="tr-menu">
        <MenuCell group="volume" draft={draft} bpb={bpb} lane={lane} />
        <MenuCell group="eq" draft={draft} bpb={bpb} lane={lane} picks={[['eqLow', 'L'], ['eqMid', 'M'], ['eqHigh', 'H']]} name="EQ" />
        <MenuCell group="filter" draft={draft} bpb={bpb} lane={lane} />
        <MenuCell group="effect" draft={draft} bpb={bpb} lane={lane} picks={[['echo', 'ECHO'], ['reverb', 'REVERB']]} name="EFFECT" />
        <div className={`tr-cell ${overlap ? '' : 'is-off'}`} title="抜ける曲を、つなぎの頭から何小節ぶんくり返すか">
          <span className="tr-cell__name">LOOP (A)</span>
          <span className="tr-cell__val">
            <select
              disabled={!overlap}
              value={loopBars}
              onChange={(e) => put({ ...draft, choice: { ...choice, loopBars: Number(e.target.value) } })}
            >
              {LOOP_BARS.map((n) => (
                <option key={n} value={n}>
                  {n === 0 ? 'NONE' : `${n} BAR`}
                </option>
              ))}
            </select>
          </span>
        </div>
        <div className="tr-cell" title="ビートマッチング：抜ける曲（A）を入る曲（B）の BPM に合わせる。つなぎの前の数小節で A のテンポを B へ近づけ、重なっている間は B の BPM で拍をそろえる。B は元のテンポのまま">
          <span className="tr-cell__name">BEATMATCH</span>
          <span className="tr-cell__val">
            <span className={`small ${bmOn && bm?.ok ? 'dim' : 'tr-warn'}`}>{bmOn ? bmText : 'この組は OFF'}</span>
            <button className={`tr-toggle ${bmOn ? 'is-on' : ''}`} onClick={() => put({ ...draft, choice: { ...choice, beatMatch: !bmOn } })}>
              <i />
              {bmOn ? 'ON' : 'OFF'}
            </button>
          </span>
        </div>
      </div>
    </div>
  )
}

/** カスタマイズメニューの1欄（VOLUME・EQ・FILTER・EFFECT）。欄を押すとその線を編集できる */
function MenuCell(props: { group: MenuGroup; draft: EditDraft; bpb: number; lane: LaneName; picks?: [LaneName, string][]; name?: string }) {
  const { group, draft, bpb, lane, picks } = props
  const lanes = GROUP_LANES[group]
  const editing = lanes.includes(lane)
  const overlap = draft.spec.overlapBars > 0
  const current = detectOption(draft, group, bpb)
  /** 欄を選んだときに編集する線：前に選んでいた線があればそれ、なければ点のある線、なければ最初 */
  const target = (): LaneName => (editing ? lane : (lanes.find((n) => draft.spec.out[n]?.length || draft.spec.in[n]?.length) ?? lanes[0]))
  const pick = (n: LaneName): void => useTransitionEdit.setState({ lane: n, selected: null })
  return (
    <div
      className={`tr-cell ${editing && overlap ? 'is-edit' : ''} ${overlap ? '' : 'is-off'}`}
      onClick={() => overlap && !editing && pick(target())}
      title={overlap ? `押すと ${props.name ?? LANE_NAME[lanes[0]]} の線を上の枠で編集できる` : '重ねないつなぎ（カット・なし）には線がない'}
    >
      <span className="tr-cell__name">
        {props.name ?? LANE_NAME[lanes[0]]}
        {picks && (
          <span className="tr-cell__picks" onClick={(e) => e.stopPropagation()}>
            {picks.map(([n, label]) => (
              <button
                key={n}
                disabled={!overlap}
                className={editing && overlap && lane === n ? 'is-on' : ''}
                onClick={() => pick(n)}
                title={`${LANE_NAME[n]} の線を編集する`}
              >
                {label}
              </button>
            ))}
          </span>
        )}
        {editing && overlap && <span className="tr-cell__edit">EDITING</span>}
      </span>
      <span className="tr-cell__val" onClick={(e) => e.stopPropagation()}>
        <select
          disabled={!overlap}
          value={current ?? ''}
          title={MENU[group].find((o) => o.id === current)?.note}
          onChange={(e) => {
            put(applyOption(draft, group, e.target.value, bpb))
            pick(target())
          }}
        >
          {!overlap && <option value="">—</option>}
          <option value={PRESET_OPTION}>PRESET</option>
          {MENU[group].map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
          {current === 'custom' && (
            <option value="custom" disabled>
              CUSTOM
            </option>
          )}
        </select>
      </span>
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

/** 位置のずれ（拍）：− / + ボタンと値。値を押すと既定の位置に戻す */
function PosControl(props: { deck: 'a' | 'b'; label: string; title: string; value: number; step: number; disabled?: boolean; onChange: (v: number) => void }) {
  const { value, step, disabled, onChange } = props
  return (
    <span className="tr-pos" title={props.title}>
      <span className={`tr-deck tr-deck--${props.deck} tr-deck--s`}>{props.deck.toUpperCase()}</span>
      <span className="k">{props.label}</span>
      <button className="btn tr-mini" disabled={disabled} onClick={() => onChange(value - step)} aria-label={`${fmt(step)} 拍 前へ`}>
        −
      </button>
      <button className="tr-pos__v" disabled={disabled || value === 0} onClick={() => onChange(0)} title="押すと既定の位置に戻す">
        {`${value > 0 ? '+' : ''}${fmt(value)} BEAT`}
      </button>
      <button className="btn tr-mini" disabled={disabled} onClick={() => onChange(value + step)} aria-label={`${fmt(step)} 拍 後ろへ`}>
        ＋
      </button>
    </span>
  )
}

// ---- 大きな枠（キャンバス） ----

/** 枠の高さ（CSS px、1px 単位） */
const HEIGHT = 510
/** 左右の余白（照準マークと文字のため） */
const PAD_X = 36
/** 上の余白：文字の行と小節番号 */
const TOP = 40
/** 下の余白：B の文字の行 */
const BOTTOM = 26
/** A と B のあいだ */
const GAP = 12
const HALF_H = Math.floor((HEIGHT - TOP - BOTTOM - GAP) / 2)
/** 線を描く上下の余白（波形の半分の中） */
const LINE_PAD = 10
const halfTop = (side: Side): number => (side === 'out' ? TOP : TOP + HALF_H + GAP)
const DIVIDER_Y = TOP + HALF_H + GAP / 2

type Zone = { kind: 'ruler' } | { kind: 'half'; side: Side } | null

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
  /** プレイリストで変えた速さで鳴らすときの長さ（秒）と倍率 */
  fromDur: number
  toDur: number
  outTempo: number
  inTempo: number
}

/** 線の値を、選んだ点の説明用の文字にする */
function valueText(lane: LaneName, v: number): string {
  if (lane === 'filter') return Math.abs(v) < 0.005 ? 'OFF' : `${v > 0 ? 'HPF' : 'LPF'} ${Math.round(Math.abs(v) * 100)}%`
  return `${Math.round(v * 100)}%`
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
    const plotW = Math.max(1, w - PAD_X * 2)
    const { b0, b1, overlapBeats } = view()
    const xOf = (beat: number): number => PAD_X + ((beat - b0) / (b1 - b0)) * plotW
    const beatOf = (x: number): number => b0 + ((x - PAD_X) / plotW) * (b1 - b0)
    const yOf = (side: Side, lane: LaneName, v: number): number => {
      const L = LANES[lane]
      return halfTop(side) + LINE_PAD + (1 - (v - L.min) / (L.max - L.min)) * (HALF_H - 2 * LINE_PAD)
    }
    const valueOf = (side: Side, lane: LaneName, y: number): number => {
      const L = LANES[lane]
      return L.min + (1 - (y - halfTop(side) - LINE_PAD) / (HALF_H - 2 * LINE_PAD)) * (L.max - L.min)
    }
    const zoneAt = (x: number, y: number): Zone => {
      if (y < TOP) return { kind: 'ruler' }
      if (x < PAD_X - 4 || x > w - PAD_X + 4) return null
      if (y < TOP + HALF_H) return { kind: 'half', side: 'out' }
      if (y >= halfTop('in') && y < halfTop('in') + HALF_H) return { kind: 'half', side: 'in' }
      return null
    }
    return { w, plotW, b0, b1, overlapBeats, xOf, beatOf, yOf, valueOf, zoneAt }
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
    const { w, xOf } = G
    const bpb = P.bpb
    const x0 = PAD_X
    const x1 = w - PAD_X
    g.clearRect(0, 0, w, HEIGHT)
    g.font = '11px "IBM Plex Mono", monospace'
    g.textBaseline = 'middle'

    // つなぎの区間を薄く色づけ
    if (G.overlapBeats > 0) {
      g.fillStyle = 'rgba(61,107,224,0.05)'
      g.fillRect(xOf(0), halfTop('out'), xOf(G.overlapBeats) - xOf(0), HALF_H)
      g.fillStyle = 'rgba(229,96,47,0.05)'
      g.fillRect(xOf(0), halfTop('in'), xOf(G.overlapBeats) - xOf(0), HALF_H)
    }

    // 拍・小節の線と小節番号
    for (let b = Math.ceil(G.b0); b <= G.b1; b++) {
      const x = Math.round(xOf(b)) + 0.5
      const isBar = ((b % bpb) + bpb) % bpb === 0
      g.fillStyle = isBar ? 'rgba(17,17,17,0.22)' : 'rgba(17,17,17,0.07)'
      g.fillRect(x - 0.5, TOP, 1, HEIGHT - TOP - BOTTOM)
      if (isBar) {
        const bar = Math.floor(b / bpb)
        g.fillStyle = '#555555'
        g.font = '10px "IBM Plex Mono", monospace'
        g.fillText(bar >= 0 ? String(bar + 1) : String(bar), x + 3, TOP - 10)
        g.font = '11px "IBM Plex Mono", monospace'
      }
    }

    // 波形（拍でそろえる。音量の線では縮めない）
    const loopBeats = (P.draft.spec.overlapBars > 0 ? (P.draft.choice.loopBars ?? P.draft.spec.loopBars) : 0) * bpb
    drawWave(g, G, 'out', P.outWave, P.fromDur, (b) =>
      secAtMixBeat(P.outGrid, P.layout.outBeat0, P.layout.startSec, P.layout.secPerBeat, loopBeats > 0 && b >= loopBeats ? b % loopBeats : b),
    )
    drawWave(g, G, 'in', P.inWave, P.toDur, (b) => secAtMixBeat(P.inGrid, P.layout.inBeat0, P.layout.inStartSec, P.layout.secPerBeat, b))
    if (loopBeats > 0) {
      g.strokeStyle = DECK_COLORS.A.mid
      g.setLineDash([3, 3])
      for (let b = 0; b <= G.overlapBeats; b += loopBeats) {
        const x = Math.round(xOf(b)) + 0.5
        g.beginPath()
        g.moveTo(x, halfTop('out'))
        g.lineTo(x, halfTop('out') + HALF_H)
        g.stroke()
      }
      g.setLineDash([])
      g.fillStyle = DECK_COLORS.A.mid
      g.fillText(`LOOP ${loopBeats / bpb} BAR`, xOf(0) + 6, halfTop('out') + HALF_H - 10)
    }

    // A と B のあいだの破線
    g.strokeStyle = '#111111'
    g.setLineDash([4, 4])
    g.beginPath()
    g.moveTo(x0, DIVIDER_Y + 0.5)
    g.lineTo(x1, DIVIDER_Y + 0.5)
    g.stroke()
    g.setLineDash([])

    // 開始・終わりの線と目盛りの印（終わりの ■ で長さ）
    const marks = G.overlapBeats > 0 ? [0, G.overlapBeats] : [0]
    for (const b of marks) {
      const x = Math.round(xOf(b))
      g.fillStyle = '#111111'
      g.fillRect(x - 1, TOP - 6, 2, HEIGHT - TOP - BOTTOM + 6)
      if (b > 0) g.fillRect(x - 5, TOP - 16, 10, 10)
      else {
        g.beginPath()
        g.moveTo(x - 5, TOP - 16)
        g.lineTo(x + 5, TOP - 16)
        g.lineTo(x, TOP - 7)
        g.closePath()
        g.fill()
      }
    }

    // 線：ほかの線は細い破線、編集中の線は太い実線と点
    if (G.overlapBeats > 0) {
      const xa = Math.max(x0, xOf(0))
      const xb = Math.min(x1, xOf(G.overlapBeats))
      const path = (side: Side, lane: LaneName): void => {
        const pts = P.draft.spec[side][lane]
        g.beginPath()
        for (let x = xa; x <= xb; x += 1) {
          const y = G.yOf(side, lane, laneValueAt(pts, G.beatOf(x), LANES[lane].neutral))
          if (x === xa) g.moveTo(x, y)
          else g.lineTo(x, y)
        }
      }
      for (const side of ['out', 'in'] as Side[]) {
        for (const lane of Object.keys(LANES) as LaneName[]) {
          if (lane === st.lane || !P.draft.spec[side][lane]?.length) continue
          path(side, lane)
          g.strokeStyle = 'rgba(17,17,17,0.45)'
          g.lineWidth = 1.5
          g.setLineDash([6, 4])
          g.stroke()
          g.setLineDash([])
        }
        // 編集中の線（点が無ければ何もかからない値のまま）
        path(side, st.lane)
        g.strokeStyle = '#111111'
        g.lineWidth = 2.5
        g.stroke()
        g.lineWidth = 1
        ;(P.draft.spec[side][st.lane] ?? []).forEach((pt, i) => {
          const x = xOf(pt.beat)
          const y = G.yOf(side, st.lane, pt.value)
          const sel = st.selected && st.selected.side === side && st.selected.lane === st.lane && st.selected.index === i
          g.fillStyle = sel ? '#111111' : '#ffffff'
          g.strokeStyle = '#111111'
          g.lineWidth = 1.5
          g.fillRect(x - 4.5, y - 4.5, 9, 9)
          g.strokeRect(x - 4.5, y - 4.5, 9, 9)
          g.lineWidth = 1
        })
      }
    } else {
      chip(g, '重ねないつなぎ（カット・なし）には線がありません。プリセットの帯で重ねるつなぎを選ぶと編集できます', (x0 + x1) / 2, DIVIDER_Y, 'center')
    }

    // 追加の案内（編集中の線の上にマウスがあるとき）
    const hv = hover.current
    if (hv && !drag.current && G.overlapBeats > 0) {
      const z = G.zoneAt(hv.x, hv.y)
      if (z?.kind === 'half') {
        const add = addCandidate(G, z.side, hv.x, hv.y, hv.alt)
        if (add) {
          const x = xOf(add.beat)
          const y = G.yOf(z.side, st.lane, add.value)
          g.strokeStyle = '#111111'
          g.strokeRect(x - 4.5, y - 4.5, 9, 9)
          g.fillStyle = '#111111'
          g.fillText('+', x + 8, y - 8)
        }
      }
    }

    // 中央の札：種類と長さ
    if (G.overlapBeats > 0) {
      const d = P.draft
      const label = `${d.useDefault ? 'AUTO · ' : ''}${d.choice.custom ? `CUSTOM（${presetLabel(d.choice.preset)}）` : presetLabel(d.choice.preset)} · ${P.layout.lengthBars} BARS`
      chip(g, label, (xOf(0) + xOf(G.overlapBeats)) / 2, DIVIDER_Y, 'center')
    }

    // 選んだ点の説明
    const s0 = st.selected
    const sp = s0 && s0.lane === st.lane ? P.draft.spec[s0.side][s0.lane]?.[s0.index] : null
    if (s0 && sp) {
      const x = xOf(sp.beat)
      const y = G.yOf(s0.side, s0.lane, sp.value)
      const text = `${s0.side === 'out' ? 'A' : 'B'} · ${LANE_NAME[s0.lane]} · ${Math.floor(sp.beat / bpb) + 1} 小節 ${fmt((sp.beat % bpb) + 1)} 拍 · ${valueText(s0.lane, sp.value)}`
      const below = y < halfTop(s0.side) + HALF_H / 2
      chip(g, text, Math.min(x1 - 4, Math.max(x0 + 4, x)), y + (below ? 22 : -22), x > (x0 + x1) / 2 ? 'right' : 'left')
    }

    // ドラッグ中の位置のずれ
    const dr = drag.current
    if (dr?.kind === 'slide') chip(g, `${dr.beats > 0 ? '+' : ''}${fmt(dr.beats)} BEAT`, x0 + 8, halfTop(dr.side) + HALF_H - 14, 'left')

    // 再生位置（試聴中、またはこの2曲のどちらかを鳴らしているとき）
    const ph = playhead(P)
    if (ph !== null && ph >= G.b0 && ph <= G.b1) {
      const x = Math.round(xOf(ph))
      g.fillStyle = '#e5602f'
      g.fillRect(x - 0.5, TOP, 1, HEIGHT - TOP - BOTTOM)
    }

    // 文字：A・B のどこを使うか、操作の案内
    const barsOf = (grid: BeatGrid | null, sec: number): string => {
      if (!grid || P.layout.preset === 'none') return ''
      const b = barAtMs(grid, sec * 1000 + 1).bar + 1
      return ` · BAR ${b}–${b + Math.max(0, P.layout.lengthBars - 1)}`
    }
    deckLabel(g, 'A ▸', DECK_COLORS.A.mid, `OUT${barsOf(P.outGrid, P.layout.startSec)} · ⇆ 波形をドラッグで位置`, x0 + 4, 12)
    deckLabel(g, 'B ▹', DECK_COLORS.B.mid, `IN${barsOf(P.inGrid, P.layout.inStartSec)} · ⇆ 波形をドラッグで位置`, x0 + 4, HEIGHT - 12)
    if (G.overlapBeats > 0) {
      g.fillStyle = '#9a9a96'
      g.textAlign = 'right'
      g.fillText(`${LANE_NAME[st.lane]}：線をクリックで点を追加 · ドラッグで移動 · 右クリックで削除 · Alt で吸着なし`, x1 - 4, 12)
      g.textAlign = 'left'
    }
  }

  /** マウスの位置に点を足すなら、どこに足すか（編集中の線の近くにいるときだけ） */
  function addCandidate(G: Geo, side: Side, x: number, y: number, alt: boolean): { beat: number; value: number } | null {
    const st = useTransitionEdit.getState()
    const P = p.current
    const lane = st.lane
    const pts = P.draft.spec[side][lane]
    const raw = G.beatOf(x)
    if (raw < -0.01 || raw > G.overlapBeats + 0.01) return null
    const lineY = G.yOf(side, lane, laneValueAt(pts, raw, LANES[lane].neutral))
    if (Math.abs(lineY - y) > 8) return null
    if (pts && hitPoint(pts, x, y, (b, v) => [G.xOf(b), G.yOf(side, lane, v)], 9) >= 0) return null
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
    const st = useTransitionEdit.getState()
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
    const side = z.side
    const lane = st.lane
    // 編集中の線の点・線の上：点の編集
    if (G.overlapBeats > 0) {
      const pts = P.draft.spec[side][lane] ?? []
      const hit = hitPoint(pts, x, y, (b, v) => [G.xOf(b), G.yOf(side, lane, v)], 9)
      if (hit >= 0) {
        if (e.button === 2) {
          put(removePoint(P.draft, side, lane, hit))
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
        put(r.draft, false)
        useTransitionEdit.setState({ selected: { side, lane, index: r.index } })
        drag.current = { kind: 'point', side, lane, index: r.index, before: P.draft, moved: true }
        canvas.setPointerCapture(e.pointerId)
        return
      }
    }
    if (e.button !== 0) return
    // それ以外：波形を左右にドラッグして位置を動かす
    useTransitionEdit.setState({ selected: null })
    if (side === 'out' && P.draft.choice.preset === 'none') return
    drag.current = { kind: 'slide', side, x0: x, before: P.draft, beats: 0 }
    canvas.setPointerCapture(e.pointerId)
  }

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>): void => {
    const canvas = canvasRef.current!
    const { x, y } = local(e)
    hover.current = { x, y, alt: e.altKey }
    const G = geo(canvas)
    const P = p.current
    const d = drag.current
    const st = useTransitionEdit.getState()
    if (!d) {
      const z = G.zoneAt(x, y)
      let cursor = 'default'
      if (z?.kind === 'ruler' && G.overlapBeats > 0 && Math.abs(G.xOf(G.overlapBeats) - x) <= 8) cursor = 'ew-resize'
      else if (z?.kind === 'half') {
        const pts = P.draft.spec[z.side][st.lane] ?? []
        const onPoint = G.overlapBeats > 0 && hitPoint(pts, x, y, (b, v) => [G.xOf(b), G.yOf(z.side, st.lane, v)], 9) >= 0
        if (onPoint) cursor = 'grab'
        else if (G.overlapBeats > 0 && addCandidate(G, z.side, x, y, e.altKey)) cursor = 'crosshair'
        else if (!(z.side === 'out' && P.draft.choice.preset === 'none')) cursor = 'ew-resize'
      }
      canvas.style.cursor = cursor
      return
    }
    const beatsPerPx = (G.b1 - G.b0) / G.plotW
    if (d.kind === 'point') {
      const raw = G.beatOf(x)
      const beat = e.altKey ? raw : snapBeat(raw, st.snap, P.bpb)
      const r = movePoint(P.draft, d.side, d.lane, d.index, beat, G.valueOf(d.side, d.lane, y), P.bpb)
      d.index = r.index
      d.moved = true
      put(r.draft, false)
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
      put(d.side === 'out' ? withOutShift(d.before, outShiftBeats(c, P.bpb) - beats) : withInOffset(d.before, (c.inOffsetBeats ?? 0) - beats), false)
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
    put(withOutShift(resized, outShiftBeats(before.choice, P.bpb) + delta), false)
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

/** 枠線つきの小さな札（中央の種類・選んだ点の説明） */
function chip(g: CanvasRenderingContext2D, text: string, x: number, y: number, align: 'left' | 'center' | 'right'): void {
  g.font = '11px "IBM Plex Mono", monospace'
  const w = Math.ceil(g.measureText(text).width) + 16
  const left = Math.round(align === 'center' ? x - w / 2 : align === 'right' ? x - w : x)
  const top = Math.round(y - 9)
  g.fillStyle = '#f5f5f2'
  g.fillRect(left, top, w, 18)
  g.strokeStyle = '#111111'
  g.lineWidth = 1
  g.strokeRect(left + 0.5, top + 0.5, w - 1, 17)
  g.fillStyle = '#111111'
  g.fillText(text, left + 8, top + 9.5)
}

/** 「A ▸ OUT …」の文字（印だけデッキの色） */
function deckLabel(g: CanvasRenderingContext2D, mark: string, color: string, text: string, x: number, y: number): void {
  g.font = '600 11px "IBM Plex Mono", monospace'
  g.fillStyle = color
  g.fillText(mark, x, y)
  const w = g.measureText(mark).width
  g.font = '11px "IBM Plex Mono", monospace'
  g.fillStyle = '#111111'
  g.fillText(text, x + w + 8, y)
}

/** 波形：拍 b の位置に、曲の中の secAt(b) 秒のあたりの音を描く（拍で並べるので、テンポが違っても拍がそろう） */
function drawWave(
  g: CanvasRenderingContext2D,
  G: { w: number; beatOf: (x: number) => number; overlapBeats: number },
  side: Side,
  wave: WaveformData | null,
  durSec: number,
  secAt: (beat: number) => number,
): void {
  const y0 = halfTop(side)
  const mid = y0 + HALF_H / 2
  const amp = HALF_H / 2 - 6
  if (!wave) {
    g.fillStyle = '#9a9a96'
    g.fillText('LOADING…', PAD_X + 8, mid)
    return
  }
  const colors = side === 'out' ? DECK_COLORS.A : DECK_COLORS.B
  const bins = wave.bins
  for (let x = PAD_X; x < G.w - PAD_X; x++) {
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
    g.globalAlpha = live ? 1 : 0.25
    g.fillStyle = colors.outer
    g.fillRect(x, mid - o * amp, 1, o * amp * 2)
    g.fillStyle = colors.mid
    g.fillRect(x, mid - m * amp, 1, m * amp * 2)
    g.fillStyle = colors.core
    g.fillRect(x, mid - c * amp, 1, c * amp * 2)
  }
  g.globalAlpha = 1
}

/** 再生位置（つなぎの拍位置）。この2曲のどちらも鳴っていなければ null */
function playhead(P: { from: Track; to: Track; outGrid: BeatGrid | null; inGrid: BeatGrid | null; layout: MixLayout; outTempo: number; inTempo: number }): number | null {
  for (const id of ['A', 'B'] as const) {
    const d = player.decks[id]
    if (d.trackId === P.from.id && d.isRunning) {
      // 鳴っている音の速さが違っても（TRACKS から鳴らした等）、元の曲の位置を経てこの画面の時刻に直す
      const pos = player.getSourcePosition(id) / P.outTempo
      if (P.outGrid && P.layout.outBeat0 !== null) return beatAtMs(P.outGrid, pos * 1000) - P.layout.outBeat0
      return (pos - P.layout.startSec) / P.layout.secPerBeat
    }
  }
  for (const id of ['A', 'B'] as const) {
    const d = player.decks[id]
    if (d.trackId === P.to.id && d.isRunning) {
      const pos = player.getSourcePosition(id) / P.inTempo
      if (P.inGrid && P.layout.inBeat0 !== null) return beatAtMs(P.inGrid, pos * 1000) - P.layout.inBeat0
      return (pos - P.layout.inStartSec) / P.layout.secPerBeat
    }
  }
  return null
}

