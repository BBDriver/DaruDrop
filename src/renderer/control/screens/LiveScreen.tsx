import { useEffect, useState } from 'react'
import type { DeckId } from '../../audio/Deck'
import { Frame, Panel } from '../components/Frame'
import { DECK_COLORS, Waveform } from '../components/Waveform'
import { useLibrary } from '../state/library'
import { player, playOrResume, toggleShuffle, usePlayer } from '../state/player'
import { formatMs, formatTime } from '../util/format'

export function LiveScreen({ onOpenLibrary }: { onOpenLibrary: () => void }) {
  const state = usePlayer()
  const tracks = useLibrary((s) => s.tracks)
  const playlists = useLibrary((s) => s.playlists)
  const playlist = playlists.find((p) => p.id === state.playlistId)
  const other: DeckId = state.activeDeck === 'A' ? 'B' : 'A'

  return (
    <div className="live">
      <div className="live__main">
        <Frame className="preview">
          <div className="preview__inner">
            <span className="label">OUTPUT PREVIEW</span>
            <span className="preview__note">シェーダー出力はステップ2で表示します</span>
          </div>
        </Frame>

        <DeckRow deck={state.activeDeck} trackId={state.currentTrackId} role="ON AIR" seekable />
        <DeckRow deck={other} trackId={state.nextTrackId} role="NEXT" />

        <Transport />
      </div>

      <aside className="live__side">
        <Panel label="NEXT MIX" right={<span className="tag">STEP 3</span>}>
          <div className="nextmix">
            <div className="nextmix__row">
              <span className="label">TYPE</span>
              <span className="mono">GAPLESS</span>
              <span className="label">LEN</span>
              <span className="mono">0 BAR</span>
            </div>
            <div className="cells">
              {Array.from({ length: 16 }, (_, i) => (
                <span key={i} className="cell" />
              ))}
            </div>
            <div className="btn-row">
              <button className="btn" disabled>
                EDIT
              </button>
              <button className="btn" disabled>
                MIX NOW
              </button>
            </div>
          </div>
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
          <button className="btn btn--wide" disabled title="ステップ4で使えるようになります">
            BEAT LOCK
          </button>
          <button className="btn btn--wide" disabled title="ステップ6で使えるようになります">
            AUTO VJ
          </button>
        </div>
      </aside>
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

  return (
    <section className={`deck deck--${deck.toLowerCase()} ${active ? 'is-active' : ''}`}>
      <div className="deck__head">
        <span className={`deck__id deck__id--${deck.toLowerCase()}`}>{deck}</span>
        <span className="label deck__role">
          {active && status === 'loading' ? 'LOADING' : active && status === 'paused' ? 'PAUSED' : role}
        </span>
        <div className="deck__title">
          <div className="ellipsis deck__name">{track?.title ?? '—'}</div>
          <div className="ellipsis deck__artist">{track?.artist || ' '}</div>
        </div>
        <dl className="deck__meta">
          <div>
            <dt className="label">BPM</dt>
            <dd className="mono">{track?.bpm ?? '—'}</dd>
          </div>
          <div>
            <dt className="label">KEY</dt>
            <dd className="mono">{track?.key ?? '—'}</dd>
          </div>
          <div>
            <dt className="label">SIG</dt>
            <dd className="mono">4/4</dd>
          </div>
          <div className="deck__time">
            <dt className="label">TIME</dt>
            <dd className="mono">
              {active && onDeck ? formatTime(pos.position) : '0:00'}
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
