import { camelot } from '@shared/beatDetect'
import type { Track } from '@shared/types'
import { useLibrary } from '../state/library'
import { usePlayer } from '../state/player'
import { useTransitionEdit } from '../state/transitionEdit'

export const SCREENS = ['LIVE', 'LIBRARY', 'TRACKS', 'TRANSITION', 'SHADERS', 'SETTINGS'] as const
export type Screen = (typeof SCREENS)[number]
/** 上のタブに出す画面。TRANSITION はプレイリストの曲と曲のあいだ（LIVE の EDIT）から開く */
export const NAV_SCREENS = SCREENS.filter((s) => s !== 'TRANSITION')

/** 左に枠囲みのロゴ、中央に仕様書風の3行、右に画面リンク */
export function Header({ screen, onScreen }: { screen: Screen; onScreen: (s: Screen) => void }) {
  const tracks = useLibrary((s) => s.tracks)
  const playlists = useLibrary((s) => s.playlists)
  const importProgress = useLibrary((s) => s.importProgress)
  const { status, currentTrackId, activeDeck } = usePlayer()
  const current = currentTrackId ? tracks[currentTrackId] : null
  /** TRANSITION を開いているあいだは、開いた画面のタブを光らせる */
  const transitionHome = useTransitionEdit((s) => s.returnTo)
  // 選ぶ値は1つずつ（まとめて新しいオブジェクトを返すと、毎回変わったとみなされて描き直しが止まらない）
  const edit = {
    fromId: useTransitionEdit((s) => s.fromId),
    toId: useTransitionEdit((s) => s.toId),
    playlistId: useTransitionEdit((s) => s.playlistId),
  }

  const deckLine =
    status === 'stopped' || !current
      ? 'Deck: idle'
      : `Deck: ${activeDeck} ${status === 'paused' ? '❚❚' : status === 'loading' ? '…' : '▶'} ${current.title}`
  const libLine = importProgress
    ? `Library: importing ${importProgress.done}/${importProgress.total}`
    : `Library: ${Object.keys(tracks).length} tracks / ${playlists.length} playlists`

  return (
    <header className="app-header">
      <div className="app-header__logo">
        <span className="app-header__name">DaruDrop</span>
        <span className="app-header__ver">0.1</span>
      </div>
      {screen === 'TRANSITION' && edit.fromId && edit.toId && tracks[edit.fromId] && tracks[edit.toId] ? (
        <TransitionSpec from={tracks[edit.fromId]} to={tracks[edit.toId]} playlist={playlists.find((p) => p.id === edit.playlistId) ?? null} />
      ) : (
        <div className="app-header__spec">
          {/* 出力画面の状態（System）は上の表題欄に出す */}
          <div className="dim">AUTO MIX + AUTO VJ</div>
          <div className="ellipsis">{deckLine}</div>
          <div>{libLine}</div>
        </div>
      )}
      <nav className="app-header__nav">
        {NAV_SCREENS.map((s) => (
          <button
            key={s}
            className={`navlink ${s === screen || (screen === 'TRANSITION' && s === transitionHome) ? 'is-on' : ''}`}
            onClick={() => onScreen(s)}
          >
            {s}
          </button>
        ))}
      </nav>
    </header>
  )
}

/** TRANSITION を開いているときの3行：どの組を編集しているか、2曲の BPM・キー・拍子 */
function TransitionSpec({ from, to, playlist }: { from: Track; to: Track; playlist: { name: string; trackIds: string[] } | null }) {
  const i = playlist ? playlist.trackIds.indexOf(from.id) : -1
  const j = playlist ? playlist.trackIds.indexOf(to.id) : -1
  const no = (n: number): string => String(n + 1).padStart(2, '0')
  const line = (t: Track): string => {
    const k = t.key ?? t.detectedKey
    const sig = t.beatGrid[0]?.beatsPerBar ?? 4
    return `${t.title || t.filePath} — ${t.bpm ? t.bpm.toFixed(1) : '—'} BPM / ${camelot(k) ?? k ?? '—'} / ${sig}/4`
  }
  return (
    <div className="app-header__spec">
      <div className="ellipsis">{`Edit: Transition${i >= 0 && j >= 0 ? ` ${no(i)} → ${no(j)}` : ''}${playlist ? ` · ${playlist.name}` : ''}`}</div>
      <div className="ellipsis">From: {line(from)}</div>
      <div className="ellipsis">To: {line(to)}</div>
    </div>
  )
}
