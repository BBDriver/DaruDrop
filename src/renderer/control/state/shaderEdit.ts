// GLSL エディタ（E-1〜E-5）の状態。開いているシェーダー、保存前のコード、パラメータ、外での変更
import { create } from 'zustand'
import type { ShaderParam } from '@shared/shader'
import { addUniformDecl, isValidUniformName, toShaderName, type ShaderVersion } from '@shared/shaderEdit'
import type { ParamMods, ParamValues } from '../../gfx/ShaderRenderer'
import type { ParamMod } from '@shared/paramMod'
import { BUFFER_NAMES, DEFAULT_CHANNELS, type BufferName, type ChannelMap, type ChannelSrc, type ExtraPasses, type PassFile, type PassKey, type ShaderCode } from '@shared/passes'
import { askConfirm } from '../components/ConfirmDialog'
import type { Screen } from '../components/Header'
import { useLibrary } from './library'
import { useShaders } from './shaders'
import { useUi } from './ui'

/** 新しいシェーダーのひな形 */
export const NEW_SHADER_TEMPLATE = `// 新しいシェーダー。u_ で始まる値と、右の PARAMS で足した値が使える
void main() {
  vec2 uv = (gl_FragCoord.xy * 2.0 - u_resolution) / u_resolution.y;
  float r = length(uv);
  float ring = smoothstep(0.02, 0.0, abs(r - 0.4 - u_beat * 0.15));
  vec3 col = 0.5 + 0.5 * cos(6.2831853 * (u_hue + r + vec3(0.0, 0.33, 0.67)));
  fragColor = vec4(col * ring, 1.0);
}
`

/** バッファを足したときのひな形（自分の前のフレームを読んで、少しずつ薄める） */
export const BUFFER_TEMPLATE = `// Buffer：iChannel0 は自分の前のフレーム。描いたものが残っていく
void mainImage(out vec4 c, vec2 f) {
  vec2 uv = f / iResolution.xy;
  vec2 p = (f - 0.5 * iResolution.xy) / iResolution.y;
  vec3 prev = texture(iChannel0, uv).rgb * 0.96;
  vec2 o = vec2(cos(u_beatTime * 0.8), sin(u_beatTime * 1.1)) * 0.3;
  float d = length(p - o);
  vec3 add = vec3(0.3, 0.6, 1.0) * 0.004 / (d * d + 0.002) * (0.3 + u_beat);
  c = vec4(prev + add, 1.0);
}
`

export const COMMON_TEMPLATE = `// Common：全部のパスの頭に付く。よく使う関数をここに書く
mat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }
`

interface ShaderEditState {
  /** 開いているシェーダー。null は保存前の新しいシェーダー */
  id: string | null
  open: boolean
  /** 保存してあるコード（REVERT で戻る先・未保存かの比較） */
  base: string
  draft: string
  /** 保存してあるパラメータと、編集中のパラメータ（default は今のスライダーの値） */
  baseParams: ShaderParam[]
  params: ShaderParam[]
  /** 外のエディタで変更された（未保存の変更があるときだけ聞く） */
  external: string | null
  /** 戻る先の画面 */
  returnTo: Screen
  /** 開いたらこの行へ飛ぶ（S-6。1 始まり）。飛んだら null */
  gotoLine: number | null
  versions: ShaderVersion[]
  saving: boolean
  /** Image 以外のパス（G-2）。保存してあるものと、編集中のもの */
  basePasses: ExtraPasses
  passes: ExtraPasses
  /** 各パスの iChannel0〜3 */
  baseChannels: ChannelMap
  channels: ChannelMap
  /** 開いているタブ */
  tab: PassFile | 'json'
}

export const useShaderEdit = create<ShaderEditState>(() => ({
  id: null,
  open: false,
  base: '',
  draft: '',
  baseParams: [],
  params: [],
  external: null,
  returnTo: 'SHADERS',
  gotoLine: null,
  versions: [],
  saving: false,
  basePasses: {},
  passes: {},
  baseChannels: {},
  channels: {},
  tab: 'image',
}))

const sameParams = (a: ShaderParam[], b: ShaderParam[]): boolean => JSON.stringify(a) === JSON.stringify(b)

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

export function isDirty(s: ShaderEditState = useShaderEdit.getState()): boolean {
  return s.id === null || s.draft !== s.base || !sameParams(s.params, s.baseParams) || !sameJson(s.passes, s.basePasses) || !sameJson(s.channels, s.baseChannels)
}

