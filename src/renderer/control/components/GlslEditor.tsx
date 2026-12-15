// GLSL のコードエディタ（CodeMirror 6）。映像の上に重ねて使うので、地は透明で行ごとに白い帯を敷く（E-1・E-2）
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { basicSetup } from 'codemirror'
import { EditorView, keymap, Decoration, type DecorationSet } from '@codemirror/view'
import { EditorState, StateEffect, StateField, type Extension, Prec } from '@codemirror/state'
import { cpp } from '@codemirror/lang-cpp'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { autocompletion, type Completion, type CompletionContext } from '@codemirror/autocomplete'
import { setDiagnostics, type Diagnostic } from '@codemirror/lint'
import { indentWithTab } from '@codemirror/commands'
import { tags as t } from '@lezer/highlight'

/** シェーダーに渡している値（候補に説明付きで出す） */
const UNIFORMS: [string, string, string][] = [
  ['u_time', 'float', '時間（秒）。オートVJが速さを変えることがある'],
  ['u_resolution', 'vec2', '描く大きさ（ピクセル）'],
  ['u_bass', 'float', '低音の強さ 0〜1（〜150Hz）'],
  ['u_mid', 'float', '中音の強さ 0〜1（150Hz〜2kHz）'],
  ['u_high', 'float', '高音の強さ 0〜1（2kHz〜）'],
  ['u_level', 'float', '全体の音量 0〜1'],
  ['u_beat', 'float', '拍の頭で 1 になり、すぐ減る'],
  ['u_beatPhase', 'float', '拍の中の位置 0〜1'],
  ['u_bpm', 'float', 'いまの BPM'],
  ['u_energy', 'float', '盛り上がり 0〜1（数十秒でならした値）'],
  ['u_hue', 'float', '色相のずれ 0〜1 周（オートVJが静かな区間で動かす）'],
  ['u_timeDelta', 'float', '前のフレームからの秒'],
  ['u_frame', 'int', '描いたフレームの数'],
  ['u_date', 'vec4', '年・月・日・0時からの秒'],
  ['u_spectrum', 'sampler2D', 'スペクトラム（y=0.25）と波形（y=0.75）。x は 0〜1'],
  ['u_prev', 'sampler2D', '前のフレームの絵（書くと残像を作れる）'],
  ['u_mouse', 'vec2', 'マウスの位置（px。プレビューの上）'],
  ['u_tex0', 'sampler2D', 'LAYERS で「u_tex0」に渡した画像・文字（iChannel2）。uv は左下が 0'],
  ['u_tex1', 'sampler2D', 'LAYERS で「u_tex1」に渡した画像・文字（iChannel3）'],
  ['u_tex2', 'sampler2D', 'LAYERS で「u_tex2」に渡した画像・文字'],
  ['u_tex3', 'sampler2D', 'LAYERS で「u_tex3」に渡した画像・文字'],
  ['u_beatTime', 'float', '曲の1拍目から数えた拍（端数あり）。floor で何拍目、fract で拍の中'],
  ['u_barTime', 'float', '曲の1拍目から数えた小節（端数あり）。floor(u_barTime / 8.0) で 8 小節ごとの場面'],
  ['u_beatsPerBar', 'float', '1小節の拍の数（ふつう 4）'],
  ['u_keyColor', 'vec3[3]', '曲のキーの 3 色（主色・暗い色・明るい色。V-6）'],
  ['iChannelResolution', 'vec3[4]', 'iChannel0〜3 の大きさ（px）'],
  ['fragColor', 'vec4', '出す色（out）'],
]
const GLSL_WORDS = 'texture mix smoothstep step clamp fract floor ceil mod abs sign min max length distance dot cross normalize reflect sin cos tan asin acos atan pow exp log sqrt inversesqrt radians degrees gl_FragCoord vec2 vec3 vec4 ivec2 mat2 mat3 float int bool uniform const if else for return void'.split(' ')

export interface GlslEditorHandle {
  /** カーソルの位置に入れる（スニペット） */
  insert(text: string): void
  /** 中身をまるごと入れ替える（Ctrl+Z で戻せる） */
  replaceAll(text: string): void
  focus(): void
  /** その行（1 始まり）へカーソルを移して見せる（S-6） */
  gotoLine(line: number): void
  /** カーソルのある行（0 始まり） */
  cursorLine(): number
}

