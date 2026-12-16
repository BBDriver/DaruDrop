import { OUTPUT_PORT_MESSAGE, type FromOutput, type ToOutput } from '@shared/output'
import { currentMv } from './mv'
import { onLayerSwap } from './layerSwap'
import { currentKeyColors } from './keyColor'
import { useLibrary } from './library'
import { currentBeatClock, player } from './player'
import { isLiveKey, paramValues, renderSpec, setShaderError, useShaders } from './shaders'
import type { LiveCodeOverlay } from '@shared/output'
import { currentFx, useLayers } from './layers'
import { effectiveLayers } from '@shared/scene'
import type { Layer } from '@shared/layers'
import { wallMs } from '@shared/beatClock'

/** 出力に重ねるレイヤー（シーンを出していればシーンのもの、そうでなければ既定の重ね） */
export function outputLayers() {
  const st = useLibrary.getState().settings
  return effectiveLayers(useShaders.getState().currentId, st.scenes, st.layers)
}

/**
 * 出力画面とのつなぎ。メインプロセスから受け取った MessagePort で、
 * 解析値（毎フレーム）とシェーダーを直接送る。
 */
let port: MessagePort | null = null

/** 出力の時間（u_time）。最後に受け取った値と、受け取った時刻 */
let outputClock: { time: number; speed: number; at: number } | null = null

/** 出力のいまの時間の見込み。出力が開いていない・まだ届いていなければ null */
export function outputTimeNow(): number | null {
  if (!port || !outputClock) return null
  const ahead = Math.min(1, (performance.now() - outputClock.at) / 1000)
  return outputClock.time + ahead * outputClock.speed
}

function send(msg: ToOutput): void {
  port?.postMessage(msg)
}

/** fade：前のシェーダーからクロスフェードするか（つなぎ直したときや保存し直しでは一瞬で） */
function sendCurrentShader(fade = false): void {
  const { list, currentId, fadeSec, fadeStyle } = useShaders.getState()
  const s = list.find((x) => x.id === currentId)
  if (s) send({ type: 'shader', id: s.id, ...renderSpec(s), fadeSec: fade ? fadeSec : 0, fadeStyle, params: paramValues(s.id) })
}

/** LIVE CODE のコードを出力に重ねる（null で消す、G-7） */
let liveOverlay: LiveCodeOverlay | null = null
export function sendLiveCode(o: LiveCodeOverlay | null): void {
  liveOverlay = o
  send({ type: 'liveCode', overlay: o })
}

function sendLook(): void {
  const { look } = useShaders.getState()
  send({ type: 'look', hue: look.hue, speed: look.speed })
}

function sendConfig(): void {
  const st = useLibrary.getState().settings
  send({ type: 'config', renderScale: st.renderScale, avOffsetMs: st.avOffsetMs, renderAuto: st.renderAuto, renderAutoMin: st.renderAutoMin })
}

/** 頭から流す動画のレイヤーが出た時刻（壁時計 ms）。出力と LIVE のプレビューで同じ時刻から流す（ずれないように） */
const appearAt: Record<string, number> = {}

/** 出ているレイヤーのうち、頭から流す動画が出た時刻。初めて見たときに決め、出なくなったら忘れる */
export function layerAppear(layers: Layer[]): Record<string, number> {
  const ids = new Set<string>()
  for (const l of layers) {
    if (l.kind !== 'video' || !l.restart) continue
    ids.add(l.id)
    if (appearAt[l.id] === undefined) appearAt[l.id] = wallMs()
  }
  for (const id of Object.keys(appearAt)) if (!ids.has(id)) delete appearAt[id]
  return { ...appearAt }
}

function sendLayers(): void {
  const layers = outputLayers()
  send({ type: 'layers', layers, cues: useLayers.getState().cues, appear: layerAppear(layers) })
}

function sendScene(): void {
  sendLayers()
  send({ type: 'nowPlaying', np: useLayers.getState().nowPlaying })
  send({ type: 'fx', fx: currentFx() })
}

function onMessage(msg: FromOutput): void {
  switch (msg.type) {
    case 'ready':
      sendConfig()
      sendCurrentShader()
      sendLook()
      sendScene()
      break
    case 'clock':
      outputClock = { time: msg.time, speed: msg.speed, at: performance.now() }
      break
    case 'stats':
      outputClock = { time: msg.time, speed: msg.speed, at: performance.now() }
      useShaders.setState({ stats: { fps: msg.fps, width: msg.width, height: msg.height, scale: msg.scale, auto: msg.auto } })
      break
    case 'compiled':
      setShaderError(msg.id, null)
      break
    case 'compileError':
      setShaderError(msg.id, msg.error)
      break
  }
}

