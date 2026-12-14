import { camelot } from '@shared/beatDetect'
import type { Track } from '@shared/types'
import { useLibrary } from '../state/library'
import { usePlayer } from '../state/player'
import { useTransitionEdit } from '../state/transitionEdit'
import { useAnalysis } from '../state/analysis'
import { useShaders } from '../state/shaders'
import { useLayers } from '../state/layers'

export const SCREENS = ['LIVE', 'LIBRARY', 'TRACKS', 'TRANSITION', 'SHADERS', 'LAYERS', 'SETTINGS', 'EDITOR'] as const
export type Screen = (typeof SCREENS)[number]
/** 上のタブに出す画面。TRANSITION はプレイリストの曲と曲のあいだ（LIVE の EDIT）から開く */
export const NAV_SCREENS = SCREENS.filter((s) => s !== 'TRANSITION' && s !== 'EDITOR')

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
        <ScreenSpec screen={screen} deckLine={deckLine} libLine={libLine} />
      )}
      <nav className="app-header__nav">
        {NAV_SCREENS.map((s) => (
          <button
            key={s}
            className={`navlink ${s === screen || (screen === 'TRANSITION' && s === transitionHome) || (screen === 'EDITOR' && s === 'SHADERS') ? 'is-on' : ''}`}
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

/** 画面ごとの3行（出力画面の状態は上の表題欄に出す） */
function ScreenSpec({ screen, deckLine, libLine }: { screen: Screen; deckLine: string; libLine: string }) {
  const tracks = useLibrary((s) => s.tracks)
  const folders = useLibrary((s) => s.settings.musicFolders)
  const left = useAnalysis((s) => s.pending.length + (s.current ? 1 : 0))
  const shaderCount = useShaders((s) => s.list.length)
  const shaderErrors = useShaders((s) => Object.keys(s.errors).length)
  const shaderFolder = useShaders((s) => s.folder)
  const autoVj = useLibrary((s) => s.settings.autoVj)
  const layers = useLibrary((s) => s.settings.layers)
  const fxAuto = useLibrary((s) => s.settings.fxAuto)
  const mediaFolder = useLayers((s) => s.media?.folder ?? '')
  const mediaCount = useLayers((s) => s.media?.files.length ?? 0)
  const all = Object.values(tracks)
  const analysisLine = left > 0 ? `Analysis: ${left} left` : 'Analysis: idle'
  let lines: string[]
  switch (screen) {
    case 'LIBRARY':
      lines = [libLine, `Source: ${folders.length === 0 ? 'no folders' : folders.length === 1 ? folders[0] : `${folders.length} folders`}`, analysisLine]
      break
    case 'TRACKS': {
      const fixed = all.filter((t) => (t.bpmSource === 'manual' || t.bpmSource === 'tap') && t.key).length
      const failed = all.filter((t) => t.analysisError).length
      lines = [`Tracks: ${all.length} · fixed ${fixed} · unchecked ${all.length - fixed}`, `Grid: ${all.filter((t) => t.bpm).length} with BPM · ${failed} failed`, analysisLine]
      break
    }
    case 'SHADERS':
      lines = [`Shaders: ${shaderCount}${shaderErrors ? ` · ${shaderErrors} errors` : ''}`, `Folder: ${shaderFolder || '—'}`, `Auto VJ: ${autoVj ? 'on' : 'off'}`]
      break
    case 'LAYERS':
      lines = [`Layers: ${layers.length} · shown ${layers.filter((l) => l.visible).length}`, `Media: ${mediaFolder || '—'} · ${mediaCount} files`, `FX: auto ${fxAuto ? 'on' : 'off'}`]
      break
    case 'SETTINGS':
      lines = ['Settings: saved automatically', libLine, `Source: ${folders.length} folders`]
      break
    default:
      lines = ['AUTO MIX + AUTO VJ', deckLine, libLine]
  }
  return (
    <div className="app-header__spec">
      <div className={`ellipsis ${screen === 'LIVE' ? 'dim' : ''}`}>{lines[0]}</div>
      <div className="ellipsis">{lines[1]}</div>
      <div className="ellipsis">{lines[2]}</div>
    </div>
  )
}
