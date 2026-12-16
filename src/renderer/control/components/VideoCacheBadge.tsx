// 動画の「VJ 用に作り直す」進み具合（準備中 xx%・準備済み・使えない形式）
import { isMp4Like } from '@shared/videoCache'
import { useVideoCache } from '../state/videoCache'

export function VideoCacheBadge({ file, long = false }: { file: string; long?: boolean }) {
  const p = useVideoCache((s) => s.progress[file])
  if (!file) return null
  if (!isMp4Like(file)) return <span className="mono small dim" title="MP4・MOV でない動画は作り直せないので、そのまま流します（途切れることがあります）">{long ? 'MP4 を勧めます' : 'MP4推奨'}</span>
  if (!p) return null
  switch (p.state) {
    case 'ready':
      return <span className="mono small dim" title="VJ 用に作り直してあります（途切れずに流れます）">{long ? 'VJ用 準備済み' : 'READY'}</span>
    case 'queued':
      return <span className="mono small dim" title="VJ 用に作り直す順番待ち。それまでは元のファイルのまま流します">{long ? 'VJ用 順番待ち' : 'WAIT'}</span>
    case 'working':
      return <span className="mono small" title="VJ 用に作り直しています。それまでは元のファイルのまま流します">{long ? `VJ用に準備中 ${Math.round(p.progress * 100)}%` : `${Math.round(p.progress * 100)}%`}</span>
    case 'unsupported':
    case 'failed':
      return <span className="mono small tr-warn" title={p.message ?? '作り直せませんでした。元のファイルのまま流します'}>{long ? '作り直せません' : 'NG'}</span>
  }
}
