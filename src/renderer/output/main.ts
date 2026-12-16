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
import { OUTPUT_PORT_MESSAGE, type FromOutput, type LiveCodeOverlay, type ToOutput } from '@shared/output'
import { AutoScaler, effectiveScale } from '@shared/renderScale'
import { makeUniforms, ShaderRenderer } from '../gfx/ShaderRenderer'
import { LayerScene } from '../gfx/LayerScene'

const canvas = document.getElementById('out') as HTMLCanvasElement
const renderer = new ShaderRenderer(canvas)
/** 重ねるレイヤーと仕上げ（値は操作画面から届く） */
const scene = new LayerScene()
renderer.scene = scene
// 確認用に外から見られるようにする（__daruDebug と同じ）
;(window as unknown as Record<string, unknown>).__daruScene = scene

let port: MessagePort | null = null
let analysis: AnalysisFrame = { ...SILENT_FRAME }
let renderScale = 1
/** シェーダーごとの解像度の指定（G-1） */
let shaderScale = 1
let renderAuto = true
let renderAutoMin = 0.5
const auto = new AutoScaler()
/** いまの FPS（なめらかにした値。AUTO の判定に使う） */
let fpsSmooth = 60
let clock: BeatClock | null = null
/** 音と映像のズレ補正（ms、＋で映像を遅らせる） */
let avOffsetMs = 0
/** オートVJの見た目の調整。hue は目標へゆっくり寄せ、speed は時間の進み方を変える */
let hue = 0
let hueTarget = 0
let speed = 1
let time = 0
let lastClock = 0
let lastNow = performance.now()
/** 描いた絵が画面に出るまでの遅れ（だいたい1フレーム） */
const DISPLAY_LEAD_SEC = 1 / 60

function send(msg: FromOutput): void {
  port?.postMessage(msg)
}

function onMessage(msg: ToOutput): void {
  switch (msg.type) {
    case 'mv':
      scene.setMv(msg.state)
      break
    case 'frame':
      analysis = msg
      clock = msg.clock
      break
    case 'shader': {
      shaderName.textContent = msg.id.startsWith('live:') ? 'LIVE CODE' : msg.id.toUpperCase().replace(/[-_]+/g, ' ')
      const r = renderer.setShader(msg.id, msg.code, msg.fadeSec, msg.params, msg.mods, msg.fadeStyle ?? 'fade')
      send(r.ok ? { type: 'compiled', id: msg.id } : { type: 'compileError', id: msg.id, error: r.error })
      if (r.ok) {
        // シェーダーが変わったら、AUTO は一番上から測り直す
        if (shaderScale !== msg.renderScale || renderer.currentId !== lastShaderId) auto.reset()
        lastShaderId = renderer.currentId
        shaderScale = msg.renderScale
        canvas.classList.toggle('pixel', msg.upscale === 'nearest')
      }
      break
    }
    case 'liveCode':
      showLiveCode(msg.overlay)
      break
    case 'look':
      hueTarget = msg.hue
      speed = Math.min(3, Math.max(0.1, msg.speed))
      break
    case 'config':
      renderScale = Math.min(1, Math.max(0.25, msg.renderScale))
      avOffsetMs = msg.avOffsetMs
      renderAuto = msg.renderAuto
      renderAutoMin = Math.min(1, Math.max(0.35, msg.renderAutoMin))
      if (!renderAuto) auto.reset()
      break
    case 'layers':
      scene.setLayers(msg.layers)
      scene.setAppear(msg.appear)
      scene.setCues(msg.cues)
      break
    case 'nowPlaying':
      scene.setNowPlaying(msg.np)
      break
    case 'fx':
      scene.setFx(msg.fx)
      break
    case 'keyColor':
      renderer.setKeyColors(msg.colors)
      break
    case 'layerSwap':
      scene.swap(msg.reason)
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

let lastShaderId: string | null = null

function frame(now: number): void {
  const dpr = window.devicePixelRatio || 1
  const dtMs = now - lastNow
  // 隠れていた間などの長い間は FPS に数えない
  if (dtMs > 0 && dtMs < 250) fpsSmooth += (1000 / dtMs - fpsSmooth) * 0.05
  if (renderAuto) auto.update(fpsSmooth, now, renderAutoMin)
  const scale = effectiveScale(renderScale, shaderScale, renderAuto ? auto.factor : 1)
  renderer.resize(canvas.clientWidth * dpr * scale, canvas.clientHeight * dpr * scale)
  const dt = Math.min(0.1, Math.max(0, dtMs / 1000))
  lastNow = now
  time += dt * speed
  hue = approachHue(hue, hueTarget, dt)
  // 音に合わせて描く時刻（画面に出るまでの遅れの分だけ先回りし、ズレ補正の分だけ遅らせる）
  const leadSec = DISPLAY_LEAD_SEC - avOffsetMs / 1000
  const beat = beatAt(clock, wallMs(), leadSec)
  renderer.render(makeUniforms(time, analysis, beat, hue), beat, wallMs() + leadSec * 1000)
  frames++
  if (now - lastClock >= 250) {
    send({ type: 'clock', time, speed })
    lastClock = now
  }
  if (now - lastStats >= 1000) {
    send({
      type: 'stats',
      fps: Math.round((frames * 1000) / (now - lastStats)),
      width: canvas.width,
      height: canvas.height,
      scale: effectiveScale(renderScale, shaderScale, renderAuto ? auto.factor : 1),
      auto: renderAuto && auto.step > 0,
      time,
      speed,
    })
    frames = 0
    lastStats = now
  }
  requestAnimationFrame(frame)
}
requestAnimationFrame(frame)

// ---- LIVE CODE のコードを映像に薄く重ねる（G-7） ----
const codeEl = document.getElementById('code') as HTMLPreElement
function showLiveCode(o: LiveCodeOverlay | null): void {
  if (!o) {
    codeEl.hidden = true
    codeEl.textContent = ''
    return
  }
  codeEl.hidden = false
  codeEl.style.opacity = String(o.opacity)
  // 1080p のときの大きさを、いまの画面の高さに合わせる（1px 単位に丸める）
  const px = Math.max(8, Math.round((o.fontPx * window.innerHeight) / 1080))
  codeEl.style.fontSize = `${px}px`
  codeEl.style.lineHeight = `${Math.round(px * 1.4)}px`
  const lines = o.text.split('\n')
  const changed = new Set(o.changed)
  codeEl.replaceChildren(
    ...lines.map((l, i) => {
      const s = document.createElement('span')
      s.textContent = l || ' '
      if (changed.has(i)) s.className = 'new'
      return s
    }),
  )
  // 長いコードは、見せたい行が真ん中あたりに来るように送る
  const lineH = Math.round(px * 1.4)
  const rows = Math.floor(codeEl.clientHeight / lineH)
  const top = Math.max(0, Math.min(lines.length - rows, o.focusLine - Math.floor(rows / 2)))
  codeEl.scrollTop = top * lineH
  // 光らせた行は少しずつ元に戻す（CSS の transition）
  requestAnimationFrame(() => requestAnimationFrame(() => codeEl.querySelectorAll('.new').forEach((e) => e.classList.add('fade'))))
}

/** 色相を目標へ、近い向きに 2 秒ほどかけて寄せる（0〜1 で一周） */
function approachHue(cur: number, target: number, dt: number): number {
  let d = target - cur
  d -= Math.round(d)
  const next = cur + d * (1 - Math.exp(-dt / 0.7))
  return next - Math.floor(next)
}
