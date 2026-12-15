import { mkdir, readdir, readFile, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { FONT_EXTENSIONS, IMAGE_EXTENSIONS, VIDEO_EXTENSIONS, type MediaFile, type MediaSnapshot } from '@shared/layers'

/** 一覧に出す素材の上限（大きなフォルダを選んだときに固まらないように） */
const MAX_FILES = 2000

/**
 * 素材フォルダ（L-1・L-2）。画像とフォントを読むだけで、アプリは書き換えない（フォルダが無ければ作るだけ）
 */
export class MediaLibrary {
  private folder = ''

  get currentFolder(): string {
    return this.folder
  }

  async open(folder: string): Promise<void> {
    this.folder = resolve(folder)
    try {
      await mkdir(this.folder, { recursive: true })
    } catch (e) {
      console.warn('[media] 素材フォルダを作れません', e)
    }
  }

  /** 画像とフォントの一覧（サブフォルダも見る。隠しフォルダは見ない） */
  async list(): Promise<MediaSnapshot> {
    const files: MediaFile[] = []
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 4 || files.length >= MAX_FILES) return
      let entries
      try {
        entries = await readdir(dir, { withFileTypes: true })
      } catch {
        return
      }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue
        const full = join(dir, e.name)
        if (e.isDirectory()) {
          await walk(full, depth + 1)
          continue
        }
        const ext = extname(e.name).toLowerCase()
        const kind = (IMAGE_EXTENSIONS as readonly string[]).includes(ext)
          ? 'image'
          : (FONT_EXTENSIONS as readonly string[]).includes(ext)
            ? 'font'
            : (VIDEO_EXTENSIONS as readonly string[]).includes(ext)
              ? 'video'
              : null
        if (!kind) continue
        let size = 0
        try {
          size = (await stat(full)).size
        } catch {
          continue
        }
        const f: MediaFile = { path: relative(this.folder, full).split(sep).join('/'), kind, size }
        // 動画と同じ名前の .json に BPM・小節が書いてあれば読む（L-3）
        if (kind === 'video') Object.assign(f, await readVideoMeta(full.slice(0, -ext.length) + '.json'))
        files.push(f)
        if (files.length >= MAX_FILES) return
      }
    }
    if (this.folder) await walk(this.folder, 0)
    files.sort((a, b) => a.path.localeCompare(b.path, 'ja'))
    return { folder: this.folder, files }
  }

  /**
   * 相対パスを素材フォルダの中の実パスにする。フォルダの外（../ など）や、読まない拡張子は null
   */
  resolveFile(rel: string): string | null {
    if (!this.folder || !rel || isAbsolute(rel)) return null
    const full = resolve(this.folder, rel)
    const r = relative(this.folder, full)
    if (!r || r.startsWith('..') || isAbsolute(r)) return null
    const ext = extname(full).toLowerCase()
    if (![...IMAGE_EXTENSIONS, ...FONT_EXTENSIONS, ...VIDEO_EXTENSIONS].includes(ext as never)) return null
    return full
  }
}

/** 動画の横の .json（{ "bpm": 128 } か { "bars": 4 }）。無い・読めないときは何も足さない */
async function readVideoMeta(path: string): Promise<{ bpm?: number; bars?: number }> {
  try {
    const v = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
    const out: { bpm?: number; bars?: number } = {}
    if (typeof v.bpm === 'number' && v.bpm >= 30 && v.bpm <= 300) out.bpm = v.bpm
    if (typeof v.bars === 'number' && v.bars > 0 && v.bars <= 256) out.bars = v.bars
    return out
  } catch {
    return {}
  }
}
