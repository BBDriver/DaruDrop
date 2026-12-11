// 出力画面：シェーダーの映像だけを出す（UIなし）。値はすべて操作画面から MessagePort で届く
import { SILENT_FRAME, type AnalysisFrame } from '@shared/analysis'
import { OUTPUT_PORT_MESSAGE, type FromOutput, type ToOutput } from '@shared/output'
import { makeUniforms, ShaderRenderer } from '../gfx/ShaderRenderer'

const canvas = document.getElementById('out') as HTMLCanvasElement
const renderer = new ShaderRenderer(canvas)

let port: MessagePort | null = null
let analysis: AnalysisFrame = { ...SILENT_FRAME }
let renderScale = 1
const start = performance.now()

function send(msg: FromOutput): void {
  port?.postMessage(msg)
}

function onMessage(msg: ToOutput): void {
  switch (msg.type) {
    case 'frame':
      analysis = msg
      break
    case 'shader': {
      const r = renderer.setShader(msg.id, msg.source)
      send(r.ok ? { type: 'compiled', id: msg.id } : { type: 'compileError', id: msg.id, error: r.error })
      break
    }
    case 'config':
      renderScale = Math.min(1, Math.max(0.25, msg.renderScale))
      break
  }
}

window.addEventListener('message', (ev) => {
  if (ev.source !== window || ev.data?.type !== OUTPUT_PORT_MESSAGE || !ev.ports[0]) return
  port?.close()
  port = ev.ports[0]
  port.onmessage = (e) => onMessage(e.data as ToOutput)
  port.start()
  send({ type: 'ready' })
})

// 全画面の切り替え（キー操作だけ受け付ける。画面には何も出さない）
window.addEventListener('keydown', (e) => {
  if (e.key === 'f' || e.key === 'F') void window.daru.output.setFullscreen()
  else if (e.key === 'Escape') void window.daru.output.setFullscreen(false)
})
window.addEventListener('dblclick', () => void window.daru.output.setFullscreen())

// FPS を数えて1秒ごとに操作画面へ知らせる
let frames = 0
let lastStats = performance.now()

function frame(now: number): void {
  const dpr = window.devicePixelRatio || 1
  renderer.resize(canvas.clientWidth * dpr * renderScale, canvas.clientHeight * dpr * renderScale)
  renderer.render(makeUniforms((now - start) / 1000, analysis))
  frames++
  if (now - lastStats >= 1000) {
    send({
      type: 'stats',
      fps: Math.round((frames * 1000) / (now - lastStats)),
      width: canvas.width,
      height: canvas.height,
    })
    frames = 0
    lastStats = now
  }
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)
