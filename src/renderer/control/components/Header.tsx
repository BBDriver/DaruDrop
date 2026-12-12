import { useLibrary } from '../state/library'
import { usePlayer } from '../state/player'
import { useShaders } from '../state/shaders'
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
  const output = useShaders((s) => s.output)
  const stats = useShaders((s) => s.stats)
  const showFps = useLibrary((s) => s.settings.showFps)
  /** TRANSITION を開いているあいだは、開いた画面のタブを光らせる */
  const transitionHome = useTransitionEdit((s) => s.returnTo)

  const systemLine = !output.open
    ? 'System: Output closed'
    : `System: Output ${output.fullscreen ? 'fullscreen' : 'window'}` +
      (stats ? ` ${stats.width}×${stats.height}` : '') +
      (stats && showFps ? ` @ ${stats.fps}fps` : '')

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
      <div className="app-header__spec">
        <div>{systemLine}</div>
        <div className="ellipsis">{deckLine}</div>
        <div>{libLine}</div>
      </div>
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
