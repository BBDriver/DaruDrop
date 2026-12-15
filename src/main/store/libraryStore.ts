import { join } from 'node:path'
import { sanitizeMv } from '@shared/mv'
import { sanitizeUsage } from '@shared/shaderInfo'
import { sanitizeVjSets } from '@shared/vjSet'
import { pathKey, remapPlaylists, remapTransitions } from '@shared/trackMerge'
import { sanitizeLayers } from '@shared/layers'
import { sanitizeScenes } from '@shared/scene'
import { sanitizeTimeline } from '@shared/timeline'
import { sanitizeRule } from '@shared/visualRule'
import {
  DEFAULT_SETTINGS,
  type LibrarySnapshot,
  type Playlist,
  type Settings,
  type Track,
  type TrackPatch,
} from '@shared/types'
import { sanitizeChoice, transitionKey, type TransitionChoice, type TransitionRecord } from '@shared/transition'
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
    this.tracks = new Map((t.tracks ?? []).map((tr) => [tr.id, normalizeTrack(tr)]))
    this.playlists = p.playlists ?? []
    // MIDI（F-5）は外したので、古い settings.json の midi は読み捨てる
    delete (s as Record<string, unknown>).midi
    this.settings = { ...DEFAULT_SETTINGS, ...s, layers: sanitizeLayers(s.layers), scenes: sanitizeScenes(s.scenes), vjSets: sanitizeVjSets(s.vjSets), shaderUsage: sanitizeUsage(s.shaderUsage) }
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

  /** パスが同じで ID が違う、ほかの曲（タグを書き換える前の同じファイル） */
  tracksAtPath(filePath: string, exceptId: string): Track[] {
    const key = pathKey(filePath)
    return this.allTracks().filter((t) => t.id !== exceptId && pathKey(t.filePath) === key)
  }

  /**
   * 同じファイルの前の曲（oldIds）を、新しい曲 merged にまとめる。
   * プレイリスト・BPM の変更・つなぎの設定の曲 ID も置き換える
   */
  mergeTracks(merges: { oldIds: string[]; merged: Track }[]): void {
    if (merges.length === 0) return
    const map = new Map<string, string>()
    for (const m of merges) {
      for (const id of m.oldIds) {
        if (id !== m.merged.id) {
          this.tracks.delete(id)
          map.set(id, m.merged.id)
        }
      }
      this.tracks.set(m.merged.id, m.merged)
    }
    this.saveTracks()
    const pl = remapPlaylists(this.playlists, map)
    if (pl.changed) this.savePlaylists(pl.playlists)
    const tr = remapTransitions([...this.transitions.values()], map)
    if (tr.changed) {
      this.transitions = new Map(tr.records.map((x) => [transitionKey(x.fromId, x.toId), x]))
      this.transitionsWriter.schedule({ version: 1, transitions: tr.records })
    }
  }

  updateTrack(id: string, patch: TrackPatch): Track | null {
    const t = this.tracks.get(id)
    if (!t) return null
    const allowed = sanitizePatch(patch)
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
    if (patch.layers) this.settings.layers = sanitizeLayers(patch.layers)
    if (patch.vjSets) this.settings.vjSets = sanitizeVjSets(patch.vjSets)
    if (patch.scenes) this.settings.scenes = sanitizeScenes(patch.scenes)
    this.settingsWriter.schedule(this.settings)
    return this.settings
  }

  /** 曲の組のつなぎを保存する。choice が null なら設定を消す（既定のつなぎ方に戻す） */
  saveTransition(
    fromId: string,
    toId: string,
    choice: TransitionChoice | null,
  ): TransitionRecord[] {
    const key = transitionKey(fromId, toId)
    if (!choice) {
      this.transitions.delete(key)
    } else {
      const c = sanitizeChoice(choice)
      if (!c) throw new Error('saveTransition: つなぎの値が読めません')
      this.transitions.set(key, { ...c, fromId, toId, updatedAt: new Date().toISOString() })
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

/** 古い tracks.json に無い項目を補う */
function normalizeTrack(t: Track): Track {
  return {
    ...t,
    detectedKey: t.detectedKey ?? null,
    analyzedAt: t.analyzedAt ?? null,
    analysisError: t.analysisError ?? null,
    beatGrid: Array.isArray(t.beatGrid) ? t.beatGrid : [],
  }
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const numOrNull = (v: unknown, min: number, max: number): number | null | undefined => {
  if (v === null) return null
  if (isNum(v) && v >= min && v <= max) return v
  return undefined
}
const strOrNull = (v: unknown): string | null | undefined =>
  v === null ? null : typeof v === 'string' && v.length <= 200 ? v : undefined

/** レンダラーから来た値を確かめて、書き換えてよいものだけ残す */
function sanitizePatch(patch: TrackPatch): TrackPatch {
  const out: TrackPatch = {}
  if (typeof patch.title === 'string') out.title = patch.title
  if (typeof patch.artist === 'string') out.artist = patch.artist
  if (isNum(patch.durationMs)) out.durationMs = Math.round(patch.durationMs)
  const bpm = numOrNull(patch.bpm, 20, 400)
  if (bpm !== undefined) out.bpm = bpm
  const dbpm = numOrNull(patch.detectedBpm, 20, 400)
  if (dbpm !== undefined) out.detectedBpm = dbpm
  if (patch.bpmSource === null || patch.bpmSource === 'manual' || patch.bpmSource === 'tap' || patch.bpmSource === 'detected') {
    out.bpmSource = patch.bpmSource
  }
  const off = numOrNull(patch.beatOffsetMs, -60000, 3600000)
  if (off !== undefined) out.beatOffsetMs = off
  if (patch.beatOffsetSource === null || patch.beatOffsetSource === 'auto' || patch.beatOffsetSource === 'manual') {
    out.beatOffsetSource = patch.beatOffsetSource
  }
  for (const k of ['key', 'detectedKey', 'analyzedAt', 'analysisError'] as const) {
    const v = strOrNull(patch[k])
    if (v !== undefined) out[k] = v
  }
  const visual = sanitizeRule(patch.visual)
  if (visual !== undefined) out.visual = visual
  const timeline = sanitizeTimeline(patch.timeline)
  if (timeline !== undefined) out.timeline = timeline
  const mv = sanitizeMv(patch.mv)
  if (mv !== undefined) out.mv = mv
  if (Array.isArray(patch.beatGrid)) {
    const ok = patch.beatGrid.every(
      (s) => s && isNum(s.startMs) && isNum(s.bpm) && s.bpm >= 20 && s.bpm <= 400 && isNum(s.beatsPerBar) && s.beatsPerBar >= 1 && s.beatsPerBar <= 16,
    )
    if (ok && patch.beatGrid.length <= 256) {
      out.beatGrid = patch.beatGrid.map((s) => ({ startMs: s.startMs, bpm: s.bpm, beatsPerBar: Math.round(s.beatsPerBar) }))
    }
  }
  return out
}
