import { useEffect, useRef } from 'react'
import { currentMv } from '../state/mv'
import { layerAppear, outputTimeNow } from '../state/outputBridge'
import type { ComponentProps } from 'react'
import { PreviewBoundary } from './PreviewBoundary'
import { onLayerSwap } from '../state/layerSwap'
import { currentKeyColors } from '../state/keyColor'
import { makeUniforms, ShaderRenderer, type CompileResult, type ParamMods, type ParamValues } from '../../gfx/ShaderRenderer'
import { beatAt, wallMs } from '@shared/beatClock'
import { useLibrary } from '../state/library'
import { currentBeatClock, DISPLAY_LEAD_SEC, player } from '../state/player'
import { paramMods, paramValues, useShaders } from '../state/shaders'
import { shaderCode } from '@shared/shader'
import type { ShaderCode } from '@shared/passes'
import { LayerScene } from '../../gfx/LayerScene'
import { currentFx, useLayers } from '../state/layers'
import { effectiveLayers } from '@shared/scene'
import { NO_FX, type Layer } from '@shared/layers'

/**
 * 出力のプレビュー。出力画面と同じシェーダー・同じ解析値で、操作画面の中に小さく描く。
 * 負荷を抑えるため、表示サイズの半分の解像度で描く。
 *
 * canvas はマウントのたびに作り直す。片付けで WebGL のコンテキストを捨てる（loseContext）ので、
 * 同じ canvas を使い回すと、開発時の StrictMode の再マウントで死んだコンテキストを掴んでしまう。
 */
/** いま描いている時間（エディタの CLOCK に出す） */
export let shownTime = 0

