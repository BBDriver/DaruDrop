import { promises as fs, watch, type FSWatcher } from 'node:fs'
import { basename, extname, join } from 'node:path'
import {
  SHADER_EXTENSIONS,
  type ShaderInfo,
  type ShaderMeta,
  type ShaderParam,
} from '@shared/shader'
import { writeJsonAtomic } from '../store/jsonFile'

export function isShaderFile(name: string): boolean {
  return (SHADER_EXTENSIONS as readonly string[]).includes(extname(name).toLowerCase())
}

/** 同名 JSON の中身を、型の合わないところは捨てて読む */
export function parseShaderMeta(text: string): ShaderMeta {
  const raw = JSON.parse(text) as Record<string, unknown>
  const meta: ShaderMeta = {}
  if (typeof raw.name === 'string') meta.name = raw.name
  if (Array.isArray(raw.tags)) meta.tags = raw.tags.filter((t): t is string => typeof t === 'string')
  if (
    Array.isArray(raw.energyRange) &&
    raw.energyRange.length === 2 &&
    raw.energyRange.every((v) => typeof v === 'number')
  ) {
    const [a, b] = raw.energyRange as number[]
    meta.energyRange = [Math.max(0, Math.min(a, b)), Math.min(1, Math.max(a, b))]
  }
  if (Array.isArray(raw.params)) {
    // 型と初期値が合っているものだけ使う（float は数、color は 3〜4 個の数、bool は真偽）
    meta.params = raw.params.filter((p): p is ShaderParam => {
      if (typeof p !== 'object' || p === null) return false
      const q = p as ShaderParam
      if (typeof q.name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(q.name)) return false
      if (q.type === 'float') return typeof q.default === 'number' && Number.isFinite(q.default)
      if (q.type === 'color') return Array.isArray(q.default) && q.default.length >= 3 && q.default.length <= 4 && q.default.every((v) => typeof v === 'number')
      if (q.type === 'bool') return typeof q.default === 'boolean'
      return false
    })
  }
  if (typeof raw.favorite === 'boolean') meta.favorite = raw.favorite
  if (typeof raw.excluded === 'boolean') meta.excluded = raw.excluded
  return meta
}

export function shaderIdFromFile(fileName: string): string {
  return basename(fileName, extname(fileName)).toLowerCase()
}

/**
 * シェーダーフォルダの中身を読み、変更を見張る（F-17）。
 * シェーダー本体（.frag / .glsl / .fs）と同名の .json（名前・タグ・盛り上がりの範囲など）を組にする。
 */
export class ShaderLibrary {
  private folder = ''
  private shaders: ShaderInfo[] = []
  private watcher: FSWatcher | null = null
  private reloadTimer: NodeJS.Timeout | null = null
  private loading: Promise<void> = Promise.resolve()

  constructor(private readonly onChange: (list: ShaderInfo[]) => void) {}

  get currentFolder(): string {
    return this.folder
  }

  list(): ShaderInfo[] {
    return this.shaders
  }

  /** フォルダを切り替えて読み直す。hotReload なら変更を見張る */
  async open(folder: string, hotReload: boolean): Promise<void> {
    this.closeWatcher()
    this.folder = folder
    await fs.mkdir(folder, { recursive: true }).catch(() => {})
    await this.reload()
    if (hotReload) this.startWatch()
  }

  setHotReload(on: boolean): void {
    if (on && !this.watcher) {
      this.startWatch()
      this.scheduleReload()
    } else if (!on) {
      this.closeWatcher()
    }
  }

  /** お気に入り・除外を同名 JSON に書く（ほかの項目は残す） */
  async updateMeta(id: string, patch: Pick<ShaderMeta, 'favorite' | 'excluded' | 'energyRange'>): Promise<ShaderInfo | null> {
    const s = this.shaders.find((x) => x.id === id)
    if (!s) return null
    const jsonPath = join(this.folder, `${basename(s.fileName, extname(s.fileName))}.json`)
    let current: Record<string, unknown> = {}
    try {
      current = JSON.parse(await fs.readFile(jsonPath, 'utf8')) as Record<string, unknown>
    } catch {
      // 無い・壊れている：新しく作る
    }
    const next = { ...current }
    if (typeof patch.favorite === 'boolean') next.favorite = patch.favorite
    if (typeof patch.excluded === 'boolean') next.excluded = patch.excluded
    const r = patch.energyRange
    if (Array.isArray(r) && r.length === 2 && r.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      const lo = Math.min(1, Math.max(0, Math.min(r[0], r[1])))
      const hi = Math.min(1, Math.max(0, Math.max(r[0], r[1])))
      next.energyRange = [Math.round(lo * 100) / 100, Math.round(hi * 100) / 100]
    }
    await writeJsonAtomic(jsonPath, next)
    await this.reload()
    return this.shaders.find((x) => x.id === id) ?? null
  }

