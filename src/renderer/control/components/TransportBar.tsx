// 再生の操作（PREV / PLAY・PAUSE / STOP / NEXT）。LIVE で使う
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

