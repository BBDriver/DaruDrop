// GLSL エディタ（E-1〜E-5）の状態。開いているシェーダー、保存前のコード、パラメータ、外での変更
import { create } from 'zustand'
import type { ShaderParam } from '@shared/shader'
import { addUniformDecl, isValidUniformName, toShaderName, type ShaderVersion } from '@shared/shaderEdit'
import type { ParamValues } from '../../gfx/ShaderRenderer'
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
  versions: ShaderVersion[]
  saving: boolean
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
  versions: [],
  saving: false,
}))

const sameParams = (a: ShaderParam[], b: ShaderParam[]): boolean => JSON.stringify(a) === JSON.stringify(b)

export function isDirty(s: ShaderEditState = useShaderEdit.getState()): boolean {
  return s.id === null || s.draft !== s.base || !sameParams(s.params, s.baseParams)
}

/** 編集中のパラメータの値（プレビューに渡す） */
export function editParamValues(params: ShaderParam[]): ParamValues {
  const out: ParamValues = {}
  for (const p of params) out[p.name] = p.default
  return out
}

/** エディタを開く。id が null なら新しいシェーダー */
export function openShaderEditor(id: string | null): void {
  const sh = useShaders.getState().list.find((x) => x.id === id)
  const returnTo = useUi.getState().screen === 'EDITOR' ? useShaderEdit.getState().returnTo : useUi.getState().screen
  const source = sh ? sh.source : NEW_SHADER_TEMPLATE
  const params = sh ? sh.params.map((p) => ({ ...p })) : []
  useShaderEdit.setState({ id: sh ? sh.id : null, open: true, base: source, draft: source, baseParams: params, params: params.map((p) => ({ ...p })), external: null, returnTo, versions: [], saving: false })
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
    const info = await window.daru.shaders.save(s.id, s.draft, sameParams(s.params, s.baseParams) ? undefined : s.params)
    useShaderEdit.setState({ base: s.draft, baseParams: (info?.params ?? s.params).map((p) => ({ ...p })), external: null })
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
    const info = await window.daru.shaders.create(name, s.draft, { params: s.params, name: input.trim() || name })
    useShaderEdit.setState({ id: info.id, base: s.draft, baseParams: info.params.map((p) => ({ ...p })), params: info.params.map((p) => ({ ...p })), external: null, versions: [] })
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
  useShaderEdit.setState({ draft: s.base, params: s.baseParams.map((p) => ({ ...p })), external: null })
}

/** 前の版をエディタに読み込む（保存するまでファイルは変わらない） */
export async function loadVersion(stamp: string): Promise<void> {
  const id = useShaderEdit.getState().id
  if (!id) return
  try {
    const v = await window.daru.shaders.readVersion(id, stamp)
    useShaderEdit.setState((s) => ({ draft: v.source, params: v.params ? v.params.map((p) => ({ ...p })) : s.params }))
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
