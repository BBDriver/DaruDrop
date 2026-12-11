import { useEffect, useRef } from 'react'
import { makeUniforms, ShaderRenderer } from '../../gfx/ShaderRenderer'
import { beatAt, wallMs } from '@shared/beatClock'
import { useLibrary } from '../state/library'
import { currentBeatClock, DISPLAY_LEAD_SEC, player } from '../state/player'
import { useShaders } from '../state/shaders'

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
    const apply = (): void => {
      const { list, currentId } = useShaders.getState()
      const s = list.find((x) => x.id === currentId)
      if (s) renderer.setShader(s.id, s.source)
    }
    apply()
    const unsub = useShaders.subscribe(apply)
    const start = performance.now()
    let raf = 0
    const frame = (now: number): void => {
      const dpr = window.devicePixelRatio || 1
      renderer.resize(canvas.clientWidth * dpr * scale, canvas.clientHeight * dpr * scale)
      const lead = DISPLAY_LEAD_SEC - useLibrary.getState().settings.avOffsetMs / 1000
      renderer.render(makeUniforms((now - start) / 1000, player.analyzer.latest, beatAt(currentBeatClock(), wallMs(), lead)))
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => {
      cancelAnimationFrame(raf)
      unsub()
      renderer.dispose()
      canvas.remove()
    }
  }, [scale])

  return <div ref={hostRef} className="shader-preview" />
}
