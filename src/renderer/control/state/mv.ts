// 曲の MV：両デッキで鳴っている曲の MV と、聞こえている位置（出力・プレビューのレイヤーに渡す）
import { NO_MV, type MvDeck, type MvState } from '@shared/mv'
import { wallMs } from '@shared/beatClock'
import { useLibrary } from './library'
import { player } from './player'

export function currentMv(): MvState {
  const tracks = useLibrary.getState().tracks
  const decks: MvDeck[] = []
  for (const s of player.mvSnapshot()) {
    const mv = s.trackId ? tracks[s.trackId]?.mv : null
    if (!mv) continue
    decks.push({ deck: s.deck, file: mv.file, offsetMs: mv.offsetMs, pos: s.pos, rate: s.rate, running: s.running, weight: s.weight })
  }
  return decks.length ? { decks, atMs: wallMs() } : NO_MV
}