/** 編集中のコード（プレビュー・LIVE CODE に渡す） */
export function editCode(s: Pick<ShaderEditState, 'draft' | 'passes' | 'channels'>): ShaderCode {
  const buffers: ShaderCode['buffers'] = {}
  for (const b of BUFFER_NAMES) if (s.passes[b] !== undefined) buffers[b] = s.passes[b]
  return { image: s.draft, common: s.passes.common, buffers, channels: Object.keys(s.channels).length ? s.channels : undefined }
}

/** 開いているタブの中身 */
export function tabText(s: ShaderEditState, tab: PassFile = s.tab === 'json' ? 'image' : s.tab): string {
  return tab === 'image' ? s.draft : (s.passes[tab] ?? '')
}

export function setTab(tab: ShaderEditState['tab']): void {
  useShaderEdit.setState({ tab })
}

/** 開いているタブの中身を書き換える */
export function setTabText(tab: PassFile, text: string): void {
  if (tab === 'image') useShaderEdit.setState({ draft: text })
  else useShaderEdit.setState((s) => ({ passes: { ...s.passes, [tab]: text } }))
}

/**
 * パスを足す。バッファを足したときは、そのバッファの iChannel0 を自分（前のフレーム）に、
 * Image の iChannel0 を、まだ決めていなければそのバッファにつなぐ（そのまま描けるように）
 */
export function addPass(name: BufferName | 'common'): void {
  useShaderEdit.setState((s) => {
    if (s.passes[name] !== undefined) return { tab: name }
    const passes = { ...s.passes, [name]: name === 'common' ? COMMON_TEMPLATE : BUFFER_TEMPLATE }
    const channels: ChannelMap = { ...s.channels }
    if (name !== 'common') {
      channels[name] = ['prev', 'audio', 'tex0', 'tex1']
      if (!channels.image) channels.image = [name, 'audio', 'tex0', 'tex1']
    }
    return { passes, channels, tab: name }
  })
}

/** パスを消す（保存するとファイルも消える。消す前の内容は前の版に残る）。そのバッファにつないでいた iChannel は黒にする */
export async function removePass(name: BufferName | 'common'): Promise<void> {
  const ok = await askConfirm({ title: 'REMOVE PASS', message: `${name === 'common' ? 'Common' : name.replace('buffer', 'Buffer ')} を消しますか？保存するとファイルも消えます（消す前の内容は前の版に残ります）。`, okLabel: 'REMOVE', danger: true })
  if (!ok) return
  useShaderEdit.setState((s) => {
    const passes = { ...s.passes }
    delete passes[name]
    const channels: ChannelMap = {}
    for (const [k, v] of Object.entries(s.channels) as [PassKey, ChannelSrc[]][]) {
      if (k === name) continue
      channels[k] = v.map((c) => (c === name ? 'none' : c))
    }
    return { passes, channels, tab: s.tab === name ? 'image' : s.tab }
  })
}

/** パスの iChannel をつなぎ直す */
export function setChannel(pass: PassKey, i: number, src: ChannelSrc): void {
  useShaderEdit.setState((s) => {
    const cur = [...(s.channels[pass] ?? DEFAULT_CHANNELS)]
    while (cur.length < 4) cur.push(DEFAULT_CHANNELS[cur.length])
    cur[i] = src
    return { channels: { ...s.channels, [pass]: cur } }
  })
}

/** 拍で動かすパラメータ（プレビューに渡す） */
export function editParamMods(params: ShaderParam[]): ParamMods {
  const out: ParamMods = {}
  for (const p of params) if (p.type === 'float' && p.mod) out[p.name] = { mod: p.mod, min: p.min ?? 0, max: p.max ?? 1 }
  return out
}

/** パラメータを拍で動かす・やめる（G-6） */
export function setParamMod(name: string, mod: ParamMod | undefined): void {
  useShaderEdit.setState((s) => ({
    params: s.params.map((p) => {
      if (p.name !== name) return p
      const q = { ...p }
      if (mod) q.mod = mod
      else delete q.mod
      return q
    }),
  }))
}

/** 編集中のパラメータの値（プレビューに渡す） */
export function editParamValues(params: ShaderParam[]): ParamValues {
  const out: ParamValues = {}
  for (const p of params) out[p.name] = p.default
  return out
}

