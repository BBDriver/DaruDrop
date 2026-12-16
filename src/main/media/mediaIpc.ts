import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { IPC } from '@shared/ipc'
import type { LibraryStore } from '../store/libraryStore'
import type { MediaLibrary } from './mediaLibrary'
import type { VideoCache } from './videoCache'
import type { VideoVariant } from '@shared/videoCache'

export function registerMediaIpc(deps: {
  store: LibraryStore
  media: MediaLibrary
  videoCache: VideoCache
  openMediaFolder: () => Promise<void>
  broadcast: (channel: string, payload: unknown) => void
}): void {
  const { store, media, videoCache, openMediaFolder, broadcast } = deps
  ipcMain.handle(IPC.videoCacheStatus, (_e, file: string) => videoCache.status(String(file)))
  ipcMain.handle(IPC.videoCacheBegin, (_e, file: string, variant: VideoVariant) => videoCache.begin(String(file), variant === 'prev' ? 'prev' : 'full'))
  ipcMain.handle(IPC.videoCacheAppend, (_e, token: string, data: Uint8Array) => videoCache.append(String(token), data))
  ipcMain.handle(IPC.videoCacheFinish, async (_e, token: string, file: string, json: string) => {
    await videoCache.finish(String(token), String(json))
    broadcast(IPC.videoCacheChanged, String(file))
  })
  ipcMain.handle(IPC.videoCacheAbort, (_e, token: string) => videoCache.abort(String(token)))
  ipcMain.handle(IPC.videoCacheUsage, () => videoCache.usage())
  ipcMain.handle(IPC.videoCacheClear, async () => {
    // 流している動画を先に元のファイルへ切り替えてもらい（追いつくまでは今の流れのまま）、少し待ってから消す
    videoCache.beginClear()
    broadcast(IPC.videoCacheChanged, '*')
    await new Promise((r) => setTimeout(r, 2000))
    return videoCache.clear()
  })
  ipcMain.handle(IPC.mediaList, () => media.list())
  ipcMain.handle(IPC.mediaOpenFolder, async () => {
    const err = await shell.openPath(media.currentFolder)
    if (err) throw new Error(err)
  })
  ipcMain.handle(IPC.mediaPickFolder, async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts: Electron.OpenDialogOptions = {
      title: '素材フォルダを選ぶ',
      defaultPath: media.currentFolder,
      properties: ['openDirectory', 'createDirectory'],
    }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || !res.filePaths[0]) return null
    const s = store.saveSettings({ mediaFolder: res.filePaths[0] })
    broadcast(IPC.settingsChanged, s)
    await openMediaFolder()
    return res.filePaths[0]
  })
}
