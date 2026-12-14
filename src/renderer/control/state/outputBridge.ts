import { OUTPUT_PORT_MESSAGE, type FromOutput, type ToOutput } from '@shared/output'
import { useLibrary } from './library'
import { currentBeatClock, player } from './player'
import { paramValues, setShaderError, useShaders } from './shaders'
import { currentFx, useLayers } from './layers'
import { effectiveLayers } from '@shared/scene'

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

function send(msg: ToOutput): void {
  port?.postMessage(msg)
}

/** fade：前のシェーダーからクロスフェードするか（つなぎ直したときや保存し直しでは一瞬で） */
function sendCurrentShader(fade = false): void {
  const { list, currentId, fadeSec } = useShaders.getState()
  const s = list.find((x) => x.id === currentId)
  if (s) send({ type: 'shader', id: s.id, source: s.source, fadeSec: fade ? fadeSec : 0, params: paramValues(s.id) })
}

function sendLook(): void {
  const { look } = useShaders.getState()
  send({ type: 'look', hue: look.hue, speed: look.speed })
}

function sendConfig(): void {
  const st = useLibrary.getState().settings
  send({ type: 'config', renderScale: st.renderScale, avOffsetMs: st.avOffsetMs })
}

function sendLayers(): void {
  send({ type: 'layers', layers: outputLayers(), cues: useLayers.getState().cues })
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
    case 'stats':
      useShaders.setState({ stats: { fps: msg.fps, width: msg.width, height: msg.height } })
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
  })

  // 解析値を毎フレーム送る
  player.analyzer.subscribe((f) => send({ type: 'frame', ...f, clock: currentBeatClock() }))

  // 出力するシェーダーが変わった・ファイルが保存された
  useShaders.subscribe((s, prev) => {
    const cur = s.list.find((x) => x.id === s.currentId)
    const old = prev.list.find((x) => x.id === prev.currentId)
    if (s.currentId !== prev.currentId) {
      sendCurrentShader(true)
      sendLayers()
    }
    else if (cur?.source !== old?.source || s.paramShift !== prev.paramShift || cur?.params !== old?.params) sendCurrentShader()
    if (s.look !== prev.look) sendLook()
  })

  useLibrary.subscribe((s, prev) => {
    if (s.settings.renderScale !== prev.settings.renderScale || s.settings.avOffsetMs !== prev.settings.avOffsetMs) sendConfig()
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
