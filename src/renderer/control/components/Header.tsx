import { camelot } from '@shared/beatDetect'
import type { Track } from '@shared/types'
import { useLibrary } from '../state/library'
import { usePlayer } from '../state/player'
import { useTransitionEdit } from '../state/transitionEdit'
import { useAnalysis } from '../state/analysis'
import { useShaders } from '../state/shaders'
import { useLayers } from '../state/layers'
import { useUi } from '../state/ui'
import { useSceneEdit } from '../state/sceneEdit'
import { useTimelineEdit } from '../state/timelineEdit'

export const SCREENS = ['LIVE', 'LIBRARY', 'TRACKS', 'TRANSITION', 'TIMELINE', 'SHADERS', 'SCENES', 'OVERLAY', 'EDITOR', 'SETTINGS'] as const
export type Screen = (typeof SCREENS)[number]

/** 上のタブは4つ。MUSIC と VISUAL は下の段に子タブを出す。TRANSITION・TIMELINE・EDITOR はタブに出さず、曲やシェーダーから開く */
export const GROUPS = [
  { name: 'LIVE', subs: ['LIVE'] },
  { name: 'MUSIC', subs: ['LIBRARY', 'TRACKS'] },
  { name: 'VISUAL', subs: ['SHADERS', 'SCENES', 'OVERLAY'] },
  { name: 'SETTINGS', subs: ['SETTINGS'] },
] as const satisfies readonly { name: string; subs: readonly Screen[] }[]
export type Group = (typeof GROUPS)[number]['name']

export function groupOf(s: Screen): Group {
  if (s === 'TRANSITION' || s === 'TIMELINE') return 'MUSIC'
  if (s === 'EDITOR') return 'VISUAL'
  return GROUPS.find((g) => (g.subs as readonly Screen[]).includes(s))?.name ?? 'LIVE'
}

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
      <Nav screen={screen} onScreen={onScreen} home={screen === 'TRANSITION' ? transitionHome : screen} />
    </header>
  )
}

/** 上の段に4つのタブ、下の段に子タブ（MUSIC・VISUAL）。TRANSITION などタブに出さない画面は、開いた元のタブを光らせる */
function Nav({ screen, onScreen, home }: { screen: Screen; onScreen: (s: Screen) => void; home: Screen }) {
  const lastSub = useUi((s) => s.lastSub)
  const sceneDirty = useSceneEdit((s) => !!s.scene && (s.scene.isNew || JSON.stringify({ ...s.scene.scene, updatedAt: '' }) !== s.scene.saved))
  const overlayDirty = useSceneEdit((s) => !!s.overlay && JSON.stringify(s.overlay.scene.layers) !== s.overlay.saved)
  const lit: Screen = screen === 'EDITOR' ? 'SHADERS' : screen === 'TIMELINE' ? (useTimelineEdit.getState().returnTo ?? 'TRACKS') : home
  const group = groupOf(lit)
  const cur = GROUPS.find((g) => g.name === group)!
  const dirtyOf = (s: Screen): boolean => (s === 'SCENES' && sceneDirty) || (s === 'OVERLAY' && overlayDirty)
  return (
    <nav className="app-header__nav">
      <div className="app-header__tabs">
        {GROUPS.map((g) => (
          <button key={g.name} className={`navlink ${g.name === group ? 'is-on' : ''}`} onClick={() => onScreen(lastSub[g.name] ?? g.subs[0])}>
            {g.name}
          </button>
        ))}
      </div>
      {cur.subs.length > 1 && (
        <div className="app-header__subs">
          {cur.subs.map((s) => (
            <button key={s} className={`sublink ${s === lit ? 'is-on' : ''}`} onClick={() => onScreen(s)}>
              {dirtyOf(s) ? '● ' : ''}
              {s}
            </button>
          ))}
        </div>
      )}
    </nav>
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
  const scenes = useLibrary((s) => s.settings.scenes)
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
    case 'SCENES':
      lines = [`Scenes: ${scenes.length} · Edit is offline (ON AIR to output)`, `Media: ${mediaFolder || '—'} · ${mediaCount} files`, `FX: auto ${fxAuto ? 'on' : 'off'}`]
      break
    case 'OVERLAY':
      lines = [`Overlay: ${layers.length} layers · shown ${layers.filter((l) => l.visible).length}`, `Media: ${mediaFolder || '—'} · ${mediaCount} files`, 'Shown over plain shaders (and scenes with overlay on)']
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
