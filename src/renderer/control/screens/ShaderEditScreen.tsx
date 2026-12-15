// GLSL エディタ（E-1〜E-5）。今の音で動く映像を大きく出し、その上にコードを重ねて書く。右の欄で値を見ながら直す
import { useEffect, useMemo, useRef, useState } from 'react'
import { multipliesTime } from '@shared/shaderInfo'
import type { ShaderParam } from '@shared/shader'
import { usesPrevFrame } from '@shared/shader'
import { parseFormattedErrors } from '@shared/shaderEdit'
import { BANDS } from '@shared/analysis'
import { SPECTRUM_BINS, SPECTRUM_MAX_HZ, SPECTRUM_MIN_HZ } from '@shared/spectrum'
import type { CompileResult, ShaderRenderer } from '../../gfx/ShaderRenderer'
import { GlslEditor, type GlslEditorHandle } from '../components/GlslEditor'
import { ShaderPreview, shownTime } from '../components/ShaderPreview'
import { currentBeatClock, DISPLAY_LEAD_SEC, player } from '../state/player'
import { useShaders } from '../state/shaders'
import { beatAt, wallMs } from '@shared/beatClock'
import { MOD_EVERY, MOD_PERIOD, type ParamMod, AUDIO_SOURCES, type AudioSource } from '@shared/paramMod'
import { BUFFER_NAMES, CHANNEL_LABEL, CHANNEL_SOURCES, DEFAULT_CHANNELS, PASS_LABEL, type BufferName, type ChannelSrc, type PassFile, type PassKey } from '@shared/passes'
import { useLibrary } from '../state/library'
import { enterLiveCode, exitLiveCode, liveId, sendToOutput, setAutoSend, useLiveCode } from '../state/liveCode'
import {
  addParam,
  addParamDef,
  addPass,
  closeShaderEditor,
  editCode,
  editParamMods,
  editParamValues,
  isDirty,
  keepMine,
  loadVersion,
  reloadExternal,
  removeParam,
  removePass,
  revertShader,
  saveShader,
  saveShaderAs,
  setChannel,
  setParamDefault,
  setParamMod,
  setParamRange,
  setTab,
  setTabText,
  tabText,
  useShaderEdit,
} from '../state/shaderEdit'
import neonTunnel from '../../../../resources/shaders/neon-tunnel.frag?raw'
import boxCity from '../../../../resources/shaders/box-city.frag?raw'
import foldFractal from '../../../../resources/shaders/fold-fractal.frag?raw'
import neonCity from '../../../../resources/shaders/neon-city.frag?raw'
import trailsImage from '../../../../resources/shaders/trails.frag?raw'
import trailsBufferA from '../../../../resources/shaders/trails.bufferA.frag?raw'
import trailsCommon from '../../../../resources/shaders/trails.common.frag?raw'

/** まるごと入れ替える見本（提案書と同じ）。使うパラメータも一緒に足す。passes があれば、パスもまるごと入れ替える */
const EXAMPLES: { label: string; source: string; params?: ShaderParam[]; group?: '3d'; passes?: { common?: string; bufferA?: string } }[] = [
  {
    label: '輪',
    params: [{ name: 'ringCount', type: 'float', min: 2, max: 24, default: 10 }],
    source: `// 輪：ringCount は右の PARAMS のスライダー
uniform float ringCount;

void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution * 2.0 - 1.0;
  uv.x *= u_resolution.x / u_resolution.y;
  float r = length(uv) / (0.6 + u_bass * 0.8);
  float k = sin(r * ringCount - u_time * 3.0);
  vec3 col = mix(vec3(0.19, 0.38, 0.86), vec3(0.89, 0.34, 0.17), r);
  fragColor = vec4(col * smoothstep(0.6, 1.0, k), 1.0);
}
`,
  },
  {
    label: '拍で光る',
    source: `// 拍で光る：u_beat は拍の頭で 1、すぐ減る
void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution * 2.0 - 1.0;
  uv.x *= u_resolution.x / u_resolution.y;
  float r = length(uv);
  float glow = 0.02 / abs(r - 0.35 - u_beat * 0.25);
  fragColor = vec4(vec3(0.19, 0.38, 0.86) * glow, 1.0);
}
`,
  },
  {
    label: 'スペクトラムの花',
    source: `// スペクトラムの花：角度ごとに周波数の強さを読む（u_spectrum の1行目）
void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution * 2.0 - 1.0;
  uv.x *= u_resolution.x / u_resolution.y;
  float a = abs(atan(uv.y, uv.x)) / 3.14159;
  float s = texture(u_spectrum, vec2(a * 0.6 + 0.01, 0.25)).r;
  float petal = smoothstep(0.01, 0.0, length(uv) - (0.15 + s * 0.75));
  vec3 col = mix(vec3(0.19, 0.38, 0.86), vec3(0.89, 0.34, 0.17), a);
  fragColor = vec4(col * petal, 1.0);
}
`,
  },
  {
    label: '残像',
    source: `// 前のフレーム（u_prev）を少し拡大して薄めると、光が外へ流れる
void main() {
  vec2 uv = gl_FragCoord.xy / u_resolution;
  vec2 c = uv - 0.5;
  c.x *= u_resolution.x / u_resolution.y;
  vec3 prev = texture(u_prev, 0.5 + (uv - 0.5) * 0.982).rgb * 0.95;
  float a = u_time * 1.5;
  float d = length(c - vec2(cos(a), sin(a * 1.3)) * 0.3);
  float dot1 = smoothstep(0.03 + u_beat * 0.04, 0.0, d);
  vec3 col = mix(vec3(0.19, 0.38, 0.86), vec3(0.89, 0.34, 0.17), 0.5 + 0.5 * sin(u_time));
  fragColor = vec4(max(prev, col * dot1 * 1.5), 1.0);
}
`,
  },
  // G-5：3D（レイマーチング）。重いので、保存したら JSON に "renderScale": 0.75 を書くとよい
  { label: 'トンネル', group: '3d', source: neonTunnel },
  { label: '箱の街', group: '3d', source: boxCity },
  { label: 'フラクタル', group: '3d', source: foldFractal, params: [{ name: 'fold', type: 'float', min: 0, max: 1.5, default: 0.5 }] },
  { label: '8小節で場面', group: '3d', source: neonCity },
  { label: '軌跡（Buffer A）', group: '3d', source: trailsImage, passes: { common: trailsCommon, bufferA: trailsBufferA } },
]

