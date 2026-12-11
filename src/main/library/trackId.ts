import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'

const CHUNK = 1024 * 1024

/**
 * 曲ID：ファイルサイズ＋先頭1MB＋末尾1MBのSHA-1。
 * 全体のハッシュより速く、ファイルを移動・改名しても同じIDになる。
 */
export async function computeTrackId(filePath: string): Promise<string> {
  const fh = await fs.open(filePath, 'r')
  try {
    const { size } = await fh.stat()
    const hash = createHash('sha1')
    hash.update(`size:${size};`)
    const head = Buffer.alloc(Math.min(CHUNK, size))
    await fh.read(head, 0, head.length, 0)
    hash.update(head)
    if (size > CHUNK) {
      const tailLen = Math.min(CHUNK, size - CHUNK)
      const tail = Buffer.alloc(tailLen)
      await fh.read(tail, 0, tailLen, size - tailLen)
      hash.update(tail)
    }
    return hash.digest('hex').slice(0, 20)
  } finally {
    await fh.close()
  }
}
