import { useEffect, useMemo } from 'react'
import { MAX_LAYER_TEX, MAX_LAYERS, TEXT_FONTS, VIDEO_WARN_COUNT, type FileLayer, type Layer, type LayerBlend, type LayerMotion, type SwapOn, type TextLayer, type TextShow } from '@shared/layers'
import { sceneKey, type ParamValue } from '@shared/scene'
import type { ShaderParam } from '@shared/shader'
import { askConfirm } from '../components/ConfirmDialog'
import { Frame } from '../components/Frame'
import { ShaderPreview } from '../components/ShaderPreview'
import { useLibrary } from '../state/library'
import { refreshMedia, useLayers } from '../state/layers'
import {
  addImageLayer,
  addTextLayer,
  addMvLayer,
  addVideoLayer,
  cueDraftLayer,
  deleteDraft,
  duplicateDraft,
  isDirty,
  moveLayer,
  newSceneDraft,
  openOverlay,
  openScene,
  patchDraft,
  removeLayer,
  revertDraft,
  saveDraft,
  sceneOnAir,
  selectLayer,
  updateLayer,
  useSceneEdit,
  type EditTarget,
} from '../state/sceneEdit'
import { useShaders } from '../state/shaders'
import { VideoCacheBadge } from '../components/VideoCacheBadge'

const BLENDS: [LayerBlend, string][] = [
  ['normal', '普通'],
  ['add', '加算'],
  ['screen', 'スクリーン'],
  ['multiply', '乗算'],
]
const MOTIONS: [LayerMotion, string][] = [
  ['none', 'なし'],
  ['blink', '拍で点滅'],
  ['pulse', '低音で拡大'],
  ['shake', '揺れ'],
  ['glitch', '拍でずれる'],
]
const SHOWS: [TextShow, string][] = [
  ['track', '曲が変わったら（4 秒）'],
  ['every8', '8 小節ごとに 2 小節'],
  ['always', 'ずっと'],
  ['manual', '手で（ボタン）'],
]

/** 下書きを捨ててよいか（未保存なら聞く） */
async function okToLeave(target: EditTarget): Promise<boolean> {
  if (!isDirty(target)) return true
  return askConfirm({ title: '保存していない変更があります', message: '変更を捨てて切り替えますか？', okLabel: '捨てる', danger: true })
}

/** VISUAL › SCENES：シェーダー＋レイヤー＋パラメータを、出力に出さずに作って保存する */
export function ScenesScreen() {
  const scenes = useLibrary((s) => s.settings.scenes)
  const draft = useSceneEdit((s) => s.scene)
  const currentId = useShaders((s) => s.currentId)
  const base = useShaders((s) => s.base)
  useSceneEdit((s) => s.scene?.scene) // 未保存の印を描き直す
  const dirty = isDirty('scene')

  // 最初に開いたときは、出力中のシーンか一番上のシーンを開く
  useEffect(() => {
    if (useSceneEdit.getState().scene) return
    const cur = scenes.find((s) => sceneKey(s.id) === useShaders.getState().currentId) ?? scenes[0]
    if (cur) openScene(cur.id)
  }, [])

  const pick = async (id: string): Promise<void> => {
    if (draft?.scene.id === id) return
    if (await okToLeave('scene')) openScene(id)
  }
  const create = async (): Promise<void> => {
    if (await okToLeave('scene')) newSceneDraft()
  }

  const rows = draft?.isNew ? [...scenes, draft.scene] : scenes
  return (
    <div className="layers">
      <aside className="layers__list">
        <div className="layers__head">
          <span className="label">SCENES</span>
          <button className="btn btn--small" onClick={() => void create()} title="出力中のシェーダーをもとに新しいシーンを作る">
            ＋ NEW
          </button>
        </div>
        <div className="layers__rows">
          {rows.length === 0 && <p className="small dim layers__empty">シーンはまだありません。＋ NEW で、シェーダーに画像や文字を重ねたシーンを作れます。</p>}
          {rows.map((sc) => {
            const isDraft = draft?.scene.id === sc.id
            const shown = isDraft ? draft.scene : sc
            const onAir = currentId === sceneKey(sc.id)
            return (
              <button key={sc.id} className={`scene-row ${isDraft ? 'is-selected' : ''}`} onClick={() => void pick(sc.id)}>
                <span className="scene-row__name ellipsis">
                  {isDraft && dirty && <span className="scene-row__dirty">● </span>}
                  {shown.name}
                </span>
                {onAir && <span className="tag tag--ink">ON AIR</span>}
                <span className="mono small dim ellipsis scene-row__sub">
                  {base.find((b) => b.id === shown.shaderId)?.name ?? `${shown.shaderId}（見つからない）`} · {shown.layers.length} LAYERS
                  {shown.excluded ? ' · EXCLUDED' : ''}
                </span>
              </button>
            )
          })}
        </div>
        <MediaList target="scene" disabled={!draft} />
      </aside>
      {draft ? (
        <Editor target="scene" />
      ) : (
        <section className="layers__center layers__center--empty">
          <p className="small dim">左の一覧からシーンを選ぶか、＋ NEW で作ってください。編集中のものは出力には出ません（ON AIR を押したときだけ出ます）。</p>
        </section>
      )}
    </div>
  )
}

