// 再生の操作（PREV / PLAY・PAUSE / STOP / NEXT）。LIVE・TRACKS・TRANSITION で同じ player を動かす
import { useLibrary } from '../state/library'
import { player, playOrResume, usePlayer } from '../state/player'

export function TransportButtons({ small = false }: { small?: boolean }) {
  const status = usePlayer((s) => s.status)
  const playlistId = usePlayer((s) => s.playlistId)
  const playing = status === 'playing'
  const cls = small ? 'btn btn--small' : 'btn'
  return (
    <div className="btn-group">
      <button className={cls} onClick={() => void player.previous()} title="前の曲（3秒以上進んでいれば頭へ）">
        ◀◀ PREV
      </button>
      <button className={`${cls} btn--play ${playing ? 'is-on' : ''}`} onClick={playOrResume}>
        {playing ? '❚❚ PAUSE' : '▶ PLAY'}
      </button>
      <button className={cls} onClick={() => player.stop()} disabled={status === 'stopped'}>
        ■ STOP
      </button>
      <button className={cls} onClick={() => void player.next()} disabled={!playlistId}>
        NEXT ▶▶
      </button>
    </div>
  )
}

/** 画面の上に置く細い帯：再生の操作と、いま鳴っている曲 */
export function TransportBar() {
  const status = usePlayer((s) => s.status)
  const currentId = usePlayer((s) => s.currentTrackId)
  const track = useLibrary((s) => (currentId ? s.tracks[currentId] : undefined))
  return (
    <div className="transport-bar">
      <TransportButtons small />
      <span className="transport-bar__now mono small">
        <span className="label">{status === 'playing' ? 'NOW' : status === 'paused' ? 'PAUSED' : 'STOPPED'}</span>
        <span className="ellipsis">{status === 'stopped' ? '' : (track?.title ?? '')}</span>
      </span>
    </div>
  )
}
