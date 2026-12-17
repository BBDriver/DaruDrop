// 確認用スクリプトの共通部分：開発中のアプリ（--remote-debugging-port で起動したもの）の画面につなぎ、中で JS を動かす。
// 起動は run.ps1 が行う。各スクリプトは `node スクリプト ポート 引数…` で動く
import { execSync } from 'node:child_process'
import { resolve } from 'node:path'

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** リポジトリの src のファイルを、画面の中から import する URL（例：src('shared/scene.ts')） */
export const src = (p) => '/@fs/' + resolve(import.meta.dirname, '../../src', p).replace(/\\/g, '/')

/** 画面に入っている窓口（player・usePlayer・useLibrary・useShaders・useAutoVj・useTransitionEdit） */
export const D = 'window.__daruDebug'

const pages = async (port) => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((x) => x.type === 'page')

/**
 * 画面（control：操作画面、output：出力）につなぐ。開くまで最大 60 秒待つ。
 * ev(式) は画面の中で式を評価して値を返す（Promise は待つ。例外は説明の文字列になる）
 */
export async function connect(port, page = 'control', waitSec = 60) {
  let t
  for (let i = 0; i < waitSec * 2 && !t; i++) {
    try { t = (await pages(port)).find((x) => x.url.includes(page)) } catch {}
    if (!t) await sleep(500)
  }
  if (!t) throw new Error(`画面 ${page} が見つかりません（ポート ${port}）`)
  const ws = new WebSocket(t.webSocketDebuggerUrl)
  await new Promise((r) => ws.addEventListener('open', r))
  let id = 0
  const call = (method, params = {}) =>
    new Promise((r) => {
      const my = ++id
      ws.addEventListener('message', function h(e) {
        const m = JSON.parse(e.data)
        if (m.id === my) { ws.removeEventListener('message', h); r(m.result) }
      })
      ws.send(JSON.stringify({ id: my, method, params }))
    })
  const ev = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    return r?.result?.value ?? r?.exceptionDetails?.exception?.description
  }
  return { ws, call, ev, close: () => ws.close() }
}

/** 操作画面につなぎ、ライブラリを読み終わるまで待つ */
export async function connectControl(port) {
  const c = await connect(port, 'control')
  for (let i = 0; i < 120 && !(await c.ev(`!!${D}?.useLibrary.getState().loaded`)); i++) await sleep(500)
  return c
}

/** 画面の例外・警告・エラーを、起きたときに表示する（ignore に含む文は出さない） */
export async function logProblems(c, ignore = ['出力デバイス']) {
  await c.call('Runtime.enable')
  const t0 = Date.now()
  const T = () => ((Date.now() - t0) / 1000).toFixed(1) + 's'
  c.ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data)
    if (m.method === 'Runtime.exceptionThrown') console.log(`  [${T()} 例外]`, m.params.exceptionDetails?.exception?.description?.slice(0, 300))
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'warning' || m.params.type === 'error')) {
      const text = m.params.args.map((a) => a.value ?? a.description).join(' ')
      if (!ignore.some((s) => text.includes(s))) console.log(`  [${T()} ${m.params.type}]`, text.slice(0, 300))
    }
  })
}

/** アプリ（electron）全体のメモリ（MB）。取れなければ '?' */
export function appMemMb() {
  try {
    const o = execSync(`powershell -NoProfile -Command "(Get-Process electron -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum/1MB"`).toString().trim()
    return Math.round(Number(o)) + 'MB'
  } catch {
    return '?'
  }
}

/** 最初のプレイリスト（id と曲の id の並び） */
export async function firstPlaylist(ev) {
  const pl = await ev(`${D}.useLibrary.getState().playlists[0]?.id`)
  const ids = await ev(`${D}.useLibrary.getState().playlists[0]?.trackIds`)
  if (!pl || !Array.isArray(ids) || ids.length < 2) throw new Error('2曲以上のプレイリストが要ります')
  return { pl, ids }
}

export const pct = (a, q) => {
  if (!a.length) return 0
  const s = [...a].sort((x, y) => x - y)
  return s[Math.min(s.length - 1, Math.floor(s.length * q))]
}
