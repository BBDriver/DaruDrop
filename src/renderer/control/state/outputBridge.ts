import { OUTPUT_PORT_MESSAGE, type FromOutput, type ToOutput } from '@shared/output'
import { useLibrary } from './library'
import { currentBeatClock, player } from './player'
import { setShaderError, useShaders } from './shaders'

/**
 * 出力画面とのつなぎ。メインプロセスから受け取った MessagePort で、
 * 解析値（毎フレーム）とシェーダーを直接送る。
 */
let port: MessagePort | null = null

function send(msg: ToOutput): void {
  port?.postMessage(msg)
}

function sendCurrentShader(): void {
  const { list, currentId } = useShaders.getState()
  const s = list.find((x) => x.id === currentId)
  if (s) send({ type: 'shader', id: s.id, source: s.source })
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
  })

  // 解析値を毎フレーム送る
  player.analyzer.subscribe((f) => send({ type: 'frame', ...f, clock: currentBeatClock() }))

  // 出力するシェーダーが変わった・ファイルが保存された
  useShaders.subscribe((s, prev) => {
    const cur = s.list.find((x) => x.id === s.currentId)
    const old = prev.list.find((x) => x.id === prev.currentId)
    if (s.currentId !== prev.currentId || cur?.source !== old?.source) sendCurrentShader()
  })

  useLibrary.subscribe((s, prev) => {
    if (s.settings.renderScale !== prev.settings.renderScale || s.settings.avOffsetMs !== prev.settings.avOffsetMs) sendConfig()
  })

  void window.daru.output.connect()
}