function ShaderPreviewInner({
  scale = 0.5,
  shaderId,
  source,
  onCompile,
  onRenderer,
  params,
  timeScale,
  resetKey,
  overlay = 'all',
  layers,
  cues,
  liveFx = true,
  mods,
  followOutput = false,
}: {
  scale?: number
  /** 試し見（S-1）：出力中のものではなく、このシェーダーを描く */
  shaderId?: string
  /** エディタ：保存前のこのコードで描く（shaderId と一緒に使う）。複数のパスならバッファ・Common も */
  source?: string | ShaderCode
  /** エディタ：コンパイルした結果（失敗しても直前の映像を出し続ける） */
  onCompile?: (r: CompileResult) => void
  /** エディタ：描画の部品を受け取る（前のフレームを黒に戻すなど） */
  onRenderer?: (r: ShaderRenderer | null) => void
  /** エディタ：保存前のパラメータの値 */
  params?: ParamValues
  /** エディタ：保存前の、拍で動かすパラメータ（G-6） */
  mods?: ParamMods
  /** エディタ：時間の進む速さ（0 で止める）。無ければオートVJの速さ */
  timeScale?: number
  /** エディタ：変わったら時間を 0 に戻す */
  resetKey?: number
  /** レイヤーと仕上げ。all は出力と同じ、texOnly はシェーダーに渡す画像（u_tex0〜3）だけ（試し見・エディタ） */
  overlay?: 'all' | 'texOnly'
  /** シーンの編集：保存前のレイヤー（無ければ、描いているもの（シーン・シェーダー）に合わせた出力と同じレイヤー） */
  layers?: Layer[]
  /** シーンの編集：「今出す」を押した時刻 */
  cues?: Record<string, number>
  /** 出力の仕上げ（FX）も映す。編集・試し見では false */
  liveFx?: boolean
  /** 時間（u_time）を出力に合わせる（LIVE CODE 中のエディタ。プレビューと出力の映像を同じにする） */
  followOutput?: boolean
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  // 描画の部品は作り直さず、見せるものだけ差し替える
  const want = useRef({ shaderId, source, onCompile, params, mods, timeScale, resetKey, layers, cues, liveFx, followOutput })
  want.current = { shaderId, source, onCompile, params, mods, timeScale, resetKey, layers, cues, liveFx, followOutput }
  const applyRef = useRef<(() => void) | null>(null)
  const syncRef = useRef<(() => void) | null>(null)
  useEffect(() => applyRef.current?.(), [shaderId, source, params, mods])
  useEffect(() => syncRef.current?.(), [layers, cues, liveFx, shaderId])

  useEffect(() => {
    const host = hostRef.current!
    const canvas = document.createElement('canvas')
    canvas.className = 'shader-preview'
    host.appendChild(canvas)

    let renderer: ShaderRenderer
    try {
      renderer = new ShaderRenderer(canvas)
    } catch (e) {
      console.warn('[preview] WebGL2 を使えません', e)
      canvas.remove()
      return
    }
    // レイヤーと仕上げ（出力と同じ値）
    const scene = new LayerScene(overlay)
    renderer.scene = scene
    // 出力のプレビューは、素材の入れ替えも出力と同じに（L-7）
    const unsubSwap = onLayerSwap((r) => {
      if (want.current.liveFx) scene.swap(r)
    })
    const syncScene = (): void => {
      const ly = useLayers.getState()
      const w = want.current
      const st = useLibrary.getState().settings
      const layers = w.layers ?? effectiveLayers(w.shaderId ?? useShaders.getState().currentId, st.scenes, st.layers)
      scene.setLayers(layers)
      // 出力と同じものを映すときは、頭から流す動画の始まりも出力とそろえる
      if (!w.layers && !w.shaderId) scene.setAppear(layerAppear(layers))
      scene.setCues(w.cues ?? ly.cues)
      scene.setNowPlaying(ly.nowPlaying)
      scene.setFx(w.liveFx ? currentFx() : NO_FX)
    }
    syncRef.current = syncScene
    syncScene()
    const unsubLayers = useLayers.subscribe((s, prev) => {
      if (s.mediaEpoch !== prev.mediaEpoch) scene.reload()
      syncScene()
    })
    let shownId: string | null = null
    // apply の中（onCompile など）から一覧が変わって、また apply が呼ばれたときは、その場で呼び直さず
    // 次のフレームで1回だけ呼ぶ（呼び合いが止まらずにスタックがあふれるのを防ぐ）
    let applying = false
    let applyLater = 0
    const apply = (): void => {
      if (applying) {
        if (!applyLater) applyLater = requestAnimationFrame(() => {
          applyLater = 0
          apply()
        })
        return
      }
      applying = true
      try {
        applyNow()
      } finally {
        applying = false
      }
    }
    const applyNow = (): void => {
      const { list, currentId, fadeSec, fadeStyle } = useShaders.getState()
      const w = want.current
      const id = w.shaderId ?? currentId
      const s = list.find((x) => x.id === id)
      if (!s && w.source === undefined) return
      const src = w.source ?? shaderCode(s!)
      // 試し見とエディタはフェードしない。出力のプレビューは出力と同じくフェードする（最初の1回はしない）
      const fade = w.shaderId === undefined && shownId && shownId !== id ? fadeSec : 0
      const r = renderer.setShader(id ?? 'edit', src, fade, w.params ?? paramValues(id ?? ''), w.mods ?? paramMods(s), w.shaderId === undefined ? fadeStyle : 'fade')
      w.onCompile?.(r)
      shownId = id
    }
    applyRef.current = apply
    onRenderer?.(renderer)
    apply()
    const unsub = useShaders.subscribe((s, prev) => {
      apply()
      if (s.currentId !== prev.currentId) syncScene()
    })
    const unsubLib = useLibrary.subscribe((st, prev) => {
      if (st.settings.shaderParams !== prev.settings.shaderParams) apply()
      if (st.settings.scenes !== prev.settings.scenes) apply()
      if (st.settings.layers !== prev.settings.layers || st.settings.scenes !== prev.settings.scenes || st.settings.fxAuto !== prev.settings.fxAuto || st.settings.fxAutoAmount !== prev.settings.fxAutoAmount) syncScene()
    })
    // u_mouse：プレビューの上のマウスの位置（離れても最後の位置のまま。glslCanvas と同じ）。
    // エディタではコードが上に重なるので、canvas ではなく親で受ける
    const area = host.parentElement ?? host
    const onMove = (e: PointerEvent): void => {
      const r = canvas.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) return
      const x = (e.clientX - r.left) / r.width
      const y = 1 - (e.clientY - r.top) / r.height
      if (x < 0 || x > 1 || y < 0 || y > 1) return
      renderer.mouse = [x, y]
    }
    area.addEventListener('pointermove', onMove)
    let time = 0
    let lastReset = want.current.resetKey
    let hue = 0
    let last = performance.now()
    let raf = 0
    const frame = (now: number): void => {
      const dpr = window.devicePixelRatio || 1
      renderer.resize(canvas.clientWidth * dpr * scale, canvas.clientHeight * dpr * scale)
      const lead = DISPLAY_LEAD_SEC - useLibrary.getState().settings.avOffsetMs / 1000
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000))
      last = now
      const look = useShaders.getState().look
      const w = want.current
      if (w.resetKey !== undefined && w.resetKey !== lastReset) {
        lastReset = w.resetKey
        time = 0
      }
      const ot = w.followOutput ? outputTimeNow() : null
      if (ot !== null) {
        // 出力の速さで進め、ずれは少しずつ詰める（大きくずれていたら一度に合わせる）
        time += dt * look.speed
        const d = ot - time
        time += Math.abs(d) > 0.5 ? d : d * 0.15
      } else time += dt * (w.timeScale ?? look.speed)
      shownTime = time
      let d = look.hue - hue
      d -= Math.round(d)
      hue += d * (1 - Math.exp(-dt / 0.7))
      hue -= Math.floor(hue)
      const beat = beatAt(currentBeatClock(), wallMs(), lead)
      renderer.setKeyColors(currentKeyColors())
      scene.setMv(currentMv())
      renderer.render(makeUniforms(time, player.analyzer.latest, beat, hue), beat, wallMs() + lead * 1000)
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => {
      applyRef.current = null
      syncRef.current = null
      onRenderer?.(null)
      cancelAnimationFrame(raf)
      cancelAnimationFrame(applyLater)
      unsub()
      unsubLib()
      unsubLayers()
      unsubSwap()
      area.removeEventListener('pointermove', onMove)
      renderer.dispose()
      canvas.remove()
    }
  }, [scale, overlay])

  return <div ref={hostRef} className="shader-preview" />
}

/** 中で落ちても、画面全体を白くしない */
export function ShaderPreview(props: ComponentProps<typeof ShaderPreviewInner>) {
  return (
    <PreviewBoundary>
      <ShaderPreviewInner {...props} />
    </PreviewBoundary>
  )
}
