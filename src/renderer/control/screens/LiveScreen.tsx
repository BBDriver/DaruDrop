import { openTimeline } from '../state/timelineEdit'
import { setActiveVjSet } from '../state/vjSets'
import { useEffect, useMemo, useState } from 'react'
import { FxPads } from '../components/FxPads'
import { cueLayer } from '../state/layers'
import { outputLayers } from '../state/outputBridge'
import type { DeckId } from '../../audio/Deck'
import { camelot } from '@shared/beatDetect'
import { BeatPanel, formatBpm } from '../components/BeatPanel'
import { DotMeters } from '../components/DotMeters'
import { toggleBeatLock } from '../state/beatEdit'
import { trackGrid } from '../state/player'
import { NextMixStrip } from '../components/NextMix'
import { Frame, Panel } from '../components/Frame'
import { ShaderPreview } from '../components/ShaderPreview'
import { useShaders } from '../state/shaders'
import { REASON_LABEL, toggleAutoVj, toggleHold, useAutoVj, useVjCandidates } from '../state/autoVj'
import { barsUntilInterval } from '@shared/autoVj'
import { DECK_COLORS, Waveform } from '../components/Waveform'
import { useLibrary } from '../state/library'
import { player, toggleShuffle, usePlayer } from '../state/player'
import { TransportButtons } from '../components/TransportBar'
import { RecButton } from '../components/RecButton'
import { formatMs, formatTime } from '../util/format'

export function LiveScreen({
  onOpenLibrary,
  onOpenShaders,
}: {
  onOpenLibrary: () => void
  onOpenShaders: () => void
}) {
  const state = usePlayer()
  const tracks = useLibrary((s) => s.tracks)
  const playlists = useLibrary((s) => s.playlists)
  const playlist = playlists.find((p) => p.id === state.playlistId)
  const other: DeckId = state.activeDeck === 'A' ? 'B' : 'A'

  return (
    <div className="live">
      <div className="live__main">
        <Frame className="preview">
          <ShaderPreview />
          <PreviewMarks />
        </Frame>
        <OutputBar onOpenShaders={onOpenShaders} />

        <DeckRow deck={state.activeDeck} trackId={state.currentTrackId} role="ON AIR" seekable />
        <DeckRow deck={other} trackId={state.nextTrackId} role="NEXT" />
        <NextMixStrip />

        <Transport />
      </div>

      <aside className="live__side">
        <BeatPanel />

        <Panel label="METER">
          <DotMeters />
        </Panel>

        <Panel
          label="QUEUE"
          right={<span className="mono small">{playlist ? playlist.name : '—'}</span>}
          className="queue-panel"
        >
          {!playlist ? (
            <div className="empty small">
              <p>再生中のプレイリストはありません。</p>
              <button className="btn" onClick={onOpenLibrary}>
                OPEN LIBRARY
              </button>
            </div>
          ) : (
            <ol className="queue">
              {state.upcoming.map((id, i) => {
                const t = tracks[id]
                const failed = state.failedTrackIds.includes(id)
                return (
                  <li
                    key={id}
                    className={`queue__item ${failed ? 'is-failed' : ''}`}
                    onDoubleClick={() => void player.jumpTo(id)}
                    title="ダブルクリックでこの曲へ"
                  >
                    <span className="mono queue__no">{String(i + 1).padStart(2, '0')}</span>
                    <span className="ellipsis">{t?.title ?? id}</span>
                    <span className="mono small">{failed ? 'SKIP' : formatMs(t?.durationMs ?? 0)}</span>
                  </li>
                )
              })}
              {state.upcoming.length === 0 && (
                <li className="queue__item queue__end mono small">
                  {state.repeat ? '↻ 先頭へ戻ります' : 'END OF PLAYLIST'}
                </li>
              )}
            </ol>
          )}
        </Panel>

        <div className="btn-row">
          <BeatLockButton />
          <AutoVjButton />
          <HoldButton />
        </div>
        <AutoVjLine />
        <LiveFx />
      </aside>
    </div>
  )
}

