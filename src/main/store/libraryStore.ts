import { join } from 'node:path'
import {
  DEFAULT_SETTINGS,
  type LibrarySnapshot,
  type Playlist,
  type Settings,
  type Track,
  type TrackPatch,
} from '@shared/types'
import { PRESETS, transitionKey, type TransitionRecord } from '@shared/transition'
import { DebouncedJsonWriter, readJson } from './jsonFile'

interface TracksFile {
  version: 1
  tracks: Track[]
}
interface PlaylistsFile {
  version: 1
  playlists: Playlist[]
}
interface TransitionsFile {
  version: 1
  transitions: TransitionRecord[]
}

/** tracks.json / playlists.json / settings.json / transitions.json をメモリに持ち、変更時にまとめて保存する */
export class LibraryStore {
  private tracks = new Map<string, Track>()
  private playlists: Playlist[] = []
  private settings: Settings = { ...DEFAULT_SETTINGS }
  /** 曲の組（前の曲>次の曲）ごとのつなぎ */
  private transitions = new Map<string, TransitionRecord>()

  private readonly tracksWriter: DebouncedJsonWriter<TracksFile>
  private readonly playlistsWriter: DebouncedJsonWriter<PlaylistsFile>
  private readonly settingsWriter: DebouncedJsonWriter<Settings>
  private readonly transitionsWriter: DebouncedJsonWriter<TransitionsFile>

  constructor(private readonly dir: string) {
    this.tracksWriter = new DebouncedJsonWriter(join(dir, 'tracks.json'))
    this.playlistsWriter = new DebouncedJsonWriter(join(dir, 'playlists.json'))
    this.settingsWriter = new DebouncedJsonWriter(join(dir, 'settings.json'))
    this.transitionsWriter = new DebouncedJsonWriter(join(dir, 'transitions.json'))
  }

  async load(): Promise<void> {
    const [t, p, s, tr] = await Promise.all([
      readJson<TracksFile>(join(this.dir, 'tracks.json'), { version: 1, tracks: [] }),
      readJson<PlaylistsFile>(join(this.dir, 'playlists.json'), { version: 1, playlists: [] }),
      readJson<Partial<Settings>>(join(this.dir, 'settings.json'), {}),
      readJson<TransitionsFile>(join(this.dir, 'transitions.json'), { version: 1, transitions: [] }),
    ])
    this.tracks = new Map((t.tracks ?? []).map((tr) => [tr.id, tr]))
    this.playlists = p.playlists ?? []
    this.settings = { ...DEFAULT_SETTINGS, ...s }
    this.transitions = new Map((tr.transitions ?? []).map((x) => [transitionKey(x.fromId, x.toId), x]))
  }

  snapshot(): LibrarySnapshot {
    return {
      tracks: this.allTracks(),
      playlists: this.playlists,
      settings: this.settings,
      transitions: [...this.transitions.values()],
    }
  }

  allTracks(): Track[] {
    return [...this.tracks.values()]
  }

  getTrack(id: string): Track | undefined {
    return this.tracks.get(id)
  }

  /** 取り込み結果を反映する。同じIDの曲があれば、手入力した値は残してタグとパスだけ更新 */
  upsertTrack(incoming: Track): 'added' | 'updated' {
    const existing = this.tracks.get(incoming.id)
    if (!existing) {
      this.tracks.set(incoming.id, incoming)
      this.saveTracks()
      return 'added'
    }
    this.tracks.set(incoming.id, {
      ...existing,
      filePath: incoming.filePath,
      title: incoming.title,
      artist: incoming.artist,
      album: incoming.album,
      durationMs: incoming.durationMs || existing.durationMs,
      updatedAt: incoming.updatedAt,
    })
    this.saveTracks()
    return 'updated'
  }

  updateTrack(id: string, patch: TrackPatch): Track | null {
    const t = this.tracks.get(id)
    if (!t) return null
    const allowed: TrackPatch = {}
    if (typeof patch.title === 'string') allowed.title = patch.title
    if (typeof patch.artist === 'string') allowed.artist = patch.artist
    if (typeof patch.durationMs === 'number' && Number.isFinite(patch.durationMs)) {
      allowed.durationMs = Math.round(patch.durationMs)
    }
    const next = { ...t, ...allowed, updatedAt: new Date().toISOString() }
    this.tracks.set(id, next)
    this.saveTracks()
    return next
  }

  savePlaylists(playlists: Playlist[]): void {
    this.playlists = playlists
    this.playlistsWriter.schedule({ version: 1, playlists })
  }

  saveSettings(patch: Partial<Settings>): Settings {
    this.settings = { ...this.settings, ...patch }
    this.settingsWriter.schedule(this.settings)
    return this.settings
  }

  /** 曲の組のつなぎを保存する。choice が null なら設定を消す（既定のつなぎ方に戻す） */
  saveTransition(
    fromId: string,
    toId: string,
    choice: { preset: string; lengthBars: number } | null,
  ): TransitionRecord[] {
    const key = transitionKey(fromId, toId)
    if (!choice) {
      this.transitions.delete(key)
    } else {
      const preset = PRESETS.find((p) => p.id === choice.preset)?.id
      if (!preset) throw new Error(`saveTransition: 不明なプリセット ${choice.preset}`)
      const lengthBars = Math.max(0, Math.min(64, Math.round(Number(choice.lengthBars) || 0)))
      this.transitions.set(key, { fromId, toId, preset, lengthBars, updatedAt: new Date().toISOString() })
    }
    const all = [...this.transitions.values()]
    this.transitionsWriter.schedule({ version: 1, transitions: all })
    return all
  }

  getSettings(): Settings {
    return this.settings
  }

  async flush(): Promise<void> {
    await Promise.all([
      this.tracksWriter.flush(),
      this.playlistsWriter.flush(),
      this.settingsWriter.flush(),
      this.transitionsWriter.flush(),
    ])
  }

  private saveTracks(): void {
    this.tracksWriter.schedule({ version: 1, tracks: this.allTracks() })
  }
}
