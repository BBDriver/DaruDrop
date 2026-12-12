import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { IPC, type ShaderLibrarySnapshot } from '@shared/ipc'
import type { ShaderMeta } from '@shared/shader'
import type { OutputWindowManager } from '../output/outputWindow'
import type { LibraryStore } from '../store/libraryStore'
import type { ShaderLibrary } from './shaderLibrary'

export function registerShaderAndOutputIpc(deps: {
  store: LibraryStore
  shaders: ShaderLibrary
  output: OutputWindowManager
  /** 設定でフォルダが変わったときに切り替える */
  openShaderFolder: () => Promise<void>
  broadcast: (channel: string, payload: unknown) => void
}): void {
  const { store, shaders, output, openShaderFolder, broadcast } = deps
  const snapshot = (): ShaderLibrarySnapshot => ({ folder: shaders.currentFolder, shaders: shaders.list() })

  ipcMain.handle(IPC.shadersGet, () => snapshot())

  ipcMain.handle(IPC.shadersUpdateMeta, (_e, id: string, patch: Pick<ShaderMeta, 'favorite' | 'excluded' | 'energyRange'>) =>
    shaders.updateMeta(String(id), patch ?? {}),
  )

  ipcMain.handle(IPC.shadersOpenFile, async (_e, id: string) => {
    const s = shaders.list().find((x) => x.id === id)
    if (!s) return
    const err = await shell.openPath(s.filePath)
    if (err) throw new Error(err)
  })

  ipcMain.handle(IPC.shadersOpenFolder, async () => {
    const err = await shell.openPath(shaders.currentFolder)
    if (err) throw new Error(err)
  })

  ipcMain.handle(IPC.shadersPickFolder, async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts: Electron.OpenDialogOptions = {
      title: 'シェーダーフォルダを選ぶ',
      defaultPath: shaders.currentFolder,
      properties: ['openDirectory', 'createDirectory'],
    }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || !res.filePaths[0]) return null
    const s = store.saveSettings({ shaderFolder: res.filePaths[0] })
    broadcast(IPC.settingsChanged, s)
    await openShaderFolder()
    return res.filePaths[0]
  })

  ipcMain.handle(IPC.outputConnect, () => output.connect())
  ipcMain.handle(IPC.outputClose, () => output.close())
  ipcMain.handle(IPC.outputFullscreen, (_e, on?: boolean) =>
    output.setFullscreen(typeof on === 'boolean' ? on : undefined),
  )
  ipcMain.handle(IPC.outputGetState, () => output.state())
  ipcMain.handle(IPC.outputDisplays, () => output.listDisplays())
}
