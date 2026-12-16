// VJ 用に作り直した動画の置き場（アプリのデータフォルダの video-cache/）。
// 素材フォルダの元の動画は読むだけで書き換えない。ここに置いたものは消しても作り直せる
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, unlinkSync, existsSync, statSync } from 'node:fs'
import { open, rename, stat, unlink, writeFile, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { proxyFileName, PROXY_FILE_RE, VIDEO_VARIANTS, type VideoCacheStatus, type VideoVariant } from '@shared/videoCache'

interface Writing {
  handle: FileHandle
  part: string
  final: string
  json: string
  size: number
}

export class VideoCache {
  private writing = new Map<string, Writing>()
  private seq = 0

  constructor(
    private readonly dir: string,
    /** 素材の相対パス → 実パス（素材フォルダの外は null） */
    private readonly resolve: (rel: string) => string | null,
  ) {
    try {
      mkdirSync(dir, { recursive: true })
      // 前回、書きかけで終わったものは捨てる
      for (const f of readdirSync(dir)) if (f.endsWith('.part')) unlinkSync(join(dir, f))
    } catch (e) {
      console.warn('[video-cache] 置き場を用意できません', e)
    }
  }

  /** 素材の中身から鍵を作る（パス・大きさ・更新時刻。ファイルを差し替えたら別の鍵になる） */
  private async keyOf(rel: string): Promise<string | null> {
    const full = this.resolve(rel)
    if (!full) return null
    try {
      const s = await stat(full)
      return createHash('sha1').update(`${rel}\u0000${s.size}\u0000${s.mtimeMs}`).digest('hex').slice(0, 16)
    } catch {
      return null
    }
  }

  async status(rel: string): Promise<VideoCacheStatus | null> {
    const key = await this.keyOf(rel)
    if (!key) return null
    const ready = {} as Record<VideoVariant, boolean>
    for (const v of VIDEO_VARIANTS) ready[v] = existsSync(join(this.dir, proxyFileName(key, v, 'bin'))) && existsSync(join(this.dir, proxyFileName(key, v, 'json')))
    return { key, ready }
  }

  /** 書き始める（書きかけは .part。終わったら名前を変える）。戻り値は書き込みの番号 */
  async begin(rel: string, variant: VideoVariant): Promise<string> {
    const key = await this.keyOf(rel)
    if (!key) throw new Error(`素材がありません：${rel}`)
    const final = join(this.dir, proxyFileName(key, variant, 'bin'))
    const part = `${final}.${++this.seq}.part`
    const handle = await open(part, 'w')
    const token = `${key}:${variant}:${this.seq}`
    this.writing.set(token, { handle, part, final, json: join(this.dir, proxyFileName(key, variant, 'json')), size: 0 })
    return token
  }

  async append(token: string, data: Uint8Array): Promise<void> {
    const w = this.writing.get(token)
    if (!w) throw new Error('書き込みが始まっていません')
    await w.handle.write(data)
    w.size += data.length
  }

  /** 書き終わり：目次を置き、.bin の名前を本番にする */
  async finish(token: string, indexJson: string): Promise<void> {
    const w = this.writing.get(token)
    if (!w) throw new Error('書き込みが始まっていません')
    this.writing.delete(token)
    await w.handle.close()
    await rename(w.part, w.final)
    await writeFile(w.json, indexJson, 'utf8')
  }

  async abort(token: string): Promise<void> {
    const w = this.writing.get(token)
    if (!w) return
    this.writing.delete(token)
    await w.handle.close().catch(() => {})
    await unlink(w.part).catch(() => {})
  }

  /** 読み出し（daru-media://vcache/<名前>）。決まった形の名前だけ */
  filePath(name: string): string | null {
    if (!PROXY_FILE_RE.test(name)) return null
    const p = join(this.dir, name)
    try {
      statSync(p)
      return p
    } catch {
      return null
    }
  }
}