/** VISUAL › OVERLAY：シェーダーだけを出しているとき（とシーンの「既定の重ね」）に重ねるもの */
export function OverlayScreen() {
  const draft = useSceneEdit((s) => s.overlay)
  useEffect(() => {
    if (!useSceneEdit.getState().overlay) openOverlay()
  }, [])
  return (
    <div className="layers">
      <aside className="layers__list">
        <div className="layers__head">
          <span className="label">OVERLAY</span>
        </div>
        <p className="small dim layers__empty">
          シェーダーだけを出しているときに、いつも重ねるもの（テロップ・ロゴなど）。シーンでは「既定の重ねも出す」にしたときに、シーンのレイヤーの上に重なります。
        </p>
        <MediaList target="overlay" disabled={!draft} />
      </aside>
      {draft && <Editor target="overlay" />}
    </div>
  )
}

function MediaList({ target, disabled }: { target: EditTarget; disabled: boolean }) {
  const media = useLayers((s) => s.media)
  const count = useSceneEdit((s) => s[target]?.scene.layers.length ?? 0)
  const images = media?.files.filter((f) => f.kind === 'image' || f.kind === 'video') ?? []
  const videos = useSceneEdit((s) => s[target]?.scene.layers.filter((l) => l.kind === 'video').length ?? 0)
  useEffect(() => {
    void refreshMedia()
  }, [])
  return (
    <>
      <div className="layers__head">
        <span className="label">MEDIA</span>
        <span className="btn-row">
          <button className="btn btn--small" onClick={() => void refreshMedia()} title="素材フォルダを読み直す">
            RELOAD
          </button>
          <button className="btn btn--small" onClick={() => void window.daru.media.openFolder()} title="素材フォルダを開く">
            OPEN
          </button>
        </span>
      </div>
      <div className="layers__media">
        {images.length === 0 ? (
          <p className="small dim">
            素材がありません。素材フォルダに画像（PNG・JPG・WebP）か動画（MP4・WebM）を入れて RELOAD を押してください。
            <br />
            <span className="mono">{media?.folder}</span>
          </p>
        ) : (
          images.map((f) => (
            <button
              key={f.path}
              className="media-row"
              disabled={disabled || count >= MAX_LAYERS}
              onClick={() => (f.kind === 'video' ? addVideoLayer(target, f) : addImageLayer(target, f.path))}
              title={f.kind === 'video' ? `動画をレイヤーに足す${f.bpm ? `（${f.bpm} BPM）` : f.bars ? `（${f.bars} 小節）` : '（等速）'}` : 'レイヤーに足す'}
            >
              <span className="ellipsis">{f.path}</span>
              {f.kind === 'video' && <VideoCacheBadge file={f.path} />}
              <span className="mono small dim">{f.kind === 'video' ? (f.bpm ? `${f.bpm}BPM ` : f.bars ? `${f.bars}BAR ` : '') + 'MOV ＋' : '＋'}</span>
            </button>
          ))
        )}
      </div>
      {videos > VIDEO_WARN_COUNT && <p className="small tr-warn">動画が {videos} 本あります。1080p の動画を 3 本以上流すと重くなることがあります。</p>}
    </>
  )
}

