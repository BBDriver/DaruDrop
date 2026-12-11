import { useEffect, useRef } from 'react'
import { makeUniforms, ShaderRenderer } from '../../gfx/ShaderRenderer'
import { player } from '../state/player'
import { useShaders } from '../state/shaders'

/**
 * 出力のプレビュー。出力画面と同じシェーダー・同じ解析値で、操作画面の中に小さく描く。
 * 負荷を抑えるため、表示サイズの半分の解像度で描く。
 */
export function ShaderPreview({ scale = 0.5 }: { scale?: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current!
    let renderer: ShaderRenderer
    try {
      renderer = new ShaderRenderer(canvas)
    } catch (e) {
      console.warn('[preview] WebGL2 を使えません', e)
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
      renderer.render(makeUniforms((now - start) / 1000, player.analyzer.latest))
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => {
      cancelAnimationFrame(raf)
      unsub()
      renderer.dispose()
    }
  }, [scale])

  return <canvas ref={canvasRef} className="shader-preview" />
}
