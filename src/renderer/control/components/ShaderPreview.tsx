import { useEffect, useRef } from 'react'
import { makeUniforms, ShaderRenderer, type CompileResult, type ParamValues } from '../../gfx/ShaderRenderer'
import { beatAt, wallMs } from '@shared/beatClock'
import { useLibrary } from '../state/library'
import { currentBeatClock, DISPLAY_LEAD_SEC, player } from '../state/player'
import { paramValues, useShaders } from '../state/shaders'

/**
 * 出力のプレビュー。出力画面と同じシェーダー・同じ解析値で、操作画面の中に小さく描く。
 * 負荷を抑えるため、表示サイズの半分の解像度で描く。
 *
 * canvas はマウントのたびに作り直す。片付けで WebGL のコンテキストを捨てる（loseContext）ので、
 * 同じ canvas を使い回すと、開発時の StrictMode の再マウントで死んだコンテキストを掴んでしまう。
 */
/** いま描いている時間（エディタの CLOCK に出す） */
export let shownTime = 0

export function ShaderPreview({
  scale = 0.5,
  shaderId,
  source,
  onCompile,
  onRenderer,
  params,
  timeScale,
  resetKey,
}: {
  scale?: number
  /** 試し見（S-1）：出力中のものではなく、このシェーダーを描く */
  shaderId?: string
  /** エディタ：保存前のこのコードで描く（shaderId と一緒に使う） */
  source?: string
  /** エディタ：コンパイルした結果（失敗しても直前の映像を出し続ける） */
  onCompile?: (r: CompileResult) => void
  /** エディタ：描画の部品を受け取る（前のフレームを黒に戻すなど） */
  onRenderer?: (r: ShaderRenderer | null) => void
  /** エディタ：保存前のパラメータの値 */
  params?: ParamValues
  /** エディタ：時間の進む速さ（0 で止める）。無ければオートVJの速さ */
  timeScale?: number
  /** エディタ：変わったら時間を 0 に戻す */
  resetKey?: number
}) {
  const hostRef = useRef<HTMLDivElement>(null)
  // 描画の部品は作り直さず、見せるものだけ差し替える
  const want = useRef({ shaderId, source, onCompile, params, timeScale, resetKey })
  want.current = { shaderId, source, onCompile, params, timeScale, resetKey }
  const applyRef = useRef<(() => void) | null>(null)
  useEffect(() => applyRef.current?.(), [shaderId, source, params])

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
    let shownId: string | null = null
    const apply = (): void => {
      const { list, currentId, fadeSec } = useShaders.getState()
      const w = want.current
      const id = w.shaderId ?? currentId
      const s = list.find((x) => x.id === id)
      if (!s && w.source === undefined) return
      const src = w.source ?? s!.source
      // 試し見とエディタはフェードしない。出力のプレビューは出力と同じくフェードする（最初の1回はしない）
      const fade = w.shaderId === undefined && shownId && shownId !== id ? fadeSec : 0
      const r = renderer.setShader(id ?? 'edit', src, fade, w.params ?? paramValues(id ?? ''))
      w.onCompile?.(r)
      shownId = id
    }
    applyRef.current = apply
    onRenderer?.(renderer)
    apply()
    const unsub = useShaders.subscribe(apply)
    const unsubLib = useLibrary.subscribe((st, prev) => {
      if (st.settings.shaderParams !== prev.settings.shaderParams) apply()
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
      time += dt * (w.timeScale ?? look.speed)
      shownTime = time
      let d = look.hue - hue
      d -= Math.round(d)
      hue += d * (1 - Math.exp(-dt / 0.7))
      hue -= Math.floor(hue)
      renderer.render(makeUniforms(time, player.analyzer.latest, beatAt(currentBeatClock(), wallMs(), lead), hue))
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => {
      applyRef.current = null
      onRenderer?.(null)
      cancelAnimationFrame(raf)
      unsub()
      unsubLib()
      area.removeEventListener('pointermove', onMove)
      renderer.dispose()
      canvas.remove()
    }
  }, [scale])

  return <div ref={hostRef} className="shader-preview" />
}