/** 3D の部品（G-5）。名前は Inigo Quilez の記事や Shadertoy で広く使われているものに合わせる */
const SNIPPETS_3D: [string, string][] = [
  ['回転 rot', '// main の外に置く\nmat2 rot(float a) { float c = cos(a), s = sin(a); return mat2(c, s, -s, c); }\n'],
  ['カメラ', '// ro：カメラの位置、ta：見る先。rd が画面の点ごとの向き\nvec3 ro = vec3(0.0, 0.0, iTime * 2.0);\nvec3 ta = ro + vec3(0.0, 0.0, 1.0);\nvec3 fw = normalize(ta - ro), rt = normalize(cross(vec3(0.0, 1.0, 0.0), fw)), up = cross(fw, rt);\nvec3 rd = normalize(uv.x * rt + uv.y * up + 1.4 * fw);\n'],
  ['球 sdSphere', '// main の外に置く（距離関数）\nfloat sdSphere(vec3 p, float r) { return length(p) - r; }\n'],
  ['箱 sdBox', '// main の外に置く（距離関数）\nfloat sdBox(vec3 p, vec3 b) { vec3 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0); }\n'],
  ['輪 sdTorus', '// main の外に置く（距離関数）\nfloat sdTorus(vec3 p, vec2 t) { vec2 q = vec2(length(p.xz) - t.x, p.y); return length(q) - t.y; }\n'],
  ['繰り返し', '// 空間を c ごとに繰り返す\nvec3 q = mod(p + 0.5 * c, c) - 0.5 * c;\n'],
  ['なめらかに合わせる smin', '// main の外に置く\nfloat smin(float a, float b, float k) { float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0); return mix(b, a, h) - k * h * (1.0 - h); }\n'],
  ['レイマーチ', '// map(p) が一番近い面までの距離を返すこと\nfloat t = 0.0, glow = 0.0;\nfor (int i = 0; i < 64; i++) {\n  float d = map(ro + rd * t);\n  glow += 0.01 / (0.03 + abs(d));\n  if (d < 0.001 || t > 30.0) break;\n  t += d;\n}\n'],
  ['法線', '// main の外に置く（map の後に）\nvec3 calcNormal(vec3 p) { vec2 e = vec2(0.001, 0.0); return normalize(vec3(map(p + e.xyy) - map(p - e.xyy), map(p + e.yxy) - map(p - e.yxy), map(p + e.yyx) - map(p - e.yyx))); }\n'],
  ['8小節で場面', '// 8 小節ごとに 0,1,2 を繰り返す場面と、4 拍ごとのカメラ（G-3）\nfloat SCN = mod(floor(u_barTime / 8.0), 3.0);\nfloat CAM = mod(floor(u_beatTime / 4.0), 4.0);\n'],
  ['キーの色', '// 曲のキーから作った 3 色（主色・暗い色・明るい色）。つなぎで 2 秒かけて移る\nvec3 col = mix(u_keyColor[1], u_keyColor[0], uv.y);\ncol = mix(col, u_keyColor[2], u_beat * 0.5);\n'],
  ['拍の中で', '// 拍の頭で 0、次の拍の直前で 1\nfloat inBeat = fract(u_beatTime);\n// 小節の中の何拍目か（0〜3）\nfloat beatInBar = mod(floor(u_beatTime), u_beatsPerBar);\n'],
]

/** 入れるとカーソルの位置に入る、よく使う形（E-4） */
const SNIPPETS: [string, string][] = [
  ['中心の座標', 'vec2 uv = (gl_FragCoord.xy * 2.0 - u_resolution) / u_resolution.y;\n'],
  ['拍で光る', 'float glow = 0.02 / abs(length(uv) - 0.3 - u_beat * 0.2);\n'],
  ['低音で広がる', 'float r = length(uv) / (0.6 + u_bass * 0.8);\n'],
  ['極座標', 'float a = atan(uv.y, uv.x);\nfloat r = length(uv);\n'],
  ['スペクトラム', '// x：0〜1（左が低音）\nfloat s = texture(u_spectrum, vec2(x, 0.25)).r;\n'],
  ['波形', '// 0.5 が無音\nfloat w = texture(u_spectrum, vec2(x, 0.75)).r;\n'],
  ['前のフレーム', '// 少し拡大して薄めると、光が外へ流れて消えていく\nvec3 prev = texture(u_prev, 0.5 + (gl_FragCoord.xy / u_resolution - 0.5) * 0.985).rgb * 0.95;\n'],
  ['色（コサイン）', 'vec3 col = 0.5 + 0.5 * cos(6.2831853 * (u_hue + t + vec3(0.0, 0.33, 0.67)));\n'],
  ['ノイズ', '// main の外に置く\nfloat hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }\n'],
]

