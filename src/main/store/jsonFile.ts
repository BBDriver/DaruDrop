import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'

/** JSONを読む。無い・壊れている場合は fallback を返す（壊れたファイルは .broken に退避） */
export async function readJson<T>(path: string, fallback: T): Promise<T> {
  let text: string
  try {
    text = await fs.readFile(path, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback
    throw e
  }
  try {
    return JSON.parse(text) as T
  } catch {
    await fs.rename(path, `${path}.broken-${Date.now()}`).catch(() => {})
    return fallback
  }
}

/** 一時ファイルに書いてから置き換える。書き込み中に落ちても元のファイルは壊れない */
export async function writeJsonAtomic(path: string, data: unknown): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}`
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
  await fs.rename(tmp, path)
}

/**
 * 書き込みをまとめるライター。短時間に何度 schedule しても最後の内容を1回だけ書く。
 * 書き込み中に schedule された分は、終わったあとにもう一度書く。
 */
export class DebouncedJsonWriter<T> {
  private timer: NodeJS.Timeout | null = null
  private pending: T | null = null
  private writing: Promise<void> = Promise.resolve()

  constructor(
    private readonly path: string,
    private readonly delayMs = 300,
  ) {}

  schedule(data: T): void {
    this.pending = data
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.flush(), this.delayMs)
  }

  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    const data = this.pending
    if (data === null) return this.writing
    this.pending = null
    this.writing = this.writing.then(() => writeJsonAtomic(this.path, data)).catch((e) => {
      console.error(`[store] ${this.path} の保存に失敗`, e)
    })
    return this.writing
  }
}