/** エディタを開く。id が null なら新しいシェーダー */
export function openShaderEditor(id: string | null, line: number | null = null): void {
  const sh = useShaders.getState().list.find((x) => x.id === id)
  const returnTo = useUi.getState().screen === 'EDITOR' ? useShaderEdit.getState().returnTo : useUi.getState().screen
  const source = sh ? sh.source : NEW_SHADER_TEMPLATE
  const params = sh ? sh.params.map((p) => ({ ...p })) : []
  const passes = { ...(sh?.passes ?? {}) }
  const channels = structuredClone(sh?.channels ?? {})
  useShaderEdit.setState({
    id: sh ? sh.id : null,
    open: true,
    base: source,
    draft: source,
    baseParams: params,
    params: params.map((p) => ({ ...p })),
    basePasses: passes,
    passes: { ...passes },
    baseChannels: channels,
    channels: structuredClone(channels),
    tab: 'image',
    external: null,
    returnTo,
    gotoLine: line,
    versions: [],
    saving: false,
  })
  useUi.getState().setScreen('EDITOR')
  if (sh) void loadVersions()
}

/** 戻る。未保存の変更があれば聞く */
export async function closeShaderEditor(): Promise<void> {
  const s = useShaderEdit.getState()
  if (isDirty(s)) {
    const ok = await askConfirm({ title: 'DISCARD CHANGES', message: '保存していない変更があります。捨てて戻りますか？', okLabel: 'DISCARD', danger: true })
    if (!ok) return
  }
  useShaderEdit.setState({ open: false })
  onEditorClose?.()
  useUi.getState().setScreen(s.returnTo === 'EDITOR' ? 'SHADERS' : s.returnTo)
}

export function setDraft(draft: string): void {
  useShaderEdit.setState({ draft })
}

export async function loadVersions(): Promise<void> {
  const id = useShaderEdit.getState().id
  if (!id) return
  try {
    useShaderEdit.setState({ versions: await window.daru.shaders.versions(id) })
  } catch {
    useShaderEdit.setState({ versions: [] })
  }
}

function toast(msg: string): void {
  useLibrary.setState({ error: msg })
}

/** 保存（Ctrl+S）。新しいシェーダーなら名前を聞く代わりに saveAs を使う */
export async function saveShader(): Promise<boolean> {
  const s = useShaderEdit.getState()
  if (s.saving) return false
  if (s.id === null) return false
  useShaderEdit.setState({ saving: true })
  try {
    // Image 以外のパス：あるものは書き、保存してあったのに消したものは null（ファイルを消す）
    const passPatch: Partial<Record<BufferName | 'common', string | null>> = {}
    for (const k of ['common', ...BUFFER_NAMES] as const) {
      if (s.passes[k] !== undefined) {
        if (s.passes[k] !== s.basePasses[k]) passPatch[k] = s.passes[k]!
      } else if (s.basePasses[k] !== undefined) passPatch[k] = null
    }
    const chChanged = !sameJson(s.channels, s.baseChannels)
    const info = await window.daru.shaders.save(
      s.id,
      s.draft,
      sameParams(s.params, s.baseParams) ? undefined : s.params,
      Object.keys(passPatch).length ? passPatch : undefined,
      chChanged ? (Object.keys(s.channels).length ? s.channels : null) : undefined,
    )
    useShaderEdit.setState({ base: s.draft, baseParams: (info?.params ?? s.params).map((p) => ({ ...p })), basePasses: { ...s.passes }, baseChannels: structuredClone(s.channels), external: null })
    void loadVersions()
    return true
  } catch (e) {
    toast(`保存できませんでした：${(e as Error).message}`)
    return false
  } finally {
    useShaderEdit.setState({ saving: false })
  }
}

/** 名前を付けて保存（新しいシェーダーとして作る）。作ったらそれを開いたことにする */
export async function saveShaderAs(input: string): Promise<boolean> {
  const name = toShaderName(input)
  if (!name) {
    toast('名前は英小文字・数字・- _ で付けてください（例：my-rings）')
    return false
  }
  const s = useShaderEdit.getState()
  useShaderEdit.setState({ saving: true })
  try {
    const info = await window.daru.shaders.create(name, s.draft, { params: s.params, name: input.trim() || name, passes: s.passes, channels: Object.keys(s.channels).length ? s.channels : undefined })
    useShaderEdit.setState({
      id: info.id,
      base: s.draft,
      baseParams: info.params.map((p) => ({ ...p })),
      params: info.params.map((p) => ({ ...p })),
      basePasses: { ...s.passes },
      baseChannels: structuredClone(s.channels),
      external: null,
      versions: [],
    })
    return true
  } catch (e) {
    toast(`作れませんでした：${(e as Error).message}`)
    return false
  } finally {
    useShaderEdit.setState({ saving: false })
  }
}