function Editor({ target }: { target: EditTarget }) {
  const d = useSceneEdit((s) => s[target])!
  const selected = useSceneEdit((s) => s.selected[target])
  const cues = useSceneEdit((s) => s.cues)
  const base = useShaders((s) => s.base)
  const onAir = useShaders((s) => s.currentId === sceneKey(d.scene.id))
  const dirty = isDirty(target)
  const sc = d.scene
  const shader = base.find((b) => b.id === sc.shaderId)
  const layer = sc.layers.find((l) => l.id === selected) ?? null
  // プレビューのパラメータ：初期値にシーンの値を重ねる（OVERLAY はシェーダーの保存値のまま）
  const params = useMemo(() => {
    if (target === 'overlay' || !shader) return undefined
    const out: Record<string, ParamValue> = {}
    for (const p of shader.params) out[p.name] = p.default
    return { ...out, ...sc.params }
  }, [target, shader, sc.params])

  // Ctrl+S で保存
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault()
        saveDraft(target)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [target])

  return (
    <>
      <section className="layers__center">
        <div className="scene-bar">
          {target === 'scene' ? (
            <input className="input scene-bar__name" value={sc.name} onChange={(e) => patchDraft('scene', { name: e.target.value })} aria-label="シーンの名前" />
          ) : (
            <span className="label">既定の重ね</span>
          )}
          <label className="scene-bar__shader">
            <span className="label">{target === 'scene' ? 'SHADER' : 'PREVIEW ON'}</span>
            <select
              className="input"
              value={sc.shaderId}
              onChange={(e) => patchDraft(target, { shaderId: e.target.value, ...(target === 'scene' ? { params: {} } : {}) })}
              title={target === 'scene' ? 'このシーンの下に描くシェーダー（変えるとパラメータは初期値に戻る）' : 'プレビューに使うシェーダー（保存しない）'}
            >
              {!shader && <option value={sc.shaderId}>{sc.shaderId}（見つからない）</option>}
              {base.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <span className={`small scene-bar__state ${dirty ? 'is-dirty' : 'dim'}`}>{dirty ? '● 未保存' : d.isNew ? '' : '保存済み'}</span>
          <span className="scene-bar__gap" />
          <button className="btn btn--small" disabled={!dirty} onClick={() => revertDraft(target)} title="保存してある内容に戻す">
            REVERT
          </button>
          <button className="btn btn--small" disabled={!dirty} onClick={() => saveDraft(target)} title="保存する（Ctrl+S）">
            SAVE
          </button>
          {target === 'scene' && (
            <button className={`btn btn--small ${onAir && !dirty ? 'is-on' : 'btn--ink'}`} onClick={sceneOnAir} title="保存して出力に出す">
              {onAir && !dirty ? 'ON AIR' : dirty ? 'SAVE & ON AIR' : 'ON AIR'}
            </button>
          )}
        </div>
        <Frame className="layers__preview">
          <ShaderPreview shaderId={sc.shaderId} params={params} layers={sc.layers} cues={cues} liveFx={false} />
          <span className="layers__corner mono small">PREVIEW · 出力には出ていない{onAir && dirty ? '（出力中のものは保存した内容）' : ''}</span>
        </Frame>
        <LayerList target={target} />
      </section>
      <aside className="layers__detail">
        {layer ? (
          <LayerDetail target={target} layer={layer} />
        ) : target === 'scene' ? (
          <SceneSettings />
        ) : (
          <p className="small dim">レイヤーを選ぶと、ここで設定できます。</p>
        )}
      </aside>
    </>
  )
}

