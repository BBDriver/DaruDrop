// 出力画面：シェーダーの映像だけを出す（ウィンドウ表示のときだけ上に細い帯）。値はすべて操作画面から MessagePort で届く
import '@fontsource/ibm-plex-mono/400.css'
// 文字のレイヤー（L-2）で使うフォント（操作画面と同じもの）
import '@fontsource/ibm-plex-mono/500.css'
import '@fontsource/space-grotesk/400.css'
import '@fontsource/space-grotesk/700.css'
import '@fontsource/noto-sans-jp/400.css'
import '@fontsource/noto-sans-jp/700.css'
import { SILENT_FRAME, type AnalysisFrame } from '@shared/analysis'
import { beatAt, wallMs, type BeatClock } from '@shared/beatClock'
import { OUTPUT_PORT_MESSAGE, type FromOutput, type ToOutput } from '@shared/output'
import { makeUniforms, ShaderRenderer } from '../gfx/ShaderRenderer'
import { LayerScene } from '../gfx/LayerScene'

const canvas = document.getElementById('out') as HTMLCanvasElement
const renderer = new ShaderRenderer(canvas)
/** 重ねるレイヤーと仕上げ（値は操作画面から届く） */
const scene = new LayerScene()
renderer.scene = scene

let port: MessagePort | null = null
let analysis: AnalysisFrame = { ...SILENT_FRAME }
let renderScale = 1
let clock: BeatClock | null = null
/** 音と映像のズレ補正（ms、＋で映像を遅らせる） */
let avOffsetMs = 0
/** オートVJの見た目の調整。hue は目標へゆっくり寄せ、speed は時間の進み方を変える */
let hue = 0
let hueTarget = 0
let speed = 1
let time = 0
let lastNow = performance.now()
/** 描いた絵が画面に出るまでの遅れ（だいたい1フレーム） */
const DISPLAY_LEAD_SEC = 1 / 60

function send(msg: FromOutput): void {
  port?.postMessage(msg)
}

function onMessage(msg: ToOutput): void {
  switch (msg.type) {
    case 'frame':
      analysis = msg
      clock = msg.clock
      break
    case 'shader': {
      shaderName.textContent = msg.id.toUpperCase().replace(/[-_]+/g, ' ')
      const r = renderer.setShader(msg.id, msg.source, msg.fadeSec, msg.params)
      send(r.ok ? { type: 'compiled', id: msg.id } : { type: 'compileError', id: msg.id, error: r.error })
      break
    }
    case 'look':
      hueTarget = msg.hue
      speed = Math.min(3, Math.max(0.1, msg.speed))
      break
    case 'config':
      renderScale = Math.min(1, Math.max(0.25, msg.renderScale))
      avOffsetMs = msg.avOffsetMs
      break
    case 'layers':
      scene.setLayers(msg.layers)
      scene.setCues(msg.cues)
      break
    case 'nowPlaying':
      scene.setNowPlaying(msg.np)
      break
    case 'fx':
      scene.setFx(msg.fx)
      break
    case 'mediaReload':
      scene.reload()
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

// ウィンドウ表示のときの黒い細帯（全画面のときは隠して、映像だけにする）
const shaderName = document.getElementById('bar-shader') as HTMLElement
document.getElementById('bar-full')?.addEventListener('click', () => void window.daru.output.setFullscreen(true))
document.getElementById('bar-min')?.addEventListener('click', () => void window.daru.window.minimize())
document.getElementById('bar-close')?.addEventListener('click', () => void window.daru.window.close())
const bar = document.getElementById('bar') as HTMLElement
bar.addEventListener('dblclick', (e) => e.stopPropagation())
function updateBar(): void {
  // 画面いっぱい（全画面）ならバーを出さない
  const full = window.innerWidth >= screen.width && window.innerHeight >= screen.height
  document.body.classList.toggle('windowed', !full)
}
window.addEventListener('resize', updateBar)
updateBar()

// FPS を数えて1秒ごとに操作画面へ知らせる
let frames = 0
let lastStats = performance.now()

function frame(now: number): void {
  const dpr = window.devicePixelRatio || 1
  renderer.resize(canvas.clientWidth * dpr * renderScale, canvas.clientHeight * dpr * renderScale)
  const dt = Math.min(0.1, Math.max(0, (now - lastNow) / 1000))
  lastNow = now
  time += dt * speed
  hue = approachHue(hue, hueTarget, dt)
  // 音に合わせて描く時刻（画面に出るまでの遅れの分だけ先回りし、ズレ補正の分だけ遅らせる）
  const leadSec = DISPLAY_LEAD_SEC - avOffsetMs / 1000
  const beat = beatAt(clock, wallMs(), leadSec)
  renderer.render(makeUniforms(time, analysis, beat, hue), beat, wallMs() + leadSec * 1000)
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

/** 色相を目標へ、近い向きに 2 秒ほどかけて寄せる（0〜1 で一周） */
function approachHue(cur: number, target: number, dt: number): number {
  let d = target - cur
  d -= Math.round(d)
  const next = cur + d * (1 - Math.exp(-dt / 0.7))
  return next - Math.floor(next)
}
