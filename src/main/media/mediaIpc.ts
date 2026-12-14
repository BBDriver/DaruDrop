import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { IPC } from '@shared/ipc'
import type { LibraryStore } from '../store/libraryStore'
import type { MediaLibrary } from './mediaLibrary'

export function registerMediaIpc(deps: {
  store: LibraryStore
  media: MediaLibrary
  openMediaFolder: () => Promise<void>
  broadcast: (channel: string, payload: unknown) => void
}): void {
  const { store, media, openMediaFolder, broadcast } = deps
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