const setErrorLines = StateEffect.define<number[]>()
const errorLineField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    deco = deco.map(tr.changes)
    for (const e of tr.effects) {
      if (!e.is(setErrorLines)) continue
      const lines = [...new Set(e.value)].filter((n) => n >= 1 && n <= tr.state.doc.lines).sort((a, b) => a - b)
      deco = Decoration.set(lines.map((n) => Decoration.line({ class: 'cm-errLine' }).range(tr.state.doc.line(n).from)))
    }
    return deco
  },
  provide: (f) => EditorView.decorations.from(f),
})

/** 白い帯の上で読みやすい色（デッキAの青・Bのオレンジ・墨） */
const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.modifier], color: '#0b1f66', fontWeight: '600' },
  { tag: [t.typeName, t.standard(t.typeName)], color: '#c2410c' },
  { tag: [t.number, t.bool], color: '#9a3412' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: '#6b6b66', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: '#3d6be0' },
  { tag: [t.processingInstruction, t.macroName], color: '#7c3aed' },
  { tag: [t.string], color: '#166534' },
  { tag: [t.operator, t.punctuation, t.bracket], color: '#333' },
])

const theme = EditorView.theme({
  '&': { height: '100%', backgroundColor: 'transparent', fontSize: '13px' },
  '&.cm-focused': { outline: 'none' },
  // 行の高さは 1px 単位でぴったり 20px（帯の 3px〜18px と合わせる。端数があると帯の間がそろわない）
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '20px !important' },
  '.cm-line, .cm-gutterElement': { lineHeight: '20px', height: '20px' },
  '.cm-content': { padding: '10px 0', caretColor: 'var(--b-mid)' },
  // 帯は文字の高さ（15px）だけにして、行の高さ 20px との差の 5px から映像が見えるようにする
  '.cm-line': {
    width: 'fit-content',
    minWidth: '1ch',
    padding: '0 6px',
    color: '#111',
    '--cl': 'rgba(255,255,255,var(--chip, .86))',
    background: 'linear-gradient(to bottom, transparent 3px, var(--cl) 3px, var(--cl) 18px, transparent 18px)',
  },
  '.cm-activeLine': { backgroundColor: 'transparent', '--cl': 'var(--meter)' },
  '.cm-errLine': { '--cl': '#ffd3cf', boxShadow: 'inset 3px 0 0 #d8261c' },
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none' },
  '.cm-gutterElement': { color: '#666' },
  '.cm-lineNumbers .cm-gutterElement': {
    padding: '0 6px',
    margin: '0 4px 0 0',
    '--cl': 'rgba(255,255,255,var(--chip, .86))',
    background: 'linear-gradient(to bottom, transparent 3px, var(--cl) 3px, var(--cl) 18px, transparent 18px)',
  },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', '--cl': 'var(--meter)', color: '#111' },
  '.cm-foldGutter .cm-gutterElement': { backgroundColor: 'transparent', color: '#ddd' },
  // 選んだところ：ふつうは帯の下に描かれて隠れるので、帯の上に乗算で重ねる（文字の黒はそのまま残る）
  '.cm-selectionLayer': { zIndex: '1 !important', mixBlendMode: 'multiply' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { background: '#9dbaf5 !important' },
  '.cm-content ::selection': { backgroundColor: 'transparent !important' },
  '.cm-cursor': { borderLeftColor: 'var(--b-mid)', borderLeftWidth: '2px' },
  '.cm-matchingBracket': { backgroundColor: 'var(--a-outer) !important', outline: '1px solid var(--a-mid)' },
  '.cm-tooltip': { border: '1px solid #111', backgroundColor: '#fff', fontFamily: 'var(--font-mono)' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: '#111', color: '#fff' },
  '.cm-completionDetail': { color: '#888', marginLeft: '8px', fontStyle: 'normal' },
  '.cm-panels': { backgroundColor: '#fff', borderColor: '#111', fontFamily: 'var(--font-mono)' },
  '.cm-searchMatch': { backgroundColor: 'rgba(255,224,138,.9)' },
})

