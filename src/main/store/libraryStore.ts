import { join } from 'node:path'
import {
  DEFAULT_SETTINGS,
  type LibrarySnapshot,
  type Playlist,
  type Settings,
  type Track,
  type TrackPatch,
} from '@shared/types'
import { DebouncedJsonWriter, readJson } from './jsonFile'

interface TracksFile {
  version: 1
  tracks: Track[]
}
interface PlaylistsFile {
  version: 1
  playlists: Playlist[]
}

/** tracks.json / playlists.json / settings.json をメモリに持ち、変更時にまとめて保存する */
export class LibraryStore {
  private tracks = new Map<string, Track>()
  private playlists: Playlist[] = []
  private settings: Settings = { ...DEFAULT_SETTINGS }

  private readonly tracksWriter: DebouncedJsonWriter<TracksFile>
  private readonly playlistsWriter: DebouncedJsonWriter<PlaylistsFile>
  private readonly settingsWriter: DebouncedJsonWriter<Settings>

  constructor(private readonly dir: string) {
    this.tracksWriter = new DebouncedJsonWriter(join(dir, 'tracks.json'))
    this.playlistsWriter = new DebouncedJsonWriter(join(dir, 'playlists.json'))
    this.settingsWriter = new DebouncedJsonWriter(join(dir, 'settings.json'))
  }

  async load(): Promise<void> {
    const [t, p, s] = await Promise.all([
      readJson<TracksFile>(join(this.dir, 'tracks.json'), { version: 1, tracks: [] }),
      readJson<PlaylistsFile>(join(this.dir, 'playlists.json'), { version: 1, playlists: [] }),
      readJson<Partial<Settings>>(join(this.dir, 'settings.json'), {}),
    ])
    this.tracks = new Map((t.tracks ?? []).map((tr) => [tr.id, tr]))
    this.playlists = p.playlists ?? []
    this.settings = { ...DEFAULT_SETTINGS, ...s }
  }

  snapshot(): LibrarySnapshot {
    return { tracks: this.allTracks(), playlists: this.playlists, settings: this.settings }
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

  getSettings(): Settings {
    return this.settings
  }

  async flush(): Promise<void> {
    await Promise.all([
      this.tracksWriter.flush(),
      this.playlistsWriter.flush(),
      this.settingsWriter.flush(),
    ])
  }

  private saveTracks(): void {
    this.tracksWriter.schedule({ version: 1, tracks: this.allTracks() })
  }
}
