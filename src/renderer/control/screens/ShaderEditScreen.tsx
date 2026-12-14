// GLSL エディタ（E-1〜E-5）。今の音で動く映像を大きく出し、その上にコードを重ねて書く。右の欄で値を見ながら直す
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ShaderParam } from '@shared/shader'
import { usesPrevFrame } from '@shared/shader'
import { parseFormattedErrors } from '@shared/shaderEdit'
import { BANDS } from '@shared/analysis'
import { SPECTRUM_BINS, SPECTRUM_MAX_HZ, SPECTRUM_MIN_HZ } from '@shared/spectrum'
import type { CompileResult, ShaderRenderer } from '../../gfx/ShaderRenderer'
import { GlslEditor, type GlslEditorHandle } from '../components/GlslEditor'
import { ShaderPreview, shownTime } from '../components/ShaderPreview'
import { player } from '../state/player'
import { useShaders } from '../state/shaders'
import {
  addParam,
  addParamDef,
  closeShaderEditor,
  editParamValues,
  isDirty,
  keepMine,
  loadVersion,
  reloadExternal,
  removeParam,
  revertShader,
  saveShader,
  saveShaderAs,
  setDraft,
  setParamDefault,
  setParamRange,
  useShaderEdit,
} from '../state/shaderEdit'

/** まるごと入れ替える見本（提案書と同じ）。使うパラメータも一緒に足す */
const EXAMPLES: { label: string; source: string; params?: ShaderParam[] }[] = [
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
  const { id, draft, params, external, versions, saving } = useShaderEdit()
  const dirty = isDirty(useShaderEdit())
  const shader = useShaders((s) => s.list.find((x) => x.id === id))
  const onAirId = useShaders((s) => s.currentId)
  const [tab, setTab] = useState<'frag' | 'json'>('frag')
  const [showCode, setShowCode] = useState(true)
  const [chip, setChip] = useState(0.86)
  const [compiled, setCompiled] = useState(draft)
  const [errors, setErrors] = useState<{ line: number | null; message: string }[]>([])
  const [paused, setPaused] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [resetKey, setResetKey] = useState(0)
  const [saveAs, setSaveAs] = useState<string | null>(null)
  const editor = useRef<GlslEditorHandle>(null)
  const renderer = useRef<ShaderRenderer | null>(null)

  // 打つのを 0.3 秒止めたらコンパイルする
  useEffect(() => {
    const t = window.setTimeout(() => setCompiled(draft), 300)
    return () => window.clearTimeout(t)
  }, [draft])

  const values = useMemo(() => editParamValues(params), [params])
  const onCompile = (r: CompileResult): void => setErrors(r.ok ? [] : parseFormattedErrors(r.error))
  const json = useMemo(() => JSON.stringify({ name: shader?.name, tags: shader?.tags, energyRange: shader?.energyRange, params }, null, 2), [shader, params])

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
      </div>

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
            <button className={tab === 'frag' ? 'is-on' : ''} onClick={() => setTab('frag')}>
              {shader?.fileName ?? 'new.frag'}
            </button>
            <button className={tab === 'json' ? 'is-on' : ''} onClick={() => setTab('json')} title="PARAMS で決めた内容（保存すると JSON の params に書く）">
              {(shader?.fileName ?? 'new.frag').replace(/\.\w+$/, '')}.json
            </button>
            <span className="sedit__sp" />
            <label>
              <input type="checkbox" checked={showCode} onChange={(e) => setShowCode(e.target.checked)} /> CODE
            </label>
            <label>
              濃さ <input type="range" min={0.3} max={1} step={0.05} value={chip} onChange={(e) => setChip(Number(e.target.value))} />
            </label>
          </div>
          <div className="sedit__stage">
            <ShaderPreview
              scale={0.75}
              shaderId={id ?? '__new__'}
              source={compiled}
              params={values}
              timeScale={paused ? 0 : speed}
              resetKey={resetKey}
              onCompile={onCompile}
              onRenderer={(r) => (renderer.current = r)}
              overlay="texOnly"
              liveFx={false}
            />
            <div className="sedit__code" style={{ ['--chip' as string]: chip }} hidden={!showCode}>
              {tab === 'frag' ? (
                <GlslEditor ref={editor} value={draft} onChange={setDraft} errors={errors} params={params.map((p) => p.name)} onSave={() => void save()} />
              ) : (
                <GlslEditor value={json} onChange={() => {}} errors={[]} params={[]} onSave={() => void save()} readOnly />
              )}
            </div>
            {errors.length > 0 && (
              <div className="sedit__err mono small">
                コンパイルエラー · 直前の映像を出し続けています
                {errors.slice(0, 3).map((e, i) => (
                  <div key={i}>{e.line !== null ? `${e.line} 行目：${e.message}` : e.message}</div>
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
                {EXAMPLES.map((x) => (
                  <button
                    key={x.label}
                    className="btn btn--small"
                    disabled={tab !== 'frag'}
                    onClick={() => {
                      editor.current?.replaceAll(x.source)
                      for (const p of x.params ?? []) addParamDef(p)
                    }}
                  >
                    {x.label}
                  </button>
                ))}
              </div>
              <div className="small dim">部品（カーソルの位置に入れる）</div>
              <div className="sedit__snips">
                {SNIPPETS.map(([label, text]) => (
                  <button key={label} className="btn btn--small" onClick={() => editor.current?.insert(text)} disabled={tab !== 'frag'}>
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
          <Section title="FEEDBACK" note="u_prev" open={usesPrevFrame(draft)}>
            <div className="kv">
              <span className="dim">状態</span>
              <span className="small">{usesPrevFrame(draft) ? '使っている（絵2枚を交互に描く）' : '使っていない'}</span>
              <button className="btn btn--small" onClick={() => renderer.current?.clearFeedback()} disabled={!usesPrevFrame(draft)}>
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