/** 仕上げのパッドと、「手で」出す文字のレイヤーのボタン（V-5・L-2） */
function LiveFx() {
  // 出力に今出ているレイヤー（シーンか既定の重ね）。配列は毎回作り直すと描き直しが止まらないので、元になる値を選んでから計算する
  useLibrary((s) => s.settings.layers)
  useLibrary((s) => s.settings.scenes)
  useShaders((s) => s.currentId)
  const manual = outputLayers().filter((l) => l.kind === 'text' && l.show === 'manual' && l.visible)
  return (
    <div className="live-fx">
      <FxPads />
      {manual.length > 0 && (
        <div className="btn-row live-fx__cues">
          {manual.map((l) => (
            <button key={l.id} className="btn btn--small ellipsis" onClick={() => cueLayer(l.id)} title={`「${l.name}」を今出す`}>
              ▶ {l.name}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function BeatLockButton() {
  const lock = useLibrary((s) => s.settings.beatLock)
  return (
    <button
      className={`btn btn--wide ${lock ? 'is-on' : ''}`}
      onClick={toggleBeatLock}
      title="ビートロック（L）：鳴っている曲の拍を固定し、シェーダーの切り替えを小節の頭に合わせる"
    >
      BEAT LOCK
    </button>
  )
}

function AutoVjButton() {
  const on = useLibrary((s) => s.settings.autoVj)
  return (
    <button
      className={`btn btn--wide ${on ? 'is-on' : ''}`}
      onClick={toggleAutoVj}
      title="オートVJ（A）：盛り上がり・拍・つなぎ目に合わせて、小節の頭でシェーダーを切り替える"
    >
      AUTO VJ
    </button>
  )
}

function HoldButton() {
  const on = useLibrary((s) => s.settings.autoVj)
  const hold = useAutoVj((s) => s.hold)
  return (
    <button
      className={`btn ${hold ? 'is-on' : ''}`}
      onClick={toggleHold}
      disabled={!on}
      title="HOLD（H）：今のシェーダーのまま、オートVJに切り替えさせない（つなぎでも）。静かな区間の色・速さの変化は続ける"
    >
      HOLD
    </button>
  )
}

/** オートVJの状態（切り替えてからの小節数・最後の理由・盛り上がり） */
function AutoVjLine() {
  const on = useLibrary((s) => s.settings.autoVj)
  const interval = useLibrary((s) => s.settings.autoVjIntervalBars)
  const st = useAutoVj()
  if (!on) return null
  return (
    <div className="autovj-line mono small">
      <span>{st.hold ? 'HOLD' : `BAR ${st.barsSince}/${interval}`}</span>
      <span>{st.lastReason ? REASON_LABEL[st.lastReason] : '—'}</span>
      <span>ENERGY {st.energy.toFixed(2)}</span>
      <VjLogButton />
      {st.timeline && <TimelineNow seg={st.timeline} />}
      {st.rule && (
        <span className="autovj-rule ellipsis" title={st.rule.fallback ? '指定に合うシェーダーが無いので、全部から選んでいます' : undefined}>
          {st.rule.from === 'track' ? '曲' : 'リスト'}：{st.rule.text}
          {st.rule.fallback ? '（候補なし：全体から選択）' : ''}
        </span>
      )}
    </div>
  )
}

/** 使うセット（A-6）。セットが無ければ出さない */
function SetPicker() {
  const sets = useLibrary((s) => s.settings.vjSets)
  const active = useLibrary((s) => s.settings.vjSetActive)
  if (sets.length === 0) return <p className="small dim">セットは SHADERS で作れます。</p>
  return (
    <select className="mixselect autovj-set" value={active ?? ''} onChange={(e) => setActiveVjSet(e.target.value || null)} aria-label="オートVJが選ぶセット" title="オートVJが選ぶシェーダーのセット（SHADERS で作る）">
      <option value="">SET: ALL</option>
      {sets.map((s) => (
        <option key={s.id} value={s.id}>
          SET: {s.name}
        </option>
      ))}
    </select>
  )
}

/** 切り替えの記録（A-4）とセットの切り替え（A-6）：開くと上に重ねて出す（LIVE の高さを変えない） */
function VjLogButton() {
  const [open, setOpen] = useState(false)
  const log = useAutoVj((s) => s.log)
  const setName = useLibrary((s) => s.settings.vjSets.find((x) => x.id === s.settings.vjSetActive)?.name ?? null)
  const names = useShaders((s) => s.list)
  const nameOf = (id: string): string => names.find((x) => x.id === id)?.name ?? id
  const counts = useMemo(() => {
    const m = new Map<string, number>()
    for (const e of log) m.set(e.id, (m.get(e.id) ?? 0) + 1)
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)
  }, [log])
  return (
    <span className="vjlog">
      <button className={`btn btn--small vjlog__btn ${open ? 'is-on' : ''}`} onClick={() => setOpen((v) => !v)} title={`オートVJの切り替えの記録とセット${setName ? `（今のセット：${setName}）` : ''}`}>
        {setName ? 'SET·LOG' : 'LOG'}
      </button>
      {open && (
        <div className="vjlog__pop" role="dialog" aria-label="切り替えの記録">
          <div className="vjlog__head">
            <span className="label">SWITCH LOG · {log.length}</span>
            <button className="icon-btn" onClick={() => setOpen(false)} aria-label="閉じる">
              ✕
            </button>
          </div>
          <div className="vjlog__set">
            <span className="label">SET</span>
            <SetPicker />
          </div>
          {log.length === 0 ? (
            <p className="small dim">まだ切り替えていません。</p>
          ) : (
            <>
              <div className="vjlog__counts small">
                {counts.map(([id, n]) => (
                  <span key={id} className="ellipsis">
                    {nameOf(id)} <span className="mono dim">×{n}</span>
                  </span>
                ))}
              </div>
              <ol className="vjlog__list mono small">
                {log.slice(0, 50).map((e, i) => (
                  <li key={`${e.at}-${i}`}>
                    <span className="dim">{new Date(e.at).toLocaleTimeString('ja-JP')}</span>
                    <span className="ellipsis">{nameOf(e.id)}</span>
                    <span className="dim">{REASON_LABEL[e.reason]}</span>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      )}
    </span>
  )
}

/** 次の小節がタイムラインの区間なら、その名前と範囲 */
function TimelineNow({ seg }: { seg: { target: string; start: number; bars: number } }) {
  const name = useShaders((s) => s.list.find((x) => x.id === seg.target)?.name ?? seg.target)
  return (
    <span className="autovj-rule ellipsis">
      TL：{name} · BAR {seg.start + 1}–{seg.start + seg.bars}
    </span>
  )
}

/** プレビューの下：出力中のシェーダーと出力ウィンドウの操作 */
function OutputBar({ onOpenShaders }: { onOpenShaders: () => void }) {
  const current = useShaders((s) => s.list.find((x) => x.id === s.currentId))
  const error = useShaders((s) => (s.currentId ? s.errors[s.currentId] : undefined))
  const output = useShaders((s) => s.output)
  const stats = useShaders((s) => s.stats)
  const step = useShaders((s) => s.step)
  const autoVj = useLibrary((s) => s.settings.autoVj)
  const cand = useVjCandidates()

  return (
    <div className="outbar">
      <div className="btn-group">
        <button className="btn" onClick={() => step(-1)} title="前のシェーダー（←）">
          ◀
        </button>
        <button className="btn" onClick={() => step(1)} title="次のシェーダー（→）">
          ▶
        </button>
      </div>
      <button className="outbar__shader" onClick={onOpenShaders} title="SHADERS を開く">
        <span className="label">SHADER</span>
        <span className="ellipsis">{current?.name ?? '—'}</span>
        {error && <span className="tag tag--error">ERROR</span>}
        {autoVj && (
          <span className="mono small dim outbar__cand" title={`今の盛り上がり ${cand.energy.toFixed(2)} で、オートVJが次に選ぶ候補の数`}>
            候補 {cand.ids.size}
          </span>
        )}
      </button>
      <span className="mono small dim outbar__stats">
        {output.open
          ? `${output.fullscreen ? 'FULLSCREEN' : 'WINDOW'}${stats ? ` · ${stats.width}×${stats.height}${stats.scale < 1 ? ` (×${stats.scale}${stats.auto ? ' AUTO' : ''})` : ''} · ${stats.fps} FPS` : ''}`
          : 'OUTPUT CLOSED'}
      </span>
      <div className="btn-group">
        <button
          className={`btn ${output.open ? 'is-on' : ''}`}
          onClick={() => void (output.open ? window.daru.output.close() : window.daru.output.connect())}
        >
          OUTPUT
        </button>
        <button
          className={`btn ${output.fullscreen ? 'is-on' : ''}`}
          onClick={() => void window.daru.output.setFullscreen()}
          title="出力画面の全画面切り替え（F）"
        >
          FULLSCREEN
        </button>
      </div>
    </div>
  )
}

function DeckRow({
  deck,
  trackId,
  role,
  seekable = false,
}: {
  deck: DeckId
  trackId: string | null
  role: 'ON AIR' | 'NEXT'
  seekable?: boolean
}) {
  const track = useLibrary((s) => (trackId ? s.tracks[trackId] : undefined))
  const status = usePlayer((s) => s.status)
  const onDeck = usePlayer((s) => s.deckTracks[deck] === trackId && trackId !== null)
  const pos = usePosition(deck, onDeck)
  const active = role === 'ON AIR'
  const mixing = usePlayer((s) => !!s.mix && s.mix.toId === trackId && !active)
  // ビートマッチングで入る曲：抜ける曲の BPM に合わせた後の BPM も出す
  const matchTempo = usePlayer((s) =>
    s.mix && s.mix.toId === trackId && !active && (s.mix.beatMatch.state === 'pending' || s.mix.beatMatch.state === 'ready') ? s.mix.beatMatch.tempo : 1,
  )
  const grid = trackGrid(track)
  const sig = grid ? grid.sections.map((x) => `${x.beatsPerBar}/4`).filter((v, i, a) => a.indexOf(v) === i).join('·') : '—'
  const key = track?.key ?? track?.detectedKey ?? null

  return (
    <section className={`deck deck--${deck.toLowerCase()} ${active ? 'is-active' : ''}`}>
      <div className="deck__head">
        <span className={`deck__id deck__id--${deck.toLowerCase()}`}>{deck}</span>
        <span className="label deck__role">
          {active && status === 'loading' ? 'LOADING' : active && status === 'paused' ? 'PAUSED' : mixing ? 'MIX IN' : role}
        </span>
        <div className="deck__title">
          <div className="ellipsis deck__name">
            {track?.title ?? '—'}
            {track && (
              <button className={`tlmark mono ${track.timeline?.length ? 'is-on' : ''}`} onClick={() => openTimeline(track.id)} title="この曲のタイムラインを開く">
                TL
              </button>
            )}
          </div>
          <div className="ellipsis deck__artist">{track?.artist || ' '}</div>
        </div>
        <dl className="deck__meta">
          <div>
            <dt className="label">BPM</dt>
            <dd className="mono" title={track?.bpmSource ? `出どころ：${track.bpmSource}` : undefined}>
              {track?.bpm ? <PlayingBpm trackId={track.id} bpm={track.bpm} matchTempo={matchTempo} /> : '—'}
              {grid && grid.sections.length > 1 && <span className="dim">*</span>}
            </dd>
          </div>
          <div>
            <dt className="label">KEY</dt>
            <dd className={`mono ${track?.key ? '' : 'dim'}`} title={track?.key ? '手入力' : '自動判定の候補'}>
              {key ? `${key} ${camelot(key) ?? ''}` : '—'}
            </dd>
          </div>
          <div>
            <dt className="label">SIG</dt>
            <dd className="mono">{sig}</dd>
          </div>
          <div className="deck__time">
            <dt className="label">TIME</dt>
            <dd className="mono">
              {onDeck ? formatTime(pos.position) : '0:00'}
              <span className="dim"> / {onDeck ? formatTime(pos.duration) : formatMs(track?.durationMs ?? 0)}</span>
            </dd>
          </div>
        </dl>
      </div>
      <Frame className="deck__wave">
        <Waveform
          colors={DECK_COLORS[deck]}
          getWaveform={() => player.getWaveform(trackId)}
          getPosition={() =>
            onDeck ? player.getDeckPosition(deck) : { position: 0, duration: 0 }
          }
          onSeek={seekable && onDeck ? (sec) => player.seek(sec) : undefined}
        />
      </Frame>
    </section>
  )
}

/** 表示用の再生位置（4回/秒で更新。波形の線は Waveform 側で毎フレーム描く） */
function usePosition(deck: DeckId, enabled: boolean): { position: number; duration: number } {
  const [pos, setPos] = useState({ position: 0, duration: 0 })
  useEffect(() => {
    if (!enabled) {
      setPos({ position: 0, duration: 0 })
      return
    }
    const update = (): void => setPos(player.getDeckPosition(deck))
    update()
    const t = window.setInterval(update, 250)
    return () => window.clearInterval(t)
  }, [deck, enabled])
  return pos
}

function Transport() {
  const { shuffle, repeat, playlistId } = usePlayer()
  const volume = useLibrary((s) => s.settings.masterVolume)
  const updateSettings = useLibrary((s) => s.updateSettings)

  return (
    <div className="transport">
      <TransportButtons />
      <div className="btn-group">
        <button className={`btn ${shuffle ? 'is-on' : ''}`} onClick={toggleShuffle} disabled={!playlistId}>
          SHUFFLE
        </button>
        <button
          className={`btn ${repeat ? 'is-on' : ''}`}
          onClick={() => updateSettings({ repeat: !repeat })}
        >
          REPEAT
        </button>
      </div>
      <ResumeHint />
      <RecButton />
      <label className="volume">
        <span className="label">VOL</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          onChange={(e) => updateSettings({ masterVolume: Number(e.target.value) })}
        />
        <span className="mono small volume__val">{Math.round(volume * 100)}</span>
      </label>
    </div>
  )
}

/** 続きから（F-2）：起動したときに用意した曲と位置 */
function ResumeHint() {
  const cued = usePlayer((s) => s.cued)
  const t = useLibrary((s) => (cued ? s.tracks[cued.trackId] : undefined))
  if (!cued || !t) return null
  const sec = cued.at * player.tempoOf(cued.trackId)
  return (
    <span className="mono small resume-hint ellipsis" title="前に止めた所から ▶ PLAY で続きを鳴らす">
      続きから · {t.title} {formatTime(sec)}
    </span>
  )
}

/** デッキの BPM。プレイリストで BPM を変えて鳴らしている曲は、鳴らしている BPM をオレンジで出す */
function PlayingBpm({ trackId, bpm, matchTempo = 1 }: { trackId: string; bpm: number; matchTempo?: number }) {
  // 速さは曲を載せたときに決まるので、デッキの曲が変わるたびに読み直せば足りる
  usePlayer((s) => s.deckTracks)
  const tempo = player.tempoOf(trackId)
  const changed = Math.abs(tempo - 1) > 1e-6
  const base = changed ? (
    <span className="bpm-changed" title={`元の BPM ${formatBpm(bpm)} を、このプレイリストでは ${formatBpm(bpm * tempo)} で鳴らしている`}>
      {formatBpm(bpm * tempo)}
    </span>
  ) : (
    <>{formatBpm(bpm)}</>
  )
  if (Math.abs(matchTempo - 1) < 0.0005) return base
  return (
    <span title="ビートマッチング：つなぎのあいだ、前の曲の BPM に合わせて鳴らす">
      {base}→{formatBpm(bpm * tempo * matchTempo)}
    </span>
  )
}

/** プレビューの四隅：出力の状態・シェーダー・オートVJ・切り替えの予定 */
function PreviewMarks() {
  const output = useShaders((s) => s.output)
  const stats = useShaders((s) => s.stats)
  const current = useShaders((s) => s.list.find((x) => x.id === s.currentId)?.name ?? null)
  const pending = useShaders((s) => (s.pendingId ? (s.list.find((x) => x.id === s.pendingId)?.name ?? null) : null))
  const autoVj = useLibrary((s) => s.settings.autoVj)
  const interval = useLibrary((s) => s.settings.autoVjIntervalBars)
  const vj = useAutoVj()
  const out = output.open ? `OUTPUT → ${output.fullscreen ? 'FULLSCREEN' : 'WINDOW'}${stats ? ` · ${stats.width}×${stats.height}` : ''}` : 'OUTPUT CLOSED'
  const left = barsUntilInterval(vj.barsSince, interval, vj.nextBar)
  return (
    <>
      <span className="preview__mark preview__mark--tl">{out}</span>
      <span className="preview__mark preview__mark--tr">{current ?? '—'}</span>
      <span className="preview__mark preview__mark--bl">{autoVj ? (vj.hold ? 'AUTO VJ · HOLD' : vj.timeline ? 'TIMELINE' : vj.rule?.fixed ? 'AUTO VJ · 曲の指定で固定' : `AUTO VJ · 次の切り替え ≤ ${left} BAR${left === 1 ? '' : 'S'}`) : 'MANUAL'}</span>
      {pending && <span className="preview__mark preview__mark--br">NEXT BAR → {pending}</span>}
    </>
  )
}
