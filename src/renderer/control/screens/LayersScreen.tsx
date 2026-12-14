import { useEffect, useState } from 'react'
import { FX_KINDS, MAX_LAYER_TEX, MAX_LAYERS, TEXT_FONTS, type FxKind, type Layer, type LayerBlend, type LayerMotion, type TextLayer, type TextShow } from '@shared/layers'
import { Frame } from '../components/Frame'
import { ShaderPreview } from '../components/ShaderPreview'
import { useLibrary } from '../state/library'
import {
  addImageLayer,
  addTextLayer,
  cueLayer,
  fxDown,
  fxUp,
  moveLayer,
  refreshMedia,
  removeLayer,
  updateLayer,
  useLayers,
} from '../state/layers'
import { useShaders } from '../state/shaders'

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
export const FX_LABEL: Record<FxKind, string> = { flash: 'FLASH', rgb: 'RGB', glitch: 'GLITCH', invert: 'INVERT', strobe: 'STROBE' }

/** LAYERS：シェーダーの上に画像と文字を重ね、全体に仕上げをかける（L-1・L-2・L-4・L-5・V-5） */
export function LayersScreen() {
  const layers = useLibrary((s) => s.settings.layers)
  const selectedId = useLayers((s) => s.selected)
  const media = useLayers((s) => s.media)
  const shaderName = useShaders((s) => s.list.find((x) => x.id === s.currentId)?.name ?? '—')
  const selected = layers.find((l) => l.id === selectedId) ?? null
  const images = media?.files.filter((f) => f.kind === 'image') ?? []
  const full = layers.length >= MAX_LAYERS

  useEffect(() => {
    void refreshMedia()
  }, [])

  return (
    <div className="layers">
      <aside className="layers__list">
        <div className="layers__head">
          <span className="label">LAYERS</span>
          <span className="small dim">上ほど手前 · {layers.length}/{MAX_LAYERS}</span>
        </div>
        <div className="layers__rows">
          {layers.map((l, i) => (
            <div
              key={l.id}
              className={`layer-row ${l.id === selectedId ? 'is-selected' : ''} ${l.visible ? '' : 'is-hidden'}`}
              onClick={() => useLayers.setState({ selected: l.id })}
            >
              <button
                className="btn btn--small layer-row__eye"
                title={l.visible ? '隠す' : '出す'}
                aria-label={`${l.name} を${l.visible ? '隠す' : '出す'}`}
                onClick={(e) => {
                  e.stopPropagation()
                  updateLayer(l.id, { visible: !l.visible })
                }}
              >
                {l.visible ? '●' : '○'}
              </button>
              <span className="tag layer-row__kind">{l.kind === 'image' ? 'IMAGE' : 'TEXT'}</span>
              <span className="layer-row__name ellipsis" title={l.name}>
                {l.name}
                {l.tex >= 0 && <span className="mono small dim"> · u_tex{l.tex}</span>}
              </span>
              <button className="btn btn--small" disabled={i === 0} title="手前へ" onClick={(e) => (e.stopPropagation(), moveLayer(l.id, -1))}>
                ▲
              </button>
              <button className="btn btn--small" disabled={i === layers.length - 1} title="奥へ" onClick={(e) => (e.stopPropagation(), moveLayer(l.id, 1))}>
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
        <div className="layers__add">
          <button className="btn btn--small" disabled={full} onClick={addTextLayer}>
            ＋ TEXT
          </button>
        </div>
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
              画像がありません。素材フォルダに PNG・JPG・WebP を入れて RELOAD を押してください。
              <br />
              <span className="mono">{media?.folder}</span>
            </p>
          ) : (
            images.map((f) => (
              <button key={f.path} className="media-row" disabled={full} onClick={() => addImageLayer(f.path)} title="レイヤーに足す">
                <span className="ellipsis">{f.path}</span>
                <span className="mono small dim">＋</span>
              </button>
            ))
          )}
        </div>
      </aside>

      <section className="layers__center">
        <Frame className="layers__preview">
          <ShaderPreview />
          <span className="layers__corner mono small">PREVIEW · 出力と同じ</span>
        </Frame>
        <FxPads />
        <p className="small dim layers__hint">
          パッドは押している間だけ効きます（キー 1〜5 も同じ。FLASH は押すたびに1回）。AUTO の強さは SETTINGS で変えられます。
        </p>
      </section>

      <aside className="layers__detail">{selected ? <LayerDetail layer={selected} /> : <p className="small dim">左の一覧からレイヤーを選ぶと、ここで設定できます。</p>}</aside>
    </div>
  )
}

/** 仕上げのパッド（押している間だけ効く）と AUTO */
export function FxPads({ compact = false }: { compact?: boolean }) {
  const held = useLayers((s) => s.held)
  const auto = useLibrary((s) => s.settings.fxAuto)
  const lastDropAt = useLayers((s) => s.lastDropAt)
  const [, tick] = useState(0)
  // ドロップの印を少しの間だけ光らせる
  useEffect(() => {
    if (lastDropAt === null) return
    const id = window.setTimeout(() => tick((n) => n + 1), 1600)
    return () => window.clearTimeout(id)
  }, [lastDropAt])
  const dropLit = lastDropAt !== null && performance.timeOrigin + performance.now() - lastDropAt < 1500
  const tail = (
    <>
      <span className={`tag ${dropLit ? 'tag--hot' : 'tag--off'}`} title="ドロップを見分けたときに光る（A-1）">
        DROP
      </span>
      <button
        className={`btn ${compact ? 'btn--small' : ''} ${auto ? 'is-on' : ''}`}
        title="オートVJに任せる：ドロップでフラッシュとグリッチ、拍で少し RGB、つなぎのカットでグリッチ"
        onClick={() => useLibrary.getState().updateSettings({ fxAuto: !auto })}
      >
        AUTO
      </button>
    </>
  )
  return (
    <div className={`fx-pads ${compact ? 'fx-pads--compact' : ''}`}>
      {compact ? (
        // 狭い所（LIVE の右の列）：上の段に見出しと DROP・AUTO、下の段にパッド
        <div className="fx-pads__head">
          <span className="label">FX</span>
          <span className="fx-pads__gap" />
          {tail}
        </div>
      ) : (
        <span className="label">FX</span>
      )}
      {FX_KINDS.map((k, i) => (
        <button
          key={k}
          className={`btn ${compact ? 'btn--small' : ''} fx-pad ${held.includes(k) ? 'is-held' : ''}`}
          title={`キー ${i + 1}`}
          onPointerDown={(e) => {
            ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
            fxDown(k)
          }}
          onPointerUp={() => fxUp(k)}
          onPointerCancel={() => fxUp(k)}
          onKeyDown={(e) => {
            if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
              e.preventDefault()
              e.stopPropagation()
              fxDown(k)
            }
          }}
          onKeyUp={(e) => {
            if (e.key === ' ' || e.key === 'Enter') fxUp(k)
          }}
        >
          {FX_LABEL[k]}
        </button>
      ))}
      {!compact && (
        <>
          <span className="fx-pads__gap" />
          {tail}
        </>
      )}
    </div>
  )
}