let started = false

/** 出力画面とのつなぎを始める（アプリ起動時に1回） */
export function startOutputBridge(): void {
  if (started) return
  started = true
  // 動作確認用の入口にシェーダーの状態も足す
  Object.assign((window as unknown as { __daruDebug: object }).__daruDebug, { useShaders })

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || ev.data?.type !== OUTPUT_PORT_MESSAGE || !ev.ports[0]) return
    port?.close()
    port = ev.ports[0]
    port.onmessage = (e) => onMessage(e.data as FromOutput)
    port.start()
    sendConfig()
    sendCurrentShader()
    sendLook()
    sendScene()
    send({ type: 'keyColor', colors: currentKeyColors() })
    if (liveOverlay) send({ type: 'liveCode', overlay: liveOverlay })
  })

  // 解析値を毎フレーム送る
  onLayerSwap((reason) => send({ type: 'layerSwap', reason }))
  // 聞こえている曲のキーの色（V-6）は、変わったときだけ送る
  let sentKey: number[] | null = null
  let sentMv = false
  player.analyzer.subscribe((f) => {
    send({ type: 'frame', ...f, clock: currentBeatClock() })
    // MV：鳴っている曲に MV があるとき、無くなったときに1回
    const mv = currentMv()
    if (mv.decks.length || sentMv) send({ type: 'mv', state: mv })
    sentMv = mv.decks.length > 0
    const kc = currentKeyColors()
    if (kc !== sentKey) {
      sentKey = kc
      send({ type: 'keyColor', colors: kc })
    }
  })

  // 出力するシェーダーが変わった・ファイルが保存された
  useShaders.subscribe((s, prev) => {
    const cur = s.list.find((x) => x.id === s.currentId)
    const old = prev.list.find((x) => x.id === prev.currentId)
    if (s.currentId !== prev.currentId) {
      sendCurrentShader(!isLiveKey(s.currentId))
      sendLayers()
      // LIVE CODE から別のシェーダーに切り替わったら、重ねたコードも消す
      if (liveOverlay && isLiveKey(prev.currentId) && !isLiveKey(s.currentId)) sendLiveCode(null)
    }
    else if (
      cur?.source !== old?.source ||
      cur?.passes !== old?.passes ||
      cur?.channels !== old?.channels ||
      cur?.renderScale !== old?.renderScale ||
      cur?.upscale !== old?.upscale ||
      s.paramShift !== prev.paramShift ||
      cur?.params !== old?.params
    )
      sendCurrentShader()
    if (s.look !== prev.look) sendLook()
  })

  useLibrary.subscribe((s, prev) => {
    if (
      s.settings.renderScale !== prev.settings.renderScale ||
      s.settings.avOffsetMs !== prev.settings.avOffsetMs ||
      s.settings.renderAuto !== prev.settings.renderAuto ||
      s.settings.renderAutoMin !== prev.settings.renderAutoMin
    )
      sendConfig()
    if (s.settings.shaderParams !== prev.settings.shaderParams) sendCurrentShader()
    if (s.settings.layers !== prev.settings.layers || s.settings.scenes !== prev.settings.scenes) sendLayers()
    if (s.settings.scenes !== prev.settings.scenes) sendCurrentShader()
    if (s.settings.fxAuto !== prev.settings.fxAuto || s.settings.fxAutoAmount !== prev.settings.fxAutoAmount) send({ type: 'fx', fx: currentFx() })
  })

  // レイヤーの「手で」出した時刻・曲の情報・仕上げ・素材の読み直し
  useLayers.subscribe((s, prev) => {
    if (s.cues !== prev.cues) sendLayers()
    if (s.nowPlaying !== prev.nowPlaying) send({ type: 'nowPlaying', np: s.nowPlaying })
    if (s.held !== prev.held || s.flashAt !== prev.flashAt || s.glitchAt !== prev.glitchAt) send({ type: 'fx', fx: currentFx() })
    if (s.mediaEpoch !== prev.mediaEpoch && prev.mediaEpoch > 0) send({ type: 'mediaReload' })
  })

  void window.daru.output.connect()
}
