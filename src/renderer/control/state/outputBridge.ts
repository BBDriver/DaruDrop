import { OUTPUT_PORT_MESSAGE, type FromOutput, type ToOutput } from '@shared/output'
import { useLibrary } from './library'
import { currentBeatClock, player } from './player'
import { paramValues, setShaderError, useShaders } from './shaders'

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

function onMessage(msg: FromOutput): void {
  switch (msg.type) {
    case 'ready':
      sendConfig()
      sendCurrentShader()
      sendLook()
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
  })

  // 解析値を毎フレーム送る
  player.analyzer.subscribe((f) => send({ type: 'frame', ...f, clock: currentBeatClock() }))

  // 出力するシェーダーが変わった・ファイルが保存された
  useShaders.subscribe((s, prev) => {
    const cur = s.list.find((x) => x.id === s.currentId)
    const old = prev.list.find((x) => x.id === prev.currentId)
    if (s.currentId !== prev.currentId) sendCurrentShader(true)
    else if (cur?.source !== old?.source || s.paramShift !== prev.paramShift || cur?.params !== old?.params) sendCurrentShader()
    if (s.look !== prev.look) sendLook()
  })

  useLibrary.subscribe((s, prev) => {
    if (s.settings.renderScale !== prev.settings.renderScale || s.settings.avOffsetMs !== prev.settings.avOffsetMs) sendConfig()
    if (s.settings.shaderParams !== prev.settings.shaderParams) sendCurrentShader()
  })

  void window.daru.output.connect()
}