function LayerList({ target }: { target: EditTarget }) {
  const layers = useSceneEdit((s) => s[target]?.scene.layers ?? [])
  const selected = useSceneEdit((s) => s.selected[target])
  const shaderId = useSceneEdit((s) => s[target]?.scene.shaderId)
  const shaderName = useShaders((s) => s.base.find((b) => b.id === shaderId)?.name ?? '—')
  return (
    <div className="layer-list">
      <div className="layers__head layers__head--flat">
        <span className="label">LAYERS</span>
        <span className="small dim">上ほど手前 · {layers.length}/{MAX_LAYERS}</span>
        <span className="scene-bar__gap" />
        <button className="btn btn--small" disabled={layers.length >= MAX_LAYERS} onClick={() => addTextLayer(target)}>
          ＋ TEXT
        </button>
        <button className="btn btn--small" disabled={layers.length >= MAX_LAYERS || layers.some((x) => x.kind === 'mv')} onClick={() => addMvLayer(target)} title="鳴っている曲の MV（TRACKS で曲ごとに選ぶ）">
          ＋ MV
        </button>
        <span className="small dim">画像は左の MEDIA から</span>
      </div>
      {layers.map((l, i) => (
        <div key={l.id} className={`layer-row ${l.id === selected ? 'is-selected' : ''} ${l.visible ? '' : 'is-hidden'}`} onClick={() => selectLayer(target, l.id === selected ? null : l.id)}>
          <button
            className="btn btn--small layer-row__eye"
            title={l.visible ? '隠す' : '出す'}
            aria-label={`${l.name} を${l.visible ? '隠す' : '出す'}`}
            onClick={(e) => {
              e.stopPropagation()
              updateLayer(target, l.id, { visible: !l.visible })
            }}
          >
            {l.visible ? '●' : '○'}
          </button>
          <span className="tag layer-row__kind">{l.kind === 'image' ? 'IMAGE' : l.kind === 'video' ? 'VIDEO' : l.kind === 'mv' ? 'MV' : 'TEXT'}</span>
          <span className="layer-row__name ellipsis" title={l.name}>
            {l.name}
            {l.tex >= 0 && <span className="mono small dim"> · u_tex{l.tex}</span>}
          </span>
          <button className="btn btn--small" disabled={i === 0} title="手前へ" onClick={(e) => (e.stopPropagation(), moveLayer(target, l.id, -1))}>
            ▲
          </button>
          <button className="btn btn--small" disabled={i === layers.length - 1} title="奥へ" onClick={(e) => (e.stopPropagation(), moveLayer(target, l.id, 1))}>
            ▼
          </button>
        </div>
      ))}
      <div className="layer-row is-shader">
        <span />
        <span className="tag tag--ink layer-row__kind">SHADER</span>
        <span className="layer-row__name ellipsis">{shaderName}</span>
        <span className="small dim">いちばん下</span>
      </div>
    </div>
  )
}