export function ShaderEditScreen() {
  const st = useShaderEdit()
  const { id, draft, params, external, versions, saving, passes, channels, tab } = st
  const dirty = isDirty(st)
  const shader = useShaders((s) => s.list.find((x) => x.id === id))
  const onAirId = useShaders((s) => s.currentId)
  const live = useLiveCode()
  const liveErr = useShaders((s) => s.errors[liveId()])
  const settings = useLibrary((s) => s.settings)
  const updateSettings = useLibrary((s) => s.updateSettings)
  const [showCode, setShowCode] = useState(true)
  const [chip, setChip] = useState(0.86)
  const code = useMemo(() => editCode({ draft, passes, channels }), [draft, passes, channels])
  const [compiled, setCompiled] = useState(code)
  const [errors, setErrors] = useState<{ line: number | null; message: string; pass: PassFile }[]>([])
  const [liveMsg, setLiveMsg] = useState('')
  const compiledOk = useRef(true)
  const [paused, setPaused] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [resetKey, setResetKey] = useState(0)
  const [saveAs, setSaveAs] = useState<string | null>(null)
  const editor = useRef<GlslEditorHandle>(null)
  // エラーの欄の高さの分だけ、コードの欄を上に縮める（エラーがコードに被らないように）
  const errRef = useRef<HTMLDivElement>(null)
  const [errH, setErrH] = useState(0)
  useEffect(() => {
    const el = errRef.current
    if (!el) return setErrH(0)
    const ro = new ResizeObserver(() => setErrH(Math.round(el.getBoundingClientRect().height)))
    ro.observe(el)
    return () => ro.disconnect()
  })
  // SHADERS のエラーの行から開いたら、その行へ（S-6）
  const gotoLine = useShaderEdit((s) => s.gotoLine)
  useEffect(() => {
    if (gotoLine === null) return
    const t = window.setTimeout(() => {
      editor.current?.gotoLine(gotoLine)
      useShaderEdit.setState({ gotoLine: null })
    }, 50)
    return () => window.clearTimeout(t)
  }, [gotoLine])
  const renderer = useRef<ShaderRenderer | null>(null)

  // 打つのを 0.3 秒止めたらコンパイルする
  useEffect(() => {
    const t = window.setTimeout(() => setCompiled(code), 300)
    return () => window.clearTimeout(t)
  }, [code])

  // LIVE CODE 中は、出力と同じくオートVJのずらし（静かな区間の変化）もかける
  const shift = useShaders((s) => (live.on ? s.paramShift[`live:${id ?? 'new'}`] : undefined))
  const values = useMemo(() => ({ ...editParamValues(params), ...(shift ?? {}) }), [params, shift])
  const mods = useMemo(() => editParamMods(params), [params])
  const pendingSend = useRef(false)
  /** 最後に出力へ送ったコードとパラメータ（同じものを送り直さない） */
  const sentKey = useRef<string | null>(null)
  const onCompile = (r: CompileResult): void => {
    compiledOk.current = r.ok
    setErrors(r.ok ? [] : parseFormattedErrors(r.error))
    // LIVE CODE：Ctrl+Enter を押したときの、コンパイル待ちの送信・止まったら自動で送る。
    // プレビューは一覧が変わるたびに読み直して onCompile を呼ぶので、自動で送るのは中身が変わったときだけ
    // （送ると一覧が変わり、また onCompile が呼ばれて、止まらなくなる）
    if (!useLiveCode.getState().on) return
    if (pendingSend.current) {
      pendingSend.current = false
      doSend(r.ok)
    } else if (useLiveCode.getState().autoSend && r.ok && sendKeyNow() !== sentKey.current) {
      doSend(true)
    }
  }
  const sendKeyNow = (): string => {
    const e = useShaderEdit.getState()
    return JSON.stringify([e.draft, e.passes, e.channels, e.params])
  }
  const doSend = (ok: boolean): void => {
    if (!useLiveCode.getState().on) return
    if (!ok) {
      setLiveMsg('エラーがあるので送りませんでした（出力は直前の映像のまま）')
      return
    }
    if (sendToOutput(true, editor.current?.cursorLine() ?? 0)) sentKey.current = sendKeyNow()
    setLiveMsg(`出力に送りました（${new Date().toLocaleTimeString('ja-JP')}）`)
  }
  /** Ctrl+Enter・SEND：打ったばかりならコンパイルを待ってから送る */
  const runLive = (): void => {
    if (!useLiveCode.getState().on) return
    if (compiled !== code) {
      pendingSend.current = true
      setCompiled(code)
    } else doSend(compiledOk.current)
  }
  const json = useMemo(
    () =>
      JSON.stringify(
        {
          name: shader?.name,
          tags: shader?.tags,
          energyRange: shader?.energyRange,
          ...(shader?.renderScale !== undefined ? { renderScale: shader.renderScale } : {}),
          ...(shader?.upscale ? { upscale: shader.upscale } : {}),
          ...(Object.keys(channels).length ? { passes: channels } : {}),
          params,
        },
        null,
        2,
      ),
    [shader, params, channels],
  )
  const codeTab: PassFile = tab === 'json' ? 'image' : tab
  const tabErrors = errors.filter((e) => e.pass === codeTab)
  const fileBase = (shader?.fileName ?? 'new.frag').replace(/\.\w+$/, '')

  const save = async (): Promise<boolean> => {
    if (id === null) {
      setSaveAs('')
      return false
    }
    return saveShader()
  }
  const onAir = async (): Promise<void> => {
    if (dirty && !(await save())) return
    const cur = useShaderEdit.getState().id
    if (cur) useShaders.getState().select(cur)
  }
  const doSaveAs = async (): Promise<void> => {
    if (saveAs !== null && (await saveShaderAs(saveAs))) setSaveAs(null)
  }

  return (
    <div className="sedit">
      <div className="sedit__bar">
        <button className="btn btn--small" onClick={() => void closeShaderEditor()}>
          ← SHADERS
        </button>
        <span className="mono sedit__name ellipsis">
          EDIT · {shader ? shader.fileName : '新しいシェーダー（未保存）'}
          {dirty && <span className="sedit__dirty"> ● 未保存</span>}
          {id && onAirId === id && <span className="tag sedit__onair">ON AIR</span>}
        </span>
        <span className="sedit__sp" />
        {saveAs !== null ? (
          <span className="btn-group">
            <input
              className="input sedit__saveas"
              autoFocus
              placeholder="ファイル名（例：my-rings）"
              value={saveAs}
              onChange={(e) => setSaveAs(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void doSaveAs()
                else if (e.key === 'Escape') setSaveAs(null)
              }}
            />
            <button className="btn btn--small" onClick={() => void doSaveAs()} disabled={saving}>
              OK
            </button>
            <button className="btn btn--small" onClick={() => setSaveAs(null)}>
              CANCEL
            </button>
          </span>
        ) : (
          <button className="btn btn--small" onClick={() => setSaveAs('')} title="新しいシェーダーとして保存する（複製）">
            SAVE AS
          </button>
        )}
        <button className="btn btn--small" onClick={revertShader} disabled={!dirty || id === null} title="保存してある内容に戻す">
          REVERT
        </button>
        <button className="btn btn--small btn--ink" onClick={() => void save()} disabled={saving || (!dirty && id !== null)} title="保存（Ctrl+S）。書く前に今のファイルを前の版として残す">
          SAVE
        </button>
        <button className={`btn btn--small ${id && onAirId === id ? 'is-on' : ''}`} onClick={() => void onAir()} title="出力に出す（未保存なら保存してから）">
          {dirty ? 'SAVE & ON AIR' : 'ON AIR'}
        </button>
        <button
          className={`btn btn--small sedit__livebtn ${live.on ? 'is-live' : ''}`}
          aria-pressed={live.on}
          onClick={() => {
            if (live.on) {
              exitLiveCode()
              setLiveMsg('')
            } else {
              enterLiveCode()
              setLiveMsg('LIVE CODE 中です。Ctrl+Enter（または SEND）で出力に送ります。オートVJは HOLD')
            }
          }}
          title="書いているコードを出力に直接出すモード（G-7）。保存しなくても送れる"
        >
          {live.on ? '■ LIVE CODE' : '● LIVE CODE'}
        </button>
      </div>

      {live.on && (
        <div className="sedit__live" role="status">
          <button className="btn btn--small btn--ink" onClick={runLive} title="出力に送る（Ctrl+Enter）">
            SEND (Ctrl+Enter)
          </button>
          <label className="small">
            <input type="checkbox" checked={live.autoSend} onChange={(e) => setAutoSend(e.target.checked)} /> 止まったら自動で送る
          </label>
          <span className="sedit__sep" />
          <label className="small" title="出力の映像に、送ったコードを薄く重ねる">
            <input type="checkbox" checked={settings.liveCodeOverlay} onChange={(e) => updateSettings({ liveCodeOverlay: e.target.checked })} /> 出力にコードを重ねる
          </label>
          <label className="small">
            濃さ
            <input type="range" min={0.1} max={0.8} step={0.05} value={settings.liveCodeOpacity} onChange={(e) => updateSettings({ liveCodeOpacity: Number(e.target.value) })} disabled={!settings.liveCodeOverlay} />
          </label>
          <label className="small">
            文字
            <select className="mixselect" value={settings.liveCodeFontPx} onChange={(e) => updateSettings({ liveCodeFontPx: Number(e.target.value) })} disabled={!settings.liveCodeOverlay}>
              {[12, 14, 16, 20, 24, 32].map((v) => (
                <option key={v} value={v}>
                  {v}px
                </option>
              ))}
            </select>
          </label>
          <span className={`mono small sedit__livemsg ${liveErr || liveMsg.startsWith('エラー') ? 'is-bad' : ''}`}>{liveErr ? `出力でエラー（直前の映像のまま）：${liveErr.split('\n')[0]}` : liveMsg}</span>
        </div>
      )}

      {external !== null && (
        <div className="sedit__external" role="alert">
          <span>外のエディタでこのファイルが変更されました。</span>
          <button className="btn btn--small" onClick={reloadExternal}>
            読み直す（今の変更を捨てる）
          </button>
          <button className="btn btn--small" onClick={keepMine}>
            このまま続ける
          </button>
        </div>
      )}

      <div className="sedit__body">
        <div className="sedit__left">
          <div className="sedit__tabs">
            <button className={tab === 'image' ? 'is-on' : ''} onClick={() => setTab('image')} title="Image：画面に出る最後のパス">
              {shader?.fileName ?? 'new.frag'}
            </button>
            {(['common', ...BUFFER_NAMES] as const)
              .filter((k) => passes[k] !== undefined)
              .map((k) => (
                <button key={k} className={tab === k ? 'is-on' : ''} onClick={() => setTab(k)} title={`${PASS_LABEL[k]}（${fileBase}.${k}.frag）`}>
                  {PASS_LABEL[k]}
                  {errors.some((e) => e.pass === k) && <span className="sedit__tabErr"> ●</span>}
                </button>
              ))}
            <AddPassMenu />
            <button className={tab === 'json' ? 'is-on' : ''} onClick={() => setTab('json')} title="PARAMS・iChannel のつなぎ方で決めた内容（保存すると JSON に書く）">
              {fileBase}.json
            </button>
            <span className="sedit__sp" />
            <label>
              <input type="checkbox" checked={showCode} onChange={(e) => setShowCode(e.target.checked)} /> CODE
            </label>
            <label>
              濃さ <input type="range" min={0.3} max={1} step={0.05} value={chip} onChange={(e) => setChip(Number(e.target.value))} />
            </label>
          </div>
          {tab !== 'json' && tab !== 'common' && (Object.keys(passes).some((k) => k !== 'common') || channels[tab]) && <ChannelRow pass={tab} />}
          <div className="sedit__stage">
            <ShaderPreview
              scale={0.75}
              shaderId={id ?? '__new__'}
              source={compiled}
              params={values}
              mods={mods}
              timeScale={paused ? 0 : speed}
              resetKey={resetKey}
              onCompile={onCompile}
              onRenderer={(r) => (renderer.current = r)}
              overlay="texOnly"
              liveFx={false}
              followOutput={live.on}
            />
            <div className="sedit__code" style={{ ['--chip' as string]: chip, bottom: errors.length > 0 ? errH : 0 }} hidden={!showCode}>
              {tab !== 'json' ? (
                <GlslEditor
                  key={tab}
                  ref={editor}
                  value={tabText(st, tab)}
                  onChange={(v) => setTabText(tab, v)}
                  errors={tabErrors}
                  params={params.map((p) => p.name)}
                  onSave={() => void save()}
                  onRun={runLive}
                />
              ) : (
                <GlslEditor value={json} onChange={() => {}} errors={[]} params={[]} onSave={() => void save()} readOnly />
              )}
            </div>
            {errors.length > 0 && (
              <div className="sedit__err mono small" ref={errRef}>
                コンパイルエラー · 直前の映像を出し続けています（行を押すとその行へ）
                {errors.slice(0, 3).map((e, i) => (
                  <button
                    key={i}
                    className="sedit__errline"
                    disabled={e.line === null}
                    onClick={() => {
                      if (e.line === null) return
                      if (e.pass !== tab) setTab(e.pass)
                      const line = e.line
                      window.setTimeout(() => editor.current?.gotoLine(line), e.pass !== tab ? 60 : 0)
                    }}
                  >
                    {e.line !== null ? `${e.pass === 'image' ? '' : PASS_LABEL[e.pass] + ' '}${e.line} 行目：${e.message}` : e.message}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <aside className="sedit__insp">
          <Section title="CLOCK" note="u_time">
            <div className="kv">
              <span className="dim">TIME</span>
              <ClockValue />
              <button className="btn btn--small" onClick={() => setPaused((p) => !p)} title="時間を止める・進める">
                {paused ? '▶' : '❚❚'}
              </button>
              <span className="dim">SPEED</span>
              <input type="range" min={0} max={2} step={0.05} value={speed} onChange={(e) => setSpeed(Number(e.target.value))} />
              <span className="mono">{speed.toFixed(2)}</span>
              <span className="dim">BEAT</span>
              <BeatValue />
              <span />
              <span />
              <span className="small dim">0 秒に戻す</span>
              <button className="btn btn--small" onClick={() => setResetKey((k) => k + 1)}>
                ⟲
              </button>
            </div>
          </Section>
          <Section title="SNIPPETS" note="見本・部品">
            <div className="sedit__pad">
              <div className="small dim">見本（まるごと入れ替え。Ctrl+Z で戻せる）</div>
              <div className="sedit__snips">
                {EXAMPLES.filter((x) => !x.group).map((x) => (
                  <ExampleButton key={x.label} x={x} disabled={tab === 'json'} editor={editor} />
                ))}
              </div>
              <div className="small dim">3D の見本（重い。保存したら "renderScale": 0.75 がおすすめ）</div>
              <div className="sedit__snips">
                {EXAMPLES.filter((x) => x.group === '3d').map((x) => (
                  <ExampleButton key={x.label} x={x} disabled={tab === 'json'} editor={editor} />
                ))}
              </div>
              <div className="small dim">3D の部品</div>
              <div className="sedit__snips">
                {SNIPPETS_3D.map(([label, text]) => (
                  <button key={label} className="btn btn--small" onClick={() => editor.current?.insert(text)} disabled={tab === 'json'}>
                    {label}
                  </button>
                ))}
              </div>
              <div className="small dim">部品（カーソルの位置に入れる）</div>
              <div className="sedit__snips">
                {SNIPPETS.map(([label, text]) => (
                  <button key={label} className="btn btn--small" onClick={() => editor.current?.insert(text)} disabled={tab === 'json'}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </Section>
          <Section title="AUDIO" note="u_bass · u_mid · u_high">
            <AudioGraph />
          </Section>
          <Section title="SPECTRUM" note="u_spectrum">
            <SpectrumStrip />
          </Section>
          <Section title="FEEDBACK" note="u_prev · Buffer" open={usesPrevFrame(draft) || Object.keys(passes).some((k) => k !== 'common')}>
            <div className="kv">
              <span className="dim">状態</span>
              <span className="small">
                {Object.keys(passes).some((k) => k !== 'common') ? 'Buffer を描いている（それぞれ絵2枚を交互に描く）' : usesPrevFrame(draft) ? '使っている（絵2枚を交互に描く）' : '使っていない'}
              </span>
              <button className="btn btn--small" onClick={() => renderer.current?.clearFeedback()}>
                黒に戻す
              </button>
            </div>
          </Section>
          <Section title="PARAMS" note="JSON の params">
            <ParamsPanel params={params} />
          </Section>
          <Section title="VERSIONS" note="保存の前の版" open={false}>
            {id === null ? (
              <p className="small dim sedit__pad">保存すると、次からは保存のたびに前の版が残ります。</p>
            ) : versions.length === 0 ? (
              <p className="small dim sedit__pad">まだありません（保存すると、保存する前の内容が残ります）。</p>
            ) : (
              <ul className="sedit__versions">
                {versions.slice(0, 20).map((v) => (
                  <li key={v.stamp}>
                    <span className="mono small">{new Date(v.savedAt).toLocaleString('ja-JP')}</span>
                    <button className="btn btn--small" onClick={() => void loadVersion(v.stamp)} title="エディタに読み込む（保存するまでファイルは変わらない）">
                      読み込む
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </aside>
      </div>
    </div>
  )
}

/** 見本のボタン。パスを持つ見本は、パスとつなぎ方もまるごと入れ替える */
function ExampleButton({ x, disabled, editor }: { x: (typeof EXAMPLES)[number]; disabled: boolean; editor: React.RefObject<GlslEditorHandle | null> }) {
  return (
    <button
      className="btn btn--small"
      disabled={disabled}
      onClick={() => {
        if (x.passes) {
          useShaderEdit.setState({
            draft: x.source,
            passes: { ...x.passes },
            channels: { image: ['bufferA', 'audio', 'tex0', 'tex1'], bufferA: ['prev', 'audio', 'tex0', 'tex1'] },
            tab: 'image',
          })
        } else editor.current?.replaceAll(x.source)
        for (const p of x.params ?? []) addParamDef(p)
      }}
    >
      {x.label}
    </button>
  )
}

/** パスを足す（Common・Buffer A〜D、G-2）。開いているパスは × で消せる */
function AddPassMenu() {
  const { passes, tab } = useShaderEdit()
  const missing = (['common', ...BUFFER_NAMES] as const).filter((k) => passes[k] === undefined)
  return (
    <>
      {tab !== 'image' && tab !== 'json' && (
        <button className="sedit__tabX" onClick={() => void removePass(tab as BufferName | 'common')} title={`${PASS_LABEL[tab]} を消す`} aria-label={`${PASS_LABEL[tab]} を消す`}>
          ×
        </button>
      )}
      {missing.length > 0 && (
        <select
          className="sedit__addpass"
          value=""
          onChange={(e) => e.target.value && addPass(e.target.value as BufferName | 'common')}
          title="パスを足す（Buffer は自分の前のフレームを読める。Common は全部のパスの頭に付く）"
          aria-label="パスを足す"
        >
          <option value="">＋ パス</option>
          {missing.map((k) => (
            <option key={k} value={k}>
              {PASS_LABEL[k]}
            </option>
          ))}
        </select>
      )}
    </>
  )
}

/** そのパスの iChannel0〜3 に何をつなぐか（JSON の "passes" に書く） */
function ChannelRow({ pass }: { pass: PassKey }) {
  const { channels, passes } = useShaderEdit()
  const cur = channels[pass] ?? DEFAULT_CHANNELS
  // 自分のバッファは「前のフレーム（自分）」と同じなので並べない
  const usable = CHANNEL_SOURCES.filter((c) => c !== pass && (!c.startsWith('buffer') || passes[c as BufferName] !== undefined))
  return (
    <div className="sedit__channels">
      <span className="small dim">{PASS_LABEL[pass]} の入力</span>
      {[0, 1, 2, 3].map((i) => (
        <label key={i} className="small">
          <span className="mono">iChannel{i}</span>
          <select className="mixselect" value={(cur[i] ?? DEFAULT_CHANNELS[i]) === pass ? 'prev' : (cur[i] ?? DEFAULT_CHANNELS[i])} onChange={(e) => setChannel(pass, i, e.target.value as ChannelSrc)}>
            {usable.map((c) => (
              <option key={c} value={c}>
                {c === 'prev' ? '前のフレーム（自分）' : CHANNEL_LABEL[c]}
              </option>
            ))}
          </select>
        </label>
      ))}
    </div>
  )
}

/** いまの拍と小節（u_beatTime・u_barTime。毎フレーム読むので React の state にしない） */
function BeatValue() {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let raf = 0
    const tick = (): void => {
      const lead = DISPLAY_LEAD_SEC - useLibrary.getState().settings.avOffsetMs / 1000
      const b = beatAt(currentBeatClock(), wallMs(), lead)
      const bt = b.beatCount + b.beatPhase
      if (ref.current) ref.current.textContent = `${bt.toFixed(2)} · BAR ${(bt / Math.max(1, b.beatsPerBar)).toFixed(2)}`
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])
  return <span ref={ref} className="mono small" title="u_beatTime · u_barTime" />
}

function Section({ title, note, open = true, children }: { title: string; note: string; open?: boolean; children: React.ReactNode }) {
  return (
    <details className="sedit__sec" open={open}>
      <summary>
        <span>{title}</span>
        <i>{note}</i>
      </summary>
      {children}
    </details>
  )
}

/** いま描いている時間（毎フレーム読むので React の state にしない） */
function ClockValue() {
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let raf = 0
    const tick = (): void => {
      if (ref.current) ref.current.textContent = shownTime.toFixed(2)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])
  return <span ref={ref} className="mono" />
}

/** スペクトラムのグラフに、低音・中音・高音の範囲と強さを重ねる */
function AudioGraph() {
  const canvas = useRef<HTMLCanvasElement>(null)
  const bars = useRef<HTMLDivElement>(null)
  useEffect(() => {
    let raf = 0
    const xOf = (hz: number, w: number): number => (Math.log(hz / SPECTRUM_MIN_HZ) / Math.log(SPECTRUM_MAX_HZ / SPECTRUM_MIN_HZ)) * w
    const tick = (): void => {
      const c = canvas.current
      const a = player.analyzer.latest
      if (c) {
        const w = c.clientWidth
        const h = c.clientHeight
        if (c.width !== w || c.height !== h) {
          c.width = w
          c.height = h
        }
        const g = c.getContext('2d')!
        g.fillStyle = '#0d0d0d'
        g.fillRect(0, 0, w, h)
        const lo = xOf(BANDS.bass[1], w)
        const hi = xOf(BANDS.mid[1], w)
        g.fillStyle = 'rgba(61,107,224,.4)'
        g.fillRect(0, h * (1 - a.bass), lo, h * a.bass)
        g.fillStyle = 'rgba(255,255,255,.16)'
        g.fillRect(lo, h * (1 - a.mid), hi - lo, h * a.mid)
        g.fillStyle = 'rgba(229,96,47,.45)'
        g.fillRect(hi, h * (1 - a.high), w - hi, h * a.high)
        const s = a.spectrum
        if (s) {
          g.strokeStyle = '#f5f5f2'
          g.lineWidth = 1.2
          g.beginPath()
          for (let i = 0; i < SPECTRUM_BINS; i++) {
            const x = (i / (SPECTRUM_BINS - 1)) * w
            const y = h - (s[i] / 255) * h * 0.95
            if (i) g.lineTo(x, y)
            else g.moveTo(x, y)
          }
          g.stroke()
        }
        g.fillStyle = '#bbb'
        g.font = '10px IBM Plex Mono, monospace'
        for (const [x, label] of [[lo, '150'], [hi, '2k']] as const) {
          g.fillRect(x, 0, 1, h)
          g.fillText(label, x + 3, 11)
        }
      }
      const el = bars.current
      if (el) {
        const vals = [a.bass, a.mid, a.high, a.level]
        el.querySelectorAll<HTMLElement>('.sedit__lv').forEach((b, i) => (b.style.width = `${Math.round(Math.min(1, vals[i]) * 100)}%`))
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])
  return (
    <>
      <canvas ref={canvas} className="sedit__graph" />
      <div ref={bars} className="kv">
        {(['BASS', 'MID', 'HIGH', 'LEVEL'] as const).map((n, i) => (
          <FragmentRow key={n} label={n} tone={(['a', 'a', 'b', 'ink'] as const)[i]} hint={['〜150', '〜2k', '2k〜', ''][i]} />
        ))}
      </div>
    </>
  )
}

function FragmentRow({ label, tone, hint }: { label: string; tone: 'a' | 'b' | 'ink'; hint: string }) {
  return (
    <>
      <span className="dim">{label}</span>
      <div className="sedit__lvbox">
        <div className={`sedit__lv is-${tone}`} />
      </div>
      <span className="small dim">{hint}</span>
    </>
  )
}

/** シェーダーに渡す 512×2 の絵そのもの */
function SpectrumStrip() {
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = canvas.current!
    c.width = SPECTRUM_BINS
    c.height = 2
    const g = c.getContext('2d')!
    const img = g.createImageData(SPECTRUM_BINS, 2)
    let raf = 0
    const tick = (): void => {
      const s = player.analyzer.latest.spectrum
      if (s) {
        for (let i = 0; i < s.length; i++) {
          const o = i * 4
          img.data[o] = img.data[o + 1] = img.data[o + 2] = s[i]
          img.data[o + 3] = 255
        }
        g.putImageData(img, 0, 0)
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])
  return (
    <div className="sedit__pad">
      <canvas ref={canvas} className="sedit__strip" />
      <p className="small dim">上：スペクトラム（左が低音）／下：波形</p>
    </div>
  )
}

/** パラメータを拍で動かす（G-6）。段：値を順に進める／波：範囲を行き来する */
const AUDIO_SOURCE_LABEL: Record<AudioSource, string> = { bass: '低音', mid: '中音', high: '高音', level: '音量', energy: '盛り上がり', beat: '拍' }

function ModEditor({ p }: { p: ShaderParam }) {
  const m = p.mod
  const kind = m?.kind ?? 'off'
  const lo = p.min ?? 0
  const hi = p.max ?? 1
  const def = typeof p.default === 'number' ? p.default : lo
  const set = (mod: ParamMod | undefined): void => setParamMod(p.name, mod)
  const draft = useShaderEdit((s) => s.draft)
  const timesTime = useMemo(() => m?.kind === 'audio' && multipliesTime(draft, p.name), [m?.kind, draft, p.name])
  const round = (v: number): number => Math.round(v * 1000) / 1000
  return (
    <div className="sedit__mod small">
      <span className="dim">動かす</span>
      <span className="btn-group">
        {(['off', 'step', 'wave', 'audio'] as const).map((k) => (
          <button
            key={k}
            className={`btn btn--small ${kind === k ? 'is-on' : ''}`}
            onClick={() => set(k === 'off' ? undefined : k === 'step' ? { kind: 'step', values: [def, round(lo + (hi - lo) * 0.75), round(lo + (hi - lo) * 0.25), hi], every: 1, smooth: false } : k === 'wave' ? { kind: 'wave', wave: 'sin', period: 4 } : { kind: 'audio', source: 'bass', amount: 0.5, smooth: 0.15 })}
            title={k === 'step' ? '拍ごとに値を順に進める' : k === 'wave' ? '拍に合わせた波で揺らす' : k === 'audio' ? '低音などの音の大きさで動かす' : undefined}
          >
            {k === 'off' ? '止める' : k === 'step' ? '拍：段' : k === 'wave' ? '拍：波' : '音'}
          </button>
        ))}
      </span>
      {m?.kind === 'step' && (
        <>
          <label>
            間隔
            <select className="mixselect" value={m.every} onChange={(e) => set({ ...m, every: Number(e.target.value) })}>
              {MOD_EVERY.map((v) => (
                <option key={v} value={v}>
                  {v < 1 ? '1/2 拍' : v < 4 ? `${v} 拍` : `${v / 4} 小節`}
                </option>
              ))}
            </select>
          </label>
          <label>
            <input type="checkbox" checked={m.smooth} onChange={(e) => set({ ...m, smooth: e.target.checked })} /> なめらか
          </label>
          <span className="sedit__steps">
            {m.values.map((v, i) => (
              <input
                key={i}
                type="number"
                step="any"
                value={v}
                aria-label={`${i + 1} 段目`}
                onChange={(e) => {
                  const n = Number(e.target.value)
                  if (Number.isFinite(n)) set({ ...m, values: m.values.map((x, j) => (j === i ? n : x)) })
                }}
              />
            ))}
            <button className="icon-btn" onClick={() => m.values.length < 16 && set({ ...m, values: [...m.values, m.values[m.values.length - 1]] })} title="段を足す">
              ＋
            </button>
            <button className="icon-btn" onClick={() => m.values.length > 1 && set({ ...m, values: m.values.slice(0, -1) })} title="最後の段を消す">
              −
            </button>
          </span>
        </>
      )}
      {m?.kind === 'wave' && (
        <>
          <select className="mixselect" value={m.wave} onChange={(e) => set({ ...m, wave: e.target.value as 'sin' | 'saw' | 'square' })} aria-label="波の形">
            <option value="sin">サイン</option>
            <option value="saw">のこぎり</option>
            <option value="square">矩形</option>
          </select>
          <label>
            一周
            <select className="mixselect" value={m.period} onChange={(e) => set({ ...m, period: Number(e.target.value) })}>
              {MOD_PERIOD.map((v) => (
                <option key={v} value={v}>
                  {v < 4 ? `${v} 拍` : `${v / 4} 小節`}
                </option>
              ))}
            </select>
          </label>
          <span className="dim">範囲の中を行き来する</span>
        </>
      )}
      {m?.kind === 'audio' && (
        <>
          <select className="mixselect" value={m.source} onChange={(e) => set({ ...m, source: e.target.value as AudioSource })} aria-label="どの音で">
            {AUDIO_SOURCES.map((s) => (
              <option key={s} value={s}>{AUDIO_SOURCE_LABEL[s]}</option>
            ))}
          </select>
          <label>
            量
            <input type="range" min={-1} max={1} step={0.05} value={m.amount} onChange={(e) => set({ ...m, amount: Number(e.target.value) })} />
            <span className="mono">{m.amount > 0 ? '+' : ''}{Math.round(m.amount * 100)}%</span>
          </label>
          <label>
            なめらか
            <select className="mixselect" value={m.smooth} onChange={(e) => set({ ...m, smooth: Number(e.target.value) })}>
              {[0, 0.05, 0.15, 0.4, 1].map((v) => (
                <option key={v} value={v}>{v === 0 ? 'なし' : `${v} 秒`}</option>
              ))}
            </select>
          </label>
          <span className="dim">初期値から、範囲のこの割合まで動かす（マイナスで下げる）。時間に掛ける値（速さ）を動かすと、映像が飛ぶ</span>
          {timesTime && <span className="tr-warn">このコードでは {p.name} を時間に掛けているので、音で動かすと映像が飛びます（出力は時間が大きいので、もっと飛ぶ）</span>}
        </>
      )}
    </div>
  )
}

/** パラメータ（E-3）。スライダーの値は保存すると JSON の初期値になる */
function ParamsPanel({ params }: { params: ShaderParam[] }) {
  const [name, setName] = useState('')
  const [type, setType] = useState<ShaderParam['type']>('float')
  const toHex = (v: number[]): string => '#' + v.map((x) => Math.round(Math.min(1, Math.max(0, x)) * 255).toString(16).padStart(2, '0')).join('')
  const fromHex = (h: string): number[] => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
  return (
    <div className="sedit__params">
      {params.length === 0 && <p className="small dim sedit__pad">まだありません。下で名前を入れて ＋ を押すと、スライダーと uniform の宣言が足されます。</p>}
      {params.map((p) => (
        <div key={p.name} className="sedit__param">
          <span className="mono small ellipsis" title={p.name}>
            {p.name}
          </span>
          {p.type === 'float' && typeof p.default === 'number' ? (
            <>
              <input type="range" min={p.min ?? 0} max={p.max ?? 1} step={((p.max ?? 1) - (p.min ?? 0)) / 200} value={p.default} onChange={(e) => setParamDefault(p.name, Number(e.target.value))} />
              <span className="mono small">{p.default.toFixed(2)}</span>
            </>
          ) : p.type === 'color' && Array.isArray(p.default) ? (
            <>
              <input type="color" value={toHex(p.default)} onChange={(e) => setParamDefault(p.name, fromHex(e.target.value))} />
              <span />
            </>
          ) : (
            <>
              <input type="checkbox" checked={!!p.default} onChange={(e) => setParamDefault(p.name, e.target.checked)} />
              <span />
            </>
          )}
          <button className="icon-btn" onClick={() => removeParam(p.name)} title="パラメータを消す（コードの uniform の宣言は残る）">
            ×
          </button>
          {p.type === 'float' && (
            <span className="sedit__range small dim">
              範囲
              <input type="number" value={p.min ?? 0} step="any" onChange={(e) => setParamRange(p.name, Number(e.target.value), p.max ?? 1)} />〜
              <input type="number" value={p.max ?? 1} step="any" onChange={(e) => setParamRange(p.name, p.min ?? 0, Number(e.target.value))} />
            </span>
          )}
          {p.type === 'float' && <ModEditor p={p} />}
        </div>
      ))}
      <div className="sedit__addparam">
        <input className="input" placeholder="名前（例：u_glow）" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && addParam(name.trim(), type) && setName('')} />
        <select className="mixselect" value={type} onChange={(e) => setType(e.target.value as ShaderParam['type'])}>
          <option value="float">float</option>
          <option value="color">color</option>
          <option value="bool">bool</option>
        </select>
        <button className="btn btn--small" onClick={() => addParam(name.trim(), type) && setName('')}>
          ＋
        </button>
      </div>
    </div>
  )
}
