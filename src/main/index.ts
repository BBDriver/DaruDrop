import { join } from 'node:path'
import { createReadStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { dedupeTracksByPath } from './library/dedupe'
import { pathToFileURL } from 'node:url'
import { app, BrowserWindow, net, protocol, session, shell } from 'electron'
import { IPC, MEDIA_SCHEME } from '@shared/ipc'
import { broadcast, registerIpc } from './ipc'
import { OutputWindowManager } from './output/outputWindow'
import { registerShaderAndOutputIpc } from './shaders/shaderIpc'
import { registerWindowChromeIpc, watchMaximize } from './windowChrome'
import { seedShaderFolder, ShaderLibrary } from './shaders/shaderLibrary'
import { LibraryStore } from './store/libraryStore'
import { MediaLibrary } from './media/mediaLibrary'
import { registerMediaIpc } from './media/mediaIpc'
import { VideoCache } from './media/videoCache'
import { registerRecorderIpc } from './recording/recorder'

// 音源ファイル配信用のスキーム。fetch で読めるように特権を付ける（app ready より前に登録が必要）
protocol.registerSchemesAsPrivileged([
  {
    scheme: MEDIA_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
  },
])

// 曲の再生はアプリが自分で始めるので、ユーザー操作なしの再生を許可する
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

// 動作確認用：データの保存先を差し替えられるようにする（普段は使わない）
if (process.env['DARUDROP_USER_DATA']) app.setPath('userData', process.env['DARUDROP_USER_DATA'])

const store = new LibraryStore(app.getPath('userData'))

let controlWindow: BrowserWindow | null = null

const shaders = new ShaderLibrary((list) =>
  broadcast(IPC.shadersChanged, { folder: shaders.currentFolder, shaders: list }),
)
const output = new OutputWindowManager(
  () => controlWindow,
  () => store.getSettings().outputDisplayId,
  (s) => broadcast(IPC.outputState, s),
)

const defaultShaderFolder = (): string => join(app.getPath('userData'), 'shaders')
// ビルド結果（out/main）から見たリポジトリ直下の resources/shaders
const bundledShaderFolder = (): string => join(import.meta.dirname, '..', '..', 'resources', 'shaders')

const media = new MediaLibrary()
const defaultMediaFolder = (): string => join(app.getPath('userData'), 'media')
const videoCache = new VideoCache(join(app.getPath('userData'), 'video-cache'), (rel) => media.resolveFile(rel))
async function openMediaFolder(): Promise<void> {
  await media.open(store.getSettings().mediaFolder || defaultMediaFolder())
}

async function openShaderFolder(): Promise<void> {
  const s = store.getSettings()
  await shaders.open(s.shaderFolder || defaultShaderFolder(), s.hotReload)
}

/** 動画の Content-Type（Range で返すとき） */
function videoType(p: string): string {
  const e = p.toLowerCase()
  return e.endsWith('.webm') ? 'video/webm' : e.endsWith('.mp4') || e.endsWith('.m4v') ? 'video/mp4' : 'application/octet-stream'
}

function registerMediaProtocol(): void {
  // daru-media://track/<曲ID> → 取り込み済みの曲のファイルだけを返す
  protocol.handle(MEDIA_SCHEME, async (req) => {
    const url = new URL(req.url)
    const id = decodeURIComponent(url.pathname.replace(/^\//, ''))
    // daru-media://asset/<相対パス> → 素材フォルダの中のファイルだけ（L-1・L-2）
    const filePath =
      url.hostname === 'track'
        ? store.getTrack(id)?.filePath
        : url.hostname === 'asset'
          ? (media.resolveFile(url.pathname.replace(/^\//, '').split('/').map(decodeURIComponent).join('/')) ?? undefined)
          : url.hostname === 'vcache'
            ? (videoCache.filePath(decodeURIComponent(url.pathname.replace(/^\//, ''))) ?? undefined)
            : undefined
    // 画面は file:// や開発サーバーから読むので、別オリジン扱いになる。読み取りを許可するヘッダーを付ける
    const cors = { 'Access-Control-Allow-Origin': '*' }
    if (!filePath) return new Response('not found', { status: 404, headers: cors })
    // 動画は Range（一部だけ読む）で頼まれる。素材は自分で 206 を返す（file:// の fetch は Range を見ない）
    const range = url.hostname === 'asset' || url.hostname === 'vcache' ? req.headers.get('range') : null
    if (range) {
      try {
        const size = statSync(filePath).size
        const m = /bytes=(\d*)-(\d*)/.exec(range)
        let start = m && m[1] ? Number(m[1]) : 0
        let end = m && m[2] ? Number(m[2]) : size - 1
        if (m && !m[1] && m[2]) {
          start = Math.max(0, size - Number(m[2]))
          end = size - 1
        }
        end = Math.min(end, size - 1)
        if (start > end || start >= size) return new Response(null, { status: 416, headers: { ...cors, 'Content-Range': `bytes */${size}` } })
        const body = Readable.toWeb(createReadStream(filePath, { start, end })) as unknown as ReadableStream
        return new Response(body, {
          status: 206,
          headers: { ...cors, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1), 'Content-Type': videoType(filePath) },
        })
      } catch (e) {
        return new Response(`cannot read: ${(e as Error).message}`, { status: 404, headers: cors })
      }
    }
    try {
      const res = await net.fetch(pathToFileURL(filePath).toString())
      const headers = new Headers(res.headers)
      headers.set('Access-Control-Allow-Origin', '*')
      return new Response(res.body, { status: res.status, headers })
    } catch (e) {
      return new Response(`cannot read: ${(e as Error).message}`, { status: 404, headers: cors })
    }
  })
}

function createControlWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    backgroundColor: '#F5F5F2',
    title: 'DaruDrop',
    show: false,
    autoHideMenuBar: true,
    // OS のタイトルバーは出さず、画面の中に表題欄のバーを描く（端をつかんでの大きさ変更・スナップは使える）
    frame: false,
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // 最小化しても再生エンジンのタイマーを間引かせない（曲の切り替えが遅れるため）
      backgroundThrottling: false,
    },
  })
  win.once('ready-to-show', () => win.show())
  watchMaximize(win)
  // 操作画面を閉じたら出力画面も閉じてアプリを終える
  win.on('closed', () => {
    controlWindow = null
    output.close()
  })

  // 外部リンクはアプリ内で開かずブラウザへ
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  // ファイルをウィンドウに落としたときに画面が遷移しないようにする
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  // 画面の警告・エラーをターミナルに出す（音が出なくなったときなどの手がかり）
  win.webContents.on('console-message', (e) => {
    const ev = e as unknown as { level?: string; message?: string }
    if (ev.level !== 'warning' && ev.level !== 'error') return
    const time = new Date().toLocaleTimeString('ja-JP')
    console.log(`${time} [画面 ${ev.level === 'error' ? 'エラー' : '警告'}] ${ev.message ?? ''}`)
  })
  // 画面の処理が落ちた・固まった
  win.webContents.on('render-process-gone', (_e, d) => console.log(`[画面] 処理が止まりました：${d.reason}（${d.exitCode}）`))
  win.on('unresponsive', () => console.log('[画面] 応答しなくなりました'))
  win.on('responsive', () => console.log('[画面] 応答が戻りました'))

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (!app.isPackaged && devUrl) {
    void win.loadURL(`${devUrl}/control/index.html`)
  } else {
    void win.loadFile(join(import.meta.dirname, '../renderer/control/index.html'))
  }
  return win
}

app.whenReady().then(async () => {
  await store.load()
  // タグを書き換えて曲 ID が変わり、同じファイルが2つ並んでいたら1つにまとめる
  const merged = await dedupeTracksByPath(store)
  if (merged > 0) console.log(`[library] 同じファイルの曲を ${merged} 件まとめました`)
  registerMediaProtocol()
  registerIpc(store, (patch) => {
    if ('shaderFolder' in patch) void openShaderFolder()
    else if ('hotReload' in patch) shaders.setHotReload(store.getSettings().hotReload)
    if ('outputDisplayId' in patch) output.moveToPreferredDisplay()
    if ('mediaFolder' in patch) void openMediaFolder()
  })
  registerMediaIpc({ store, media, videoCache, openMediaFolder, broadcast })
  registerShaderAndOutputIpc({ store, shaders, output, openShaderFolder, broadcast, bundledFolder: bundledShaderFolder() })
  registerWindowChromeIpc()
  registerRecorderIpc({ store, broadcast })

  // 初回はサンプルシェーダーを既定のフォルダへ入れておく
  await seedShaderFolder(defaultShaderFolder(), bundledShaderFolder())
  await openShaderFolder()
  await openMediaFolder()

  // 出力デバイス名を表示するため、メディア権限の確認だけ許可する（マイクは使わない）
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    return permission === 'media' || permission === 'speaker-selection'
  })
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(permission === 'speaker-selection')
  })

  controlWindow = createControlWindow()
  app.on('activate', () => {
    if (!controlWindow) controlWindow = createControlWindow()
  })
})

let flushed = false
app.on('before-quit', (e) => {
  if (flushed) return
  e.preventDefault()
  shaders.dispose()
  void store.flush().finally(() => {
    flushed = true
    app.quit()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