/** シーンの設定（レイヤーを選んでいないとき）：パラメータ・既定の重ね・タグ・盛り上がりの範囲 */
function SceneSettings() {
  const sc = useSceneEdit((s) => s.scene!.scene)
  const isNew = useSceneEdit((s) => s.scene!.isNew)
  const shader = useShaders((s) => s.base.find((b) => b.id === sc.shaderId))
  const set = (patch: Parameters<typeof patchDraft>[1]): void => patchDraft('scene', patch)
  const value = (p: ShaderParam): ParamValue => sc.params[p.name] ?? p.default
  const [lo, hi] = sc.energyRange
  return (
    <div className="detail">
      <div className="layers__head layers__head--flat">
        <span className="label">SCENE</span>
        <span className="btn-row">
          <button className="btn btn--small" onClick={duplicateDraft} title="このシーンを複製して編集する（保存するまで増えない）">
            DUPLICATE
          </button>
          <button
            className="btn btn--small"
            onClick={() =>
              void askConfirm({ title: 'シーンを消しますか？', message: `「${sc.name}」を消します。元に戻せません。`, okLabel: '消す', danger: true }).then((ok) => ok && deleteDraft())
            }
          >
            {isNew ? 'DISCARD' : 'DELETE'}
          </button>
        </span>
      </div>
      <p className="small dim">レイヤーを選ぶとレイヤーの設定、もう一度押すとここに戻ります。</p>
      <section className="detail__block">
        <span className="label">PARAMS</span>
        {!shader || shader.params.length === 0 ? (
          <p className="small dim">このシェーダーにはパラメータがありません。</p>
        ) : (
          <div className="params">
            {shader.params.map((p) => {
              const v = value(p)
              return (
                <label key={p.name} className="params__row">
                  <span className="mono small ellipsis" title={p.name}>
                    {p.name}
                  </span>
                  {p.type === 'float' && typeof v === 'number' && (
                    <>
                      <input type="range" min={p.min ?? 0} max={p.max ?? 1} step={((p.max ?? 1) - (p.min ?? 0)) / 200} value={v} onChange={(e) => set({ params: { ...sc.params, [p.name]: Number(e.target.value) } })} />
                      <span className="mono small">{v.toFixed(2)}</span>
                    </>
                  )}
                  {p.type === 'color' && Array.isArray(v) && (
                    <>
                      <input type="color" value={toHex(v)} onChange={(e) => set({ params: { ...sc.params, [p.name]: fromHex(e.target.value) } })} />
                      <span className="mono small">{toHex(v)}</span>
                    </>
                  )}
                  {p.type === 'bool' && (
                    <>
                      <input type="checkbox" checked={!!v} onChange={(e) => set({ params: { ...sc.params, [p.name]: e.target.checked } })} />
                      <span className="mono small">{v ? 'ON' : 'OFF'}</span>
                    </>
                  )}
                </label>
              )
            })}
          </div>
        )}
        <button className="btn btn--small" disabled={Object.keys(sc.params).length === 0} onClick={() => set({ params: {} })}>
          RESET
        </button>
      </section>
      <section className="detail__block">
        <span className="label">OVERLAY</span>
        <label className="params__row">
          <span className="small">既定の重ね</span>
          <input type="checkbox" checked={sc.withDefault} onChange={(e) => set({ withDefault: e.target.checked })} />
          <span className="mono small">{sc.withDefault ? '重ねる' : '重ねない'}</span>
        </label>
        <p className="small dim">VISUAL › OVERLAY のテロップ・ロゴを、このシーンの上にも出すか（プレビューには出ない）</p>
      </section>
      <section className="detail__block">
        <span className="label">AUTO VJ</span>
        <label className="params__row">
          <span className="small">タグ</span>
          <input
            className="input"
            value={sc.tags.join(', ')}
            placeholder="calm, intense など"
            onChange={(e) => set({ tags: e.target.value.split(/[,、\s]+/).filter(Boolean) })}
          />
        </label>
        <label className="params__row">
          <span className="small">盛り上がり MIN</span>
          <input type="range" min={0} max={1} step={0.05} value={lo} onChange={(e) => set({ energyRange: [Math.min(Number(e.target.value), hi), hi] })} />
          <span className="mono small">{lo.toFixed(2)}</span>
        </label>
        <label className="params__row">
          <span className="small">盛り上がり MAX</span>
          <input type="range" min={0} max={1} step={0.05} value={hi} onChange={(e) => set({ energyRange: [lo, Math.max(Number(e.target.value), lo)] })} />
          <span className="mono small">{hi.toFixed(2)}</span>
        </label>
        <label className="params__row">
          <span className="small">オートVJ</span>
          <input type="checkbox" checked={!sc.excluded} onChange={(e) => set({ excluded: !e.target.checked })} />
          <span className="mono small">{sc.excluded ? '選ばない' : '候補'}</span>
        </label>
        <p className="small dim">保存したシーンは、シェーダーと同じようにオートVJの候補になります（SHADERS の一覧にも出ます）。</p>
      </section>
    </div>
  )
}

