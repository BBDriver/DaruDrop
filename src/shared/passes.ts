// 複数のパス（G-2）。Shadertoy の Buffer A〜D・Common と同じ考え方で、絵を作るパスと仕上げのパス（Image）に分けて書く。
// ファイルは name.frag（Image）・name.bufferA.frag 〜 name.bufferD.frag・name.common.frag。
// 各パスの iChannel0〜3 に何をつなぐかは、同名 JSON の "passes" に書く。

export const BUFFER_NAMES = ['bufferA', 'bufferB', 'bufferC', 'bufferD'] as const
export type BufferName = (typeof BUFFER_NAMES)[number]
/** 描くパス（Image は画面に出る最後のパス） */
export type PassKey = 'image' | BufferName
/** 編集できるもの（Image・Common・Buffer） */
export type PassFile = PassKey | 'common'

/** iChannel につなぐもの。prev は「そのパス自身の前のフレーム」、none は黒 */
export const CHANNEL_SOURCES = ['audio', 'prev', 'bufferA', 'bufferB', 'bufferC', 'bufferD', 'tex0', 'tex1', 'tex2', 'tex3', 'none'] as const
export type ChannelSrc = (typeof CHANNEL_SOURCES)[number]
export type ChannelMap = Partial<Record<PassKey, ChannelSrc[]>>

/** Image 以外のパスのコード */
export type ExtraPasses = Partial<Record<BufferName | 'common', string>>

/** 描くのに要るもの全部（1パスなら image だけ） */
export interface ShaderCode {
  image: string
  common?: string
  buffers?: Partial<Record<BufferName, string>>
  channels?: ChannelMap
}

/** 書かなければ今までどおり：iChannel0 は音、iChannel1 は前のフレーム、2・3 はレイヤーの画像 */
export const DEFAULT_CHANNELS: readonly ChannelSrc[] = ['audio', 'prev', 'tex0', 'tex1']

export const PASS_LABEL: Record<PassFile, string> = {
  image: 'Image',
  common: 'Common',
  bufferA: 'Buffer A',
  bufferB: 'Buffer B',
  bufferC: 'Buffer C',
  bufferD: 'Buffer D',
}

export const CHANNEL_LABEL: Record<ChannelSrc, string> = {
  audio: '音（スペクトラム・波形）',
  prev: '前のフレーム（自分）',
  bufferA: 'Buffer A',
  bufferB: 'Buffer B',
  bufferC: 'Buffer C',
  bufferD: 'Buffer D',
  tex0: '画像 u_tex0',
  tex1: '画像 u_tex1',
  tex2: '画像 u_tex2',
  tex3: '画像 u_tex3',
  none: 'なし（黒）',
}

/** ファイル名から、どのパスのファイルか（name.bufferA.frag → { base: 'name', pass: 'bufferA' }）。Image なら null */
export function passOfFile(fileName: string): { base: string; pass: BufferName | 'common' } | null {
  const m = /^(.+)\.(common|buffer[a-d])\.(frag|glsl|fs)$/i.exec(fileName)
  if (!m) return null
  const k = m[2].toLowerCase()
  const pass = k === 'common' ? 'common' : (('buffer' + k.slice(6).toUpperCase()) as BufferName)
  return { base: m[1], pass }
}

/** パスのファイル名（Image は base.frag） */
export function passFileName(base: string, pass: PassFile, ext = '.frag'): string {
  return pass === 'image' ? `${base}${ext}` : `${base}.${pass}${ext}`
}

/** バッファがあるか（複数のパスで描くか） */
export function isMultiPass(code: ShaderCode): boolean {
  return BUFFER_NAMES.some((b) => !!code.buffers?.[b])
}

/** そのパスの iChannel0〜3（足りない所は既定で埋める。無いバッファは黒にする） */
export function channelsFor(code: ShaderCode, pass: PassKey): ChannelSrc[] {
  const set = code.channels?.[pass] ?? []
  return [0, 1, 2, 3].map((i) => {
    const v = set[i] ?? DEFAULT_CHANNELS[i]
    if ((BUFFER_NAMES as readonly string[]).includes(v) && !code.buffers?.[v as BufferName]) return 'none'
    return v
  })
}

/** JSON の "passes" を読む（型の合わないものは捨てる） */
export function parseChannelMap(v: unknown): ChannelMap | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
  const out: ChannelMap = {}
  for (const k of ['image', ...BUFFER_NAMES] as PassKey[]) {
    const a = (v as Record<string, unknown>)[k]
    if (!Array.isArray(a)) continue
    out[k] = a.slice(0, 4).map((x) => ((CHANNEL_SOURCES as readonly unknown[]).includes(x) ? (x as ChannelSrc) : 'none'))
  }
  return Object.keys(out).length ? out : undefined
}

/** 同じ絵になるかを比べる鍵 */
export function codeKey(code: ShaderCode | string): string {
  return typeof code === 'string' ? code : JSON.stringify([code.image, code.common ?? '', code.buffers ?? {}, code.channels ?? {}])
}

export function toCode(code: ShaderCode | string): ShaderCode {
  return typeof code === 'string' ? { image: code } : code
}
