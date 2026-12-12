// OS のタイトルバーを消したウィンドウ（操作画面・出力画面）の、最小化・最大化・閉じるの受け口。
// バーは各画面の中に描く（画面仕様のデザインルール：タイトルバーは図面の表題欄）
import { BrowserWindow, ipcMain } from 'electron'
import { IPC } from '@shared/ipc'

/** ボタンを押した画面のウィンドウに対して動かす */
export function registerWindowChromeIpc(): void {
  const from = (e: Electron.IpcMainInvokeEvent): BrowserWindow | null => BrowserWindow.fromWebContents(e.sender)
  ipcMain.handle(IPC.windowMinimize, (e) => from(e)?.minimize())
  ipcMain.handle(IPC.windowToggleMaximize, (e) => {
    const w = from(e)
    if (!w) return
    if (w.isMaximized()) w.unmaximize()
    else w.maximize()
  })
  ipcMain.handle(IPC.windowClose, (e) => from(e)?.close())
  ipcMain.handle(IPC.windowIsMaximized, (e) => from(e)?.isMaximized() ?? false)
}

/** 最大化の状態が変わったら画面へ知らせる（ボタンの形を変える） */
export function watchMaximize(win: BrowserWindow): void {
  const send = (): void => {
    if (!win.isDestroyed()) win.webContents.send(IPC.windowMaximized, win.isMaximized())
  }
  win.on('maximize', send)
  win.on('unmaximize', send)
}
