// LIVE CODE（G-7）。エディタで書いているコードを、出力に直接出す。
// 入るとオートVJは HOLD（勝手に切り替わらない）。Ctrl+Enter（または SEND）で出力に送る。
// エラーのときは送らず、出力は直前の映像のまま。送ったコードは出力の映像に薄く重ねる（設定で消せる）。
import { create } from 'zustand'
import type { ShaderInfo } from '@shared/shader'
import { useAutoVj } from './autoVj'
import { useLibrary } from './library'
import { sendLiveCode } from './outputBridge'
import { isLiveKey, useShaders } from './shaders'
import { setOnEditorClose, tabText, useShaderEdit } from './shaderEdit'

interface LiveCodeState {
  on: boolean
  /** 打つのを止めてコンパイルが通ったら、自動で送る */
  autoSend: boolean
  /** 最後に送ったときの、重ねたコードの行（変わった行を光らせるため） */
  /** いま出力に重ねているコードの行 */
  sentLines: string[]
  /** パスごとの、前に送った（入ったときの）コード。変わった行を光らせるのに使う */
  sentByTab: Partial<Record<string, string[]>>
  /** 最後に送った時刻（表示用） */
  sentAt: number | null
  /** 入る前の HOLD（抜けたら戻す） */
  holdBefore: boolean
}

export const useLiveCode = create<LiveCodeState>(() => ({ on: false, autoSend: false, sentLines: [], sentByTab: {}, sentAt: null, holdBefore: false }))

/** 出力に出すときの id（live:<元の id>） */
export function liveId(): string {
  return `live:${useShaderEdit.getState().id ?? 'new'}`
}

export function enterLiveCode(): void {
  if (useLiveCode.getState().on) return
  const holdBefore = useAutoVj.getState().hold
  useAutoVj.setState({ hold: true })
  // 入ったときのコードを「前に送ったもの」にしておき、最初の送信から書き換えた行を光らせる
  const e = useShaderEdit.getState()
  const sentByTab: Partial<Record<string, string[]>> = { image: e.draft.split('\n') }
  for (const [k, v] of Object.entries(e.passes)) if (v !== undefined) sentByTab[k] = v.split('\n')
  useLiveCode.setState({ on: true, holdBefore, sentLines: [], sentByTab, sentAt: null })
}

/** 抜ける。出力は最後に送った映像のまま（オートVJが次に切り替えるまで）。HOLD は入る前に戻す */
export function exitLiveCode(): void {
  const s = useLiveCode.getState()
  if (!s.on) return
  useLiveCode.setState({ on: false })
  useAutoVj.setState({ hold: s.holdBefore })
  const keep = useLibrary.getState().settings.liveCodeKeep
  if (!keep || !isLiveKey(useShaders.getState().currentId)) sendLiveCode(null)
}

export function setAutoSend(on: boolean): void {
  useLiveCode.setState({ autoSend: on })
}

/**
 * 出力に送る。cursorLine は重ねるコードで見せたい行（カーソルのある行）。
 * 試し見のコンパイルが通っていないときは送らない（false を返す）
 */
export function sendToOutput(previewOk: boolean, cursorLine = 0): boolean {
  if (!useLiveCode.getState().on || !previewOk) return false
  const e = useShaderEdit.getState()
  const base = useShaders.getState().base.find((x) => x.id === e.id)
  const id = liveId()
  const info: ShaderInfo = {
    ...(base ?? { fileName: 'live.frag', filePath: '', tags: [], energyRange: [0, 1] as [number, number], favorite: false, metaError: null, mtimeMs: 0 }),
    id,
    name: 'LIVE CODE',
    source: e.draft,
    params: e.params.map((p) => ({ ...p })),
    passes: { ...e.passes },
    channels: Object.keys(e.channels).length ? structuredClone(e.channels) : undefined,
    excluded: true,
    mtimeMs: Date.now(),
  }
  const sh = useShaders.getState()
  sh.setLive(info)
  if (sh.currentId !== id) sh.select(id, true, 0)
  // 重ねるコード：開いているタブのコード。前に送ったものから変わった行を光らせる
  const st = useLibrary.getState().settings
  const text = tabText(e)
  const lines = text.split('\n')
  const tab = e.tab === 'json' ? 'image' : e.tab
  const prev = useLiveCode.getState().sentByTab[tab] ?? []
  const changed = lines.map((l, i) => (l !== prev[i] ? i : -1)).filter((i) => i >= 0)
  useLiveCode.setState((s) => ({ sentLines: lines, sentByTab: { ...s.sentByTab, [tab]: lines }, sentAt: Date.now() }))
  if (st.liveCodeOverlay) sendLiveCode({ text, changed, focusLine: cursorLine, opacity: st.liveCodeOpacity, fontPx: st.liveCodeFontPx })
  else sendLiveCode(null)
  return true
}

let started = false
/** 設定（重ねる・濃さ・大きさ）が変わったら、重ねているコードを出し直す */
export function startLiveCode(): void {
  if (started) return
  started = true
  setOnEditorClose(exitLiveCode)
  // LIVE CODE を抜けて、出力が別のシェーダーに変わったら、一覧から LIVE CODE を外す
  useShaders.subscribe((s) => {
    if (s.live && !isLiveKey(s.currentId) && !useLiveCode.getState().on) s.setLive(null)
  })
  useLibrary.subscribe((s, prev) => {
    const a = s.settings
    const b = prev.settings
    if (a.liveCodeOverlay === b.liveCodeOverlay && a.liveCodeOpacity === b.liveCodeOpacity && a.liveCodeFontPx === b.liveCodeFontPx) return
    const lc = useLiveCode.getState()
    if (!lc.on || lc.sentAt === null || !isLiveKey(useShaders.getState().currentId)) return
    if (!a.liveCodeOverlay) sendLiveCode(null)
    else sendLiveCode({ text: lc.sentLines.join('\n'), changed: [], focusLine: 0, opacity: a.liveCodeOpacity, fontPx: a.liveCodeFontPx })
  })
}