export function revertShader(): void {
  const s = useShaderEdit.getState()
  useShaderEdit.setState({ draft: s.base, params: s.baseParams.map((p) => ({ ...p })), passes: { ...s.basePasses }, channels: structuredClone(s.baseChannels), external: null, tab: 'image' })
}

/** 前の版をエディタに読み込む（保存するまでファイルは変わらない） */
export async function loadVersion(stamp: string): Promise<void> {
  const id = useShaderEdit.getState().id
  if (!id) return
  try {
    const v = await window.daru.shaders.readVersion(id, stamp)
    useShaderEdit.setState((s) => ({ draft: v.source, params: v.params ? v.params.map((p) => ({ ...p })) : s.params, passes: { ...v.passes }, channels: v.channels ? structuredClone(v.channels) : {}, tab: 'image' }))
  } catch (e) {
    toast(`前の版を読めませんでした：${(e as Error).message}`)
  }
}

/** パラメータを足す（E-3）。uniform の宣言もコードに書き足す */
export function addParam(name: string, type: ShaderParam['type']): boolean {
  const s = useShaderEdit.getState()
  if (!isValidUniformName(name)) {
    toast('パラメータの名前は英字で始まる英数字と _ にしてください（例：u_glow）')
    return false
  }
  if (s.params.some((p) => p.name === name)) {
    toast(`「${name}」はもうあります`)
    return false
  }
  const p: ShaderParam = type === 'color' ? { name, type, default: [1, 0.5, 0.2] } : type === 'bool' ? { name, type, default: true } : { name, type: 'float', min: 0, max: 1, default: 0.5 }
  useShaderEdit.setState({ params: [...s.params, p], draft: addUniformDecl(s.draft, p) })
  return true
}

/** 見本で使うパラメータを足す（もうあれば何もしない。宣言は見本のコードに書いてある） */
export function addParamDef(p: ShaderParam): void {
  useShaderEdit.setState((s) => (s.params.some((x) => x.name === p.name) ? s : { params: [...s.params, { ...p }] }))
}

export function setParamDefault(name: string, value: ShaderParam['default']): void {
  useShaderEdit.setState((s) => ({ params: s.params.map((p) => (p.name === name ? { ...p, default: value } : p)) }))
}

export function setParamRange(name: string, min: number, max: number): void {
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return
  useShaderEdit.setState((s) => ({
    params: s.params.map((p) => (p.name === name ? { ...p, min, max, default: typeof p.default === 'number' ? Math.min(max, Math.max(min, p.default)) : p.default } : p)),
  }))
}

export function removeParam(name: string): void {
  useShaderEdit.setState((s) => ({ params: s.params.filter((p) => p.name !== name) }))
}

/** エディタを閉じたときに呼ぶもの（LIVE CODE を抜ける。循環参照を避けるため外から入れる） */
let onEditorClose: (() => void) | null = null
export function setOnEditorClose(fn: () => void): void {
  onEditorClose = fn
}

/** 外で変更されたとき：未保存の変更が無ければそのまま読み直し、あれば聞く */
useShaders.subscribe((st) => {
  const s = useShaderEdit.getState()
  if (!s.open || !s.id) return
  const sh = st.list.find((x) => x.id === s.id)
  if (!sh || sh.source === s.base) return
  if (s.draft === s.base) useShaderEdit.setState({ base: sh.source, draft: sh.source, external: null })
  else if (sh.source !== s.draft) useShaderEdit.setState({ external: sh.source })
  else useShaderEdit.setState({ base: sh.source, external: null })
})

export function reloadExternal(): void {
  const s = useShaderEdit.getState()
  if (s.external === null) return
  useShaderEdit.setState({ base: s.external, draft: s.external, external: null })
}

export function keepMine(): void {
  const s = useShaderEdit.getState()
  if (s.external === null) return
  // 外の内容を「保存済み」として扱い、自分の変更は未保存のまま残す
  useShaderEdit.setState({ base: s.external, external: null })
}