  async reload(): Promise<void> {
    this.loading = this.loading.then(() => this.readAll()).catch((e) => {
      console.error('[shaders] 読み込みに失敗', e)
    })
    return this.loading
  }

  dispose(): void {
    this.closeWatcher()
  }

  private async readAll(): Promise<void> {
    let names: string[]
    try {
      names = await fs.readdir(this.folder)
    } catch {
      names = []
    }
    const lower = new Map(names.map((n) => [n.toLowerCase(), n]))
    const files = names.filter(isShaderFile).sort((a, b) => a.localeCompare(b, 'ja'))
    const next: ShaderInfo[] = []
    const seen = new Set<string>()
    for (const fileName of files) {
      const id = shaderIdFromFile(fileName)
      if (seen.has(id)) continue // 同じ名前で拡張子違いが2つある
      seen.add(id)
      const filePath = join(this.folder, fileName)
      let source: string
      let mtimeMs = 0
      try {
        source = await fs.readFile(filePath, 'utf8')
        mtimeMs = (await fs.stat(filePath)).mtimeMs
      } catch {
        continue // 保存の途中などで読めない：次の変更通知で読み直す
      }
      let meta: ShaderMeta = {}
      let metaError: string | null = null
      const jsonName = lower.get(`${basename(fileName, extname(fileName))}.json`.toLowerCase())
      if (jsonName) {
        try {
          meta = parseShaderMeta(await fs.readFile(join(this.folder, jsonName), 'utf8'))
        } catch (e) {
          metaError = `${jsonName} を読めません：${(e as Error).message}`
        }
      }
      next.push({
        id,
        fileName,
        filePath,
        name: meta.name ?? basename(fileName, extname(fileName)),
        tags: meta.tags ?? [],
        energyRange: meta.energyRange ?? [0, 1],
        params: meta.params ?? [],
        favorite: meta.favorite ?? false,
        excluded: meta.excluded ?? false,
        source,
        metaError,
        mtimeMs,
      })
    }
    if (!sameList(this.shaders, next)) {
      this.shaders = next
      this.onChange(next)
    }
  }

  private startWatch(): void {
    try {
      this.watcher = watch(this.folder, { persistent: false }, (_event, name) => {
        if (!name || isShaderFile(name) || name.toLowerCase().endsWith('.json')) this.scheduleReload()
      })
      this.watcher.on('error', (e) => {
        console.warn('[shaders] フォルダの監視が止まりました', e)
        this.closeWatcher()
      })
    } catch (e) {
      console.warn('[shaders] フォルダを監視できません', e)
    }
  }

  /** エディタは保存時に何度もファイルを書き換えるので、少し待ってからまとめて読む */
  private scheduleReload(): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer)
    this.reloadTimer = setTimeout(() => void this.reload(), 120)
  }

  private closeWatcher(): void {
    this.watcher?.close()
    this.watcher = null
    if (this.reloadTimer) clearTimeout(this.reloadTimer)
    this.reloadTimer = null
  }
}

function sameList(a: ShaderInfo[], b: ShaderInfo[]): boolean {
  if (a.length !== b.length) return false
  return a.every((x, i) => JSON.stringify(x) === JSON.stringify(b[i]))
}

/** 初回起動時に、同梱のサンプルシェーダーをシェーダーフォルダへコピーする */
export async function seedShaderFolder(target: string, bundled: string): Promise<void> {
  try {
    await fs.access(target)
    return // もうある：ユーザーのフォルダには手を付けない
  } catch {
    // 無いので作る
  }
  await fs.mkdir(target, { recursive: true })
  let names: string[] = []
  try {
    names = await fs.readdir(bundled)
  } catch {
    return
  }
  for (const n of names) {
    if (isShaderFile(n) || n.toLowerCase().endsWith('.json')) {
      await fs.copyFile(join(bundled, n), join(target, n)).catch(() => {})
    }
  }
}
