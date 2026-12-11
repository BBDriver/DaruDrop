import { promises as fs } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { AUDIO_EXTENSIONS, type ImportProgress, type Track } from '@shared/types'
import { computeTrackId } from './trackId'

const collator = new Intl.Collator('ja', { numeric: true, sensitivity: 'base' })

export function isAudioFile(path: string): boolean {
  return (AUDIO_EXTENSIONS as readonly string[]).includes(extname(path).toLowerCase())
}

/** ファイル・フォルダのパスから音源ファイルを集める。フォルダは中を再帰的に、名前順で */
export async function collectAudioFiles(paths: string[]): Promise<string[]> {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (p: string): void => {
    const key = p.toLowerCase()
    if (!seen.has(key)) {
      seen.add(key)
      out.push(p)
    }
  }
  const walk = async (dir: string): Promise<void> => {
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => collator.compare(a.name, b.name))
    for (const e of entries) {
      const full = join(dir, e.name)
      if (e.isDirectory()) await walk(full)
      else if (e.isFile() && isAudioFile(full)) push(full)
    }
  }
  for (const p of paths) {
    const st = await fs.stat(p).catch(() => null)
    if (!st) continue
    if (st.isDirectory()) await walk(p)
    else if (st.isFile() && isAudioFile(p)) push(p)
  }
  return out
}

/**
 * WAVのINFOタグなどは文字コードの決まりがなく、UTF-8やShift_JISの日本語がLatin-1として読まれて化ける。
 * Latin-1の範囲の文字だけでできた文字列なら、UTF-8→Shift_JISの順で読み直してみる。
 */
export function fixTagEncoding(s: string): string {
  if (!/[\u0080-ÿ]/.test(s) || /[^\u0000-ÿ]/.test(s)) return s
  const bytes = Buffer.from(s, 'latin1')
  for (const enc of ['utf-8', 'shift_jis']) {
    try {
      return new TextDecoder(enc, { fatal: true }).decode(bytes)
    } catch {
      // この文字コードではない
    }
  }
  return s
}

/** 1ファイルを読み、タグから Track を作る */
export async function readTrack(filePath: string): Promise<Track> {
  const [{ parseFile }, id] = await Promise.all([import('music-metadata'), computeTrackId(filePath)])
  let title = ''
  let artist = ''
  let album = ''
  let durationMs = 0
  try {
    // duration: false でヘッダーから読む（全体を走査しないので速い）。取れなければ再生時に補う
    const meta = await parseFile(filePath, { duration: false, skipCovers: true })
    title = fixTagEncoding(meta.common.title?.trim() ?? '')
    artist = fixTagEncoding((meta.common.artist ?? meta.common.albumArtist ?? '').trim())
    album = fixTagEncoding(meta.common.album?.trim() ?? '')
    if (meta.format.duration && Number.isFinite(meta.format.duration)) {
      durationMs = Math.round(meta.format.duration * 1000)
    }
  } catch (e) {
    // タグが読めなくても曲としては登録する（再生できるかはデコード時に分かる）
    console.warn(`[scanner] タグを読めませんでした: ${filePath}`, e)
  }
  const now = new Date().toISOString()
  return {
    id,
    filePath,
    title: title || basename(filePath, extname(filePath)),
    artist,
    album,
    durationMs,
    bpm: null,
    bpmSource: null,
    detectedBpm: null,
    key: null,
    detectedKey: null,
    beatOffsetMs: null,
    beatOffsetSource: null,
    mixInBar: null,
    mixOutBar: null,
    preferredShaders: [],
    beatGrid: [],
    analyzedAt: null,
    analysisError: null,
    addedAt: now,
    updatedAt: now,
  }
}

/**
 * 複数ファイルを並列数を絞って読む。結果は入力と同じ順。
 * 読めなかったファイルは Error を入れて返す。
 */
export async function readTracks(
  files: string[],
  onProgress: (p: ImportProgress) => void,
  concurrency = 4,
): Promise<(Track | Error)[]> {
  const results: (Track | Error)[] = new Array(files.length)
  let next = 0
  let done = 0
  onProgress({ total: files.length, done: 0, current: null, finished: files.length === 0 })
  const worker = async (): Promise<void> => {
    while (next < files.length) {
      const i = next++
      const f = files[i]
      try {
        results[i] = await readTrack(f)
      } catch (e) {
        results[i] = e instanceof Error ? e : new Error(String(e))
      }
      done++
      onProgress({ total: files.length, done, current: basename(f), finished: done === files.length })
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, files.length) }, worker))
  return results
}