function LayerDetail({ layer: l }: { layer: Layer }) {
  const media = useLayers((s) => s.media)
  const fonts = media?.files.filter((f) => f.kind === 'font') ?? []
  const set = (patch: Partial<Layer>): void => updateLayer(l.id, patch)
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
        <span className="label">{l.kind === 'image' ? 'IMAGE' : 'TEXT'}</span>
        <button className="btn btn--small" onClick={() => removeLayer(l.id)}>
          DELETE
        </button>
      </div>
      <label className="params__row">
        <span className="small">名前</span>
        <input className="input" value={l.name} onChange={(e) => set({ name: e.target.value })} />
      </label>
      {l.kind === 'image' ? (
        <div className="mono small dim ellipsis" title={l.file}>
          {l.file}
        </div>
      ) : (
        <TextFields l={l} fonts={fonts.map((f) => f.path)} />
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
          シェーダーで <span className="mono">texture(u_tex{l.tex >= 0 ? l.tex : 0}, uv)</span> と書くと、この{l.kind === 'image' ? '画像' : '文字'}を読めます（uv は左下が 0）。シェーダーに渡すだけで重ねないときは、一覧の ● で隠してください。
        </p>
      </section>
    </div>
  )
}

function TextFields({ l, fonts }: { l: TextLayer; fonts: string[] }) {
  const set = (patch: Partial<TextLayer>): void => updateLayer(l.id, patch)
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
        {l.show === 'manual' && (
          <button className="btn btn--small" onClick={() => cueLayer(l.id)}>
            今出す
          </button>
        )}
      </div>
    </section>
  )
}
