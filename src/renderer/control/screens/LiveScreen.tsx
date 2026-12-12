import { useEffect, useState } from 'react'
import type { DeckId } from '../../audio/Deck'
import { camelot } from '@shared/beatDetect'
import { BeatPanel, formatBpm } from '../components/BeatPanel'
import { DotMeters } from '../components/DotMeters'
import { toggleBeatLock } from '../state/beatEdit'
import { trackGrid } from '../state/player'
import { NextMixPanel } from '../components/NextMix'
import { Frame, Panel } from '../components/Frame'
import { ShaderPreview } from '../components/ShaderPreview'
import { useShaders } from '../state/shaders'
import { REASON_LABEL, toggleAutoVj, useAutoVj } from '../state/autoVj'
import { DECK_COLORS, Waveform } from '../components/Waveform'
import { useLibrary } from '../state/library'
import { player, playOrResume, toggleShuffle, usePlayer } from '../state/player'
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
        </Frame>
        <OutputBar onOpenShaders={onOpenShaders} />

        <DeckRow deck={state.activeDeck} trackId={state.currentTrackId} role="ON AIR" seekable />
        <DeckRow deck={other} trackId={state.nextTrackId} role="NEXT" />

        <Transport />
      </div>

      <aside className="live__side">
        <BeatPanel />
        <NextMixPanel />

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
        </div>
        <AutoVjLine />
      </aside>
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

/** オートVJの状態（切り替えてからの小節数・最後の理由・盛り上がり） */
function AutoVjLine() {
  const on = useLibrary((s) => s.settings.autoVj)
  const interval = useLibrary((s) => s.settings.autoVjIntervalBars)
  const st = useAutoVj()
  if (!on) return null
  return (
    <div className="autovj-line mono small">
      <span>BAR {st.barsSince}/{interval}</span>
      <span>{st.lastReason ? REASON_LABEL[st.lastReason] : '—'}</span>
      <span>ENERGY {st.energy.toFixed(2)}</span>
    </div>
  )
}

/** プレビューの下：出力中のシェーダーと出力ウィンドウの操作 */
function OutputBar({ onOpenShaders }: { onOpenShaders: () => void }) {
  const current = useShaders((s) => s.list.find((x) => x.id === s.currentId))
  const error = useShaders((s) => (s.currentId ? s.errors[s.currentId] : undefined))
  const output = useShaders((s) => s.output)
  const stats = useShaders((s) => s.stats)
  const step = useShaders((s) => s.step)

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
      </button>
      <span className="mono small dim outbar__stats">
        {output.open
          ? `${output.fullscreen ? 'FULLSCREEN' : 'WINDOW'}${stats ? ` · ${stats.width}×${stats.height} · ${stats.fps} FPS` : ''}`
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
          <div className="ellipsis deck__name">{track?.title ?? '—'}</div>
          <div className="ellipsis deck__artist">{track?.artist || ' '}</div>
        </div>
        <dl className="deck__meta">
          <div>
            <dt className="label">BPM</dt>
            <dd className="mono" title={track?.bpmSource ? `出どころ：${track.bpmSource}` : undefined}>
              {track?.bpm ? formatBpm(track.bpm) : '—'}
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
  const { status, shuffle, repeat, playlistId } = usePlayer()
  const volume = useLibrary((s) => s.settings.masterVolume)
  const updateSettings = useLibrary((s) => s.updateSettings)
  const playing = status === 'playing'

  return (
    <div className="transport">
      <div className="btn-group">
        <button className="btn" onClick={() => void player.previous()} title="前の曲（3秒以上進んでいれば頭へ）">
          ◀◀ PREV
        </button>
        <button className={`btn btn--play ${playing ? 'is-on' : ''}`} onClick={playOrResume}>
          {playing ? '❚❚ PAUSE' : '▶ PLAY'}
        </button>
        <button className="btn" onClick={() => player.stop()} disabled={status === 'stopped'}>
          ■ STOP
        </button>
        <button className="btn" onClick={() => void player.next()} disabled={!playlistId}>
          NEXT ▶▶
        </button>
      </div>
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