function LayerDetail({ target, layer: l }: { target: EditTarget; layer: Layer }) {
  const media = useLayers((s) => s.media)
  const fonts = media?.files.filter((f) => f.kind === 'font') ?? []
  const set = (patch: Partial<Layer>): void => updateLayer(target, l.id, patch)
  const range = (key: 'opacity' | 'scale' | 'x' | 'y' | 'rot', label: string, min: number, max: number, step: number) => (
    <label className="params__row">
      <span className="small">{label}</span>
      <input type="range" min={min} max={max} step={step} value={l[key]} onChange={(e) => set({ [key]: Number(e.target.value) } as Partial<Layer>)} />
      <span className="mono small">{key === 'rot' ? `${Math.round(l[key])}°` : l[key].toFixed(2)}</span>
    </label>
  )
  return (
    <div className="detail">
      <div className="layers__head layers__head--flat">
        <span className="label">{l.kind === 'image' ? 'IMAGE' : l.kind === 'video' ? 'VIDEO' : l.kind === 'mv' ? 'MV' : 'TEXT'}</span>
        <span className="btn-row">
          <button className="btn btn--small" onClick={() => selectLayer(target, null)} title={target === 'scene' ? 'シーンの設定に戻る' : '選ぶのをやめる'}>
            ✕
          </button>
          <button className="btn btn--small" onClick={() => removeLayer(target, l.id)}>
            DELETE
          </button>
        </span>
      </div>
      <label className="params__row">
        <span className="small">名前</span>
        <input className="input" value={l.name} onChange={(e) => set({ name: e.target.value })} />
      </label>
      {l.kind === 'mv' ? (
        <p className="small dim">鳴っている曲の MV を、曲の再生位置に合わせて流します。MV は TRACKS の曲ごとに選びます（無い曲では何も出ません）。つなぎの間は、音と同じく2曲の MV が重なって入れ替わります。</p>
      ) : l.kind !== 'text' ? (
        <FileFields target={target} l={l} />
      ) : (
        <TextFields target={target} l={l} fonts={fonts.map((f) => f.path)} />
      )}
      <section className="detail__block">
        <span className="label">見え方</span>
        <div className="params">
          {range('opacity', '不透明度', 0, 1, 0.01)}
          {range('scale', '大きさ', 0.02, 2, 0.01)}
          {range('x', '位置 X', -1, 1, 0.01)}
          {range('y', '位置 Y', -1, 1, 0.01)}
          {range('rot', '回転', -180, 180, 1)}
          <label className="params__row">
            <span className="small">重ね方</span>
            <select className="input" value={l.blend} onChange={(e) => set({ blend: e.target.value as LayerBlend })}>
              {BLENDS.map(([v, n]) => (
                <option key={v} value={v}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <label className="params__row">
            <span className="small">動き</span>
            <select className="input" value={l.motion} onChange={(e) => set({ motion: e.target.value as LayerMotion })}>
              {MOTIONS.map(([v, n]) => (
                <option key={v} value={v}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>
      <section className="detail__block">
        <span className="label">シェーダーへ（L-4）</span>
        <label className="params__row">
          <span className="small">渡す名前</span>
          <select className="input" value={l.tex} onChange={(e) => set({ tex: Number(e.target.value) })}>
            <option value={-1}>渡さない</option>
            {Array.from({ length: MAX_LAYER_TEX }, (_, i) => (
              <option key={i} value={i}>
                u_tex{i}
                {i === 0 ? '（iChannel2）' : i === 1 ? '（iChannel3）' : ''}
              </option>
            ))}
          </select>
        </label>
        <p className="small dim">
          シェーダーで <span className="mono">texture(u_tex{l.tex >= 0 ? l.tex : 0}, uv)</span> と書くと、この{l.kind === 'image' ? '画像' : l.kind === 'video' ? '動画' : l.kind === 'mv' ? 'MV' : '文字'}を読めます（uv は左下が 0）。シェーダーに渡すだけで重ねないときは、一覧の ● で隠してください。
        </p>
      </section>
    </div>
  )
}

/** 画像・動画の素材（L-3・L-7） */
function FileFields({ target, l }: { target: EditTarget; l: FileLayer }) {
  const media = useLayers((s) => s.media)
  const set = (patch: Partial<FileLayer>): void => updateLayer(target, l.id, patch)
  const same = media?.files.filter((f) => f.kind === l.kind && f.path !== l.file) ?? []
  return (
    <section className="detail__block">
      <span className="label">素材</span>
      <div className="mono small dim ellipsis" title={l.file}>
        {l.file}
      </div>
      {l.kind === 'video' && (
        <div className="params">
          <label className="params__row">
            <span className="small">出たとき</span>
            <select className="input" value={l.restart ? 'restart' : 'continue'} onChange={(e) => set({ restart: e.target.value === 'restart' } as Partial<FileLayer>)}>
              <option value="restart">頭から流す</option>
              <option value="continue">続きから流す</option>
            </select>
          </label>
          <p className="small dim">
            {l.meta.bpm ? `${l.meta.bpm} BPM の動画として、曲の BPM に合わせた速さで流します。` : l.meta.bars ? `${l.meta.bars} 小節で一周する動画として、曲の拍に合わせた速さで流します。` : '等速で流します。動画と同じ名前の .json に { "bpm": 128 } か { "bars": 4 } と書くと、曲の拍に合わせます（足し直すと読みます）。'}
          </p>
        </div>
      )}
      <div className="params">
        <label className="params__row">
          <span className="small">入れ替え</span>
          <select className="input" value={l.swapOn} onChange={(e) => set({ swapOn: e.target.value as SwapOn })}>
            <option value="off">しない</option>
            <option value="switch">オートVJの切り替えごと</option>
            <option value="rise">盛り上がり・ドロップのとき</option>
          </select>
        </label>
      </div>
      {l.swapOn !== 'off' && (
        <div className="swap-list">
          <span className="small dim">順に入れ替える素材（{l.alts.length} 件）</span>
          {same.length === 0 && <p className="small dim">同じ種類の素材が、素材フォルダにほかにありません。</p>}
          {same.map((f) => (
            <label key={f.path} className="swap-list__row small">
              <input type="checkbox" checked={l.alts.includes(f.path)} onChange={(e) => set({ alts: e.target.checked ? [...l.alts, f.path].slice(0, 16) : l.alts.filter((x) => x !== f.path) })} />
              <span className="ellipsis">{f.path}</span>
            </label>
          ))}
        </div>
      )}
    </section>
  )
}

function TextFields({ target, l, fonts }: { target: EditTarget; l: TextLayer; fonts: string[] }) {
  const set = (patch: Partial<TextLayer>): void => updateLayer(target, l.id, patch)
  return (
    <section className="detail__block">
      <span className="label">文字</span>
      <div className="params">
        <label className="params__row">
          <span className="small">文字</span>
          <input className="input" value={l.text} onChange={(e) => set({ text: e.target.value })} />
        </label>
        <p className="small dim">
          <span className="mono">{'{title} {artist} {bpm} {key} {playlist}'}</span> は鳴っている曲の情報になります
        </p>
        <label className="params__row">
          <span className="small">フォント</span>
          <select className="input" value={l.font} onChange={(e) => set({ font: e.target.value })}>
            {TEXT_FONTS.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
            {fonts.map((f) => (
              <option key={f} value={`media:${f}`}>
                素材：{f}
              </option>
            ))}
            {!TEXT_FONTS.includes(l.font as never) && !fonts.some((f) => `media:${f}` === l.font) && <option value={l.font}>{l.font}</option>}
          </select>
        </label>
        <label className="params__row">
          <span className="small">太さ</span>
          <select className="input" value={l.weight} onChange={(e) => set({ weight: Number(e.target.value) })}>
            <option value={400}>普通</option>
            <option value={700}>太字</option>
          </select>
        </label>
        <label className="params__row">
          <span className="small">色</span>
          <input type="color" value={l.color} onChange={(e) => set({ color: e.target.value })} />
          <span className="mono small">{l.color}</span>
        </label>
        <label className="params__row">
          <span className="small">黒い帯</span>
          <input type="checkbox" checked={l.bg} onChange={(e) => set({ bg: e.target.checked })} />
          <span className="mono small">{l.bg ? 'ON' : 'OFF'}</span>
        </label>
        <label className="params__row">
          <span className="small">左をそろえる</span>
          <input type="checkbox" checked={l.alignLeft} onChange={(e) => set({ alignLeft: e.target.checked })} />
          <span className="mono small">{l.alignLeft ? '左' : '中央'}</span>
        </label>
        <label className="params__row">
          <span className="small">出し方</span>
          <select className="input" value={l.show} onChange={(e) => set({ show: e.target.value as TextShow })}>
            {SHOWS.map(([v, n]) => (
              <option key={v} value={v}>
                {n}
              </option>
            ))}
          </select>
        </label>
        {(l.show === 'manual' || l.show === 'track') && (
          <button className="btn btn--small" onClick={() => cueDraftLayer(l.id)} title="プレビューで今出す（出力には出ない）">
            プレビューで今出す
          </button>
        )}
      </div>
    </section>
  )
}

function toHex(rgb: number[]): string {
  return '#' + rgb.slice(0, 3).map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('')
}

function fromHex(hex: string): number[] {
  const n = parseInt(hex.slice(1), 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}
