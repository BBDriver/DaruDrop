import { useEffect, useRef } from 'react'
import { makeUniforms, ShaderRenderer } from '../../gfx/ShaderRenderer'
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
export function ShaderPreview({ scale = 0.5 }: { scale?: number }) {
  const hostRef = useRef<HTMLDivElement>(null)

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
      const s = list.find((x) => x.id === currentId)
      if (!s) return
      // 最初に描くときはフェードしない
      renderer.setShader(s.id, s.source, shownId && shownId !== s.id ? fadeSec : 0, paramValues(s.id))
      shownId = s.id
    }
    apply()
    const unsub = useShaders.subscribe(apply)
    const unsubLib = useLibrary.subscribe((st, prev) => {
      if (st.settings.shaderParams !== prev.settings.shaderParams) apply()
    })
    let time = 0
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
      time += dt * look.speed
      let d = look.hue - hue
      d -= Math.round(d)
      hue += d * (1 - Math.exp(-dt / 0.7))
      hue -= Math.floor(hue)
      renderer.render(makeUniforms(time, player.analyzer.latest, beatAt(currentBeatClock(), wallMs(), lead), hue))
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => {
      cancelAnimationFrame(raf)
      unsub()
      unsubLib()
      renderer.dispose()
      canvas.remove()
    }
  }, [scale])

  return <div ref={hostRef} className="shader-preview" />
}