export const GlslEditor = forwardRef<
  GlslEditorHandle,
  {
    value: string
    onChange: (v: string) => void
    errors: { line: number | null; message: string }[]
    /** 候補に出すパラメータの名前 */
    params: string[]
    onSave: () => void
    /** Ctrl+Enter（LIVE CODE で出力に送る） */
    onRun?: () => void
    readOnly?: boolean
  }
>(function GlslEditor({ value, onChange, errors, params, onSave, onRun, readOnly = false }, ref) {
  const host = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const latest = useRef({ onChange, onSave, onRun, params })
  latest.current = { onChange, onSave, onRun, params }

  useImperativeHandle(ref, () => ({
    insert(text) {
      const v = view.current
      if (!v) return
      const sel = v.state.selection.main
      v.dispatch({ changes: { from: sel.from, to: sel.to, insert: text }, selection: { anchor: sel.from + text.length }, scrollIntoView: true })
      v.focus()
    },
    replaceAll(text) {
      const v = view.current
      if (!v) return
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text }, selection: { anchor: 0 }, scrollIntoView: true })
      v.focus()
    },
    focus() {
      view.current?.focus()
    },
    gotoLine(line) {
      const v = view.current
      if (!v) return
      const l = v.state.doc.line(Math.min(Math.max(1, line), v.state.doc.lines))
      v.dispatch({ selection: { anchor: l.from, head: l.to }, effects: EditorView.scrollIntoView(l.from, { y: 'center' }) })
      v.focus()
    },
    cursorLine() {
      const v = view.current
      return v ? v.state.doc.lineAt(v.state.selection.main.head).number - 1 : 0
    },
  }))

  useEffect(() => {
    const complete = (ctx: CompletionContext) => {
      const w = ctx.matchBefore(/[A-Za-z_][A-Za-z0-9_]*/)
      if (!w || (w.from === w.to && !ctx.explicit)) return null
      const options: Completion[] = [
        ...UNIFORMS.map(([label, type, info]) => ({ label, detail: type, info, type: 'variable', boost: 2 })),
        ...latest.current.params.map((label) => ({ label, detail: 'param', info: '右の PARAMS で足した値', type: 'variable', boost: 3 })),
        ...GLSL_WORDS.map((label) => ({ label, type: 'keyword' })),
      ]
      return { from: w.from, options, validFor: /^[A-Za-z0-9_]*$/ }
    }
    const extensions: Extension[] = [
      basicSetup,
      cpp(),
      syntaxHighlighting(highlight),
      theme,
      errorLineField,
      autocompletion({ override: [complete], icons: false }),
      Prec.highest(keymap.of([
        indentWithTab,
        { key: 'Mod-s', preventDefault: true, run: () => (latest.current.onSave(), true) },
        { key: 'Mod-Enter', preventDefault: true, run: () => (latest.current.onRun?.(), !!latest.current.onRun) },
      ])),
      EditorState.tabSize.of(2),
      EditorState.readOnly.of(readOnly),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) latest.current.onChange(u.state.doc.toString())
      }),
    ]
    const v = new EditorView({ parent: host.current!, state: EditorState.create({ doc: value, extensions }) })
    view.current = v
    return () => {
      v.destroy()
      view.current = null
    }
    // 作り直すのは読み取り専用の切り替えのときだけ（中身は下の effect で合わせる）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly])

  // 外から中身が変わったとき（REVERT・前の版・外での変更）
  useEffect(() => {
    const v = view.current
    if (!v) return
    const cur = v.state.doc.toString()
    if (cur !== value) v.dispatch({ changes: { from: 0, to: cur.length, insert: value } })
  }, [value])

  // エラーの行と印
  useEffect(() => {
    const v = view.current
    if (!v) return
    const doc = v.state.doc
    const diags: Diagnostic[] = errors
      .filter((e) => e.line !== null && e.line >= 1 && e.line <= doc.lines)
      .map((e) => {
        const l = doc.line(e.line!)
        return { from: l.from, to: Math.max(l.from, l.to), severity: 'error', message: e.message }
      })
    v.dispatch(setDiagnostics(v.state, diags))
    v.dispatch({ effects: setErrorLines.of(errors.filter((e) => e.line !== null).map((e) => e.line!)) })
  }, [errors, value])

  return <div ref={host} className="glsl-editor" />
})
