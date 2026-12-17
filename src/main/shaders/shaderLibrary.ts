import { isfMeta, isfParams, parseIsf } from '@shared/isf'
import { promises as fs, watch, type FSWatcher } from 'node:fs'
import { cleanTags } from '@shared/shaderInfo'
import { basename, extname, join } from 'node:path'
import {
  SHADER_EXTENSIONS,
  type ShaderInfo,
  type ShaderMeta,
  type ShaderParam,
} from '@shared/shader'
import { writeJsonAtomic } from '../store/jsonFile'
import { isValidShaderName, MAX_SHADER_VERSIONS, parseStamp, sanitizeParams, versionStamp, type ShaderVersion } from '@shared/shaderEdit'
import { sanitizeMod } from '@shared/paramMod'
import { BUFFER_NAMES, parseChannelMap, passFileName, passOfFile, type BufferName, type ChannelMap, type ExtraPasses } from '@shared/passes'

/** 保存するときの、Image 以外のパス（null はそのパスのファイルを消す） */
export type PassPatch = Partial<Record<BufferName | 'common', string | null>>
const EXTRA_PASSES = ['common', ...BUFFER_NAMES] as const

/** 書きかけで壊れないよう、別名に書いてから置き換える */
async function writeTextAtomic(path: string, text: string): Promise<void> {
  const tmp = `${path}.tmp-${process.pid}`
  await fs.writeFile(tmp, text, 'utf8')
  await fs.rename(tmp, path)
}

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
      if (q.type === 'float') {
        if (!(typeof q.default === 'number' && Number.isFinite(q.default))) return false
        const mod = sanitizeMod(q.mod)
        if (mod) q.mod = mod
        else delete q.mod
        return true
      }
      if (q.type === 'color') return Array.isArray(q.default) && q.default.length >= 3 && q.default.length <= 4 && q.default.every((v) => typeof v === 'number')
      if (q.type === 'bool') return typeof q.default === 'boolean'
      return false
    })
  }
  if (typeof raw.favorite === 'boolean') meta.favorite = raw.favorite
  if (typeof raw.excluded === 'boolean') meta.excluded = raw.excluded
  if (typeof raw.renderScale === 'number' && Number.isFinite(raw.renderScale)) meta.renderScale = Math.min(1, Math.max(0.25, raw.renderScale))
  if (raw.upscale === 'nearest' || raw.upscale === 'linear') meta.upscale = raw.upscale
  const passes = parseChannelMap(raw.passes)
  if (passes) meta.passes = passes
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
  async updateMeta(id: string, patch: Pick<ShaderMeta, 'favorite' | 'excluded' | 'energyRange' | 'tags'>): Promise<ShaderInfo | null> {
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
    if (Array.isArray(patch.tags)) next.tags = cleanTags(patch.tags)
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

  /**
   * エディタで保存する（E-1）。書く前に、今のファイル（と JSON）を前の版として historyDir に残す（E-5）。
   * params を渡したら JSON の params だけ書き換える（ほかの項目は残す）
   */
  async saveSource(id: string, source: string, params: unknown, historyDir: string, passes?: PassPatch, channels?: ChannelMap | null): Promise<ShaderInfo | null> {
    const s = this.shaders.find((x) => x.id === id)
    if (!s) throw new Error('シェーダーが見つかりません（名前が変わったか、消された）')
    if (typeof source !== 'string' || source.length > 1_000_000) throw new Error('コードが大きすぎます')
    const base = basename(s.fileName, extname(s.fileName))
    const jsonPath = join(this.folder, `${base}.json`)
    await this.backup(id, s.filePath, jsonPath, historyDir, base)
    await writeTextAtomic(s.filePath, source)
    await this.writePasses(base, passes)
    const ps = sanitizeParams(params)
    const ch = channels === null ? null : parseChannelMap(channels)
    if (ps || channels !== undefined) {
      let current: Record<string, unknown> = {}
      try {
        current = JSON.parse(await fs.readFile(jsonPath, 'utf8')) as Record<string, unknown>
      } catch {
        // 無い・壊れている：新しく作る
      }
      const next: Record<string, unknown> = { ...current }
      if (ps) next.params = ps
      if (channels !== undefined) {
        if (ch) next.passes = ch
        else delete next.passes
      }
      await writeJsonAtomic(jsonPath, next)
    }
    await this.reload()
    return this.shaders.find((x) => x.id === id) ?? null
  }

  /** Image 以外のパスのファイルを書く。null のパスは消す（消す前の内容は backup で前の版に残っている） */
  private async writePasses(base: string, passes: PassPatch | undefined): Promise<void> {
    if (!passes) return
    for (const k of EXTRA_PASSES) {
      const v = passes[k]
      if (v === undefined) continue
      const path = join(this.folder, passFileName(base, k))
      if (v === null) await fs.rm(path, { force: true })
      else {
        if (typeof v !== 'string' || v.length > 1_000_000) throw new Error('コードが大きすぎます')
        await writeTextAtomic(path, v)
      }
    }
  }

  /** 新しいシェーダーを作る（名前を付けて保存・新規）。同じ名前があれば失敗 */
  async createShader(name: string, source: string, meta: { name?: string; params?: unknown; tags?: unknown; passes?: PassPatch; channels?: unknown }): Promise<ShaderInfo> {
    if (!isValidShaderName(name)) throw new Error('名前は英小文字・数字・- _ で付けてください')
    if (this.shaders.some((x) => x.id === name)) throw new Error(`「${name}」はもうあります`)
    const fragPath = join(this.folder, `${name}.frag`)
    try {
      await fs.access(fragPath)
      throw new Error(`「${name}.frag」はもうあります`)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
    }
    await writeTextAtomic(fragPath, source)
    if (meta.passes) await this.writePasses(name, Object.fromEntries(Object.entries(meta.passes).filter(([, v]) => typeof v === 'string')) as PassPatch)
    const json: Record<string, unknown> = {}
    const ch = parseChannelMap(meta.channels)
    if (ch) json.passes = ch
    if (meta.name) json.name = String(meta.name).slice(0, 100)
    if (Array.isArray(meta.tags)) json.tags = meta.tags.filter((t) => typeof t === 'string').slice(0, 30)
    const ps = sanitizeParams(meta.params)
    if (ps && ps.length) json.params = ps
    if (Object.keys(json).length) await writeJsonAtomic(join(this.folder, `${name}.json`), json)
    await this.reload()
    const made = this.shaders.find((x) => x.id === name)
    if (!made) throw new Error('作ったシェーダーを読めませんでした')
    return made
  }

  /** 前の版の一覧（新しい順） */
  async listVersions(id: string, historyDir: string): Promise<ShaderVersion[]> {
    const dir = this.versionDir(id, historyDir)
    let names: string[] = []
    try {
      names = await fs.readdir(dir)
    } catch {
      return []
    }
    const out: ShaderVersion[] = []
    for (const n of names) {
      if (!n.endsWith('.frag')) continue
      const stamp = n.slice(0, -5)
      const d = parseStamp(stamp)
      if (!d) continue
      const st = await fs.stat(join(dir, n)).catch(() => null)
      out.push({ stamp, savedAt: d.toISOString(), bytes: st?.size ?? 0 })
    }
    return out.sort((a, b) => b.stamp.localeCompare(a.stamp))
  }

  /** 前の版の中身（params は残っていれば） */
  async readVersion(id: string, stamp: string, historyDir: string): Promise<{ source: string; params: ShaderParam[] | null; passes: ExtraPasses; channels: ChannelMap | null }> {
    if (!parseStamp(stamp)) throw new Error('版の名前が正しくありません')
    const dir = this.versionDir(id, historyDir)
    const source = await fs.readFile(join(dir, `${stamp}.frag`), 'utf8')
    let params: ShaderParam[] | null = null
    let channels: ChannelMap | null = null
    try {
      const j = JSON.parse(await fs.readFile(join(dir, `${stamp}.json`), 'utf8')) as Record<string, unknown>
      params = sanitizeParams(j.params)
      channels = parseChannelMap(j.passes) ?? null
    } catch {
      // JSON は無いこともある
    }
    const passes: ExtraPasses = {}
    for (const k of EXTRA_PASSES) {
      const v = await fs.readFile(join(dir, `${stamp}.${k}.frag`), 'utf8').catch(() => null)
      if (v !== null) passes[k] = v
    }
    return { source, params, passes, channels }
  }

  private versionDir(id: string, historyDir: string): string {
    // フォルダの外へ出る名前は受け付けない（日本語のファイル名は使える）
    if (!id || id.length > 200 || /[\\/:]|\.\./.test(id)) throw new Error('シェーダーの名前が正しくありません')
    return join(historyDir, id)
  }

  /** 今のファイルを前の版として残し、古い版を消して MAX_SHADER_VERSIONS 件にする */
  private async backup(id: string, fragPath: string, jsonPath: string, historyDir: string, base: string): Promise<void> {
    const dir = this.versionDir(id, historyDir)
    await fs.mkdir(dir, { recursive: true })
    const stamp = versionStamp(new Date())
    await fs.copyFile(fragPath, join(dir, `${stamp}.frag`))
    await fs.copyFile(jsonPath, join(dir, `${stamp}.json`)).catch(() => {})
    // Image 以外のパスも、あれば一緒に残す（name.bufferA.frag → stamp.bufferA.frag）
    for (const k of EXTRA_PASSES) await fs.copyFile(join(this.folder, passFileName(base, k)), join(dir, `${stamp}.${k}.frag`)).catch(() => {})
    const vs = await this.listVersions(id, historyDir)
    for (const v of vs.slice(MAX_SHADER_VERSIONS)) {
      await fs.rm(join(dir, `${v.stamp}.frag`), { force: true })
      await fs.rm(join(dir, `${v.stamp}.json`), { force: true })
      for (const k of EXTRA_PASSES) await fs.rm(join(dir, `${v.stamp}.${k}.frag`), { force: true })
    }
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
    // Image 以外のパスのファイル（name.bufferA.frag など）は、name.frag の組にする（G-2）
    const extra = new Map<string, ExtraPasses>()
    for (const n of names) {
      const p = isShaderFile(n) ? passOfFile(n) : null
      if (!p) continue
      try {
        const src = await fs.readFile(join(this.folder, n), 'utf8')
        const key = p.base.toLowerCase()
        extra.set(key, { ...extra.get(key), [p.pass]: src })
      } catch {
        // 保存の途中などで読めない：次の変更通知で読み直す
      }
    }
    const files = names.filter((n) => isShaderFile(n) && !passOfFile(n)).sort((a, b) => a.localeCompare(b, 'ja'))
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
      const passes = extra.get(basename(fileName, extname(fileName)).toLowerCase())
      // ISF 形式（V-8）：JSON に書いていなければ、パラメータとタグは ISF の頭から
      const isf = parseIsf(source)
      if (isf) {
        if (!meta.params) meta.params = isfParams(isf.header)
        if (!meta.tags) meta.tags = isfMeta(isf.header).tags
      }
      next.push({
        ...(passes ? { passes } : {}),
        ...(meta.passes ? { channels: meta.passes } : {}),
        ...(meta.renderScale !== undefined ? { renderScale: meta.renderScale } : {}),
        ...(meta.upscale ? { upscale: meta.upscale } : {}),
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

/**
 * 同梱のシェーダーのうち、シェーダーフォルダに無いものだけコピーする（SETTINGS の「同梱のシェーダーを足す」）。
 * 同じ名前のファイルがあれば手を付けない。コピーした数を返す
 */
export async function addMissingBundled(target: string, bundled: string): Promise<number> {
  let names: string[] = []
  try {
    names = await fs.readdir(bundled)
  } catch {
    return 0
  }
  const have = new Set((await fs.readdir(target).catch(() => [] as string[])).map((n) => n.toLowerCase()))
  // シェーダー（Image のファイル）が無いものだけ、組のファイル（パス・JSON）ごとコピーする
  const bases = names.filter((n) => isShaderFile(n) && !passOfFile(n) && !have.has(n.toLowerCase())).map((n) => basename(n, extname(n)).toLowerCase())
  let count = 0
  for (const n of names) {
    const p = passOfFile(n)
    const base = (p ? p.base : basename(n, extname(n))).toLowerCase()
    if (!bases.includes(base) || have.has(n.toLowerCase())) continue
    if (!(isShaderFile(n) || n.toLowerCase().endsWith('.json'))) continue
    await fs.copyFile(join(bundled, n), join(target, n))
    if (isShaderFile(n) && !p) count++
  }
  return count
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
