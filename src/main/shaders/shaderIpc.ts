import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { IPC, type ShaderLibrarySnapshot } from '@shared/ipc'
import type { ShaderMeta } from '@shared/shader'
import type { OutputWindowManager } from '../output/outputWindow'
import type { LibraryStore } from '../store/libraryStore'
import { addMissingBundled, type PassPatch, type ShaderLibrary } from './shaderLibrary'
import type { ChannelMap } from '@shared/passes'

export function registerShaderAndOutputIpc(deps: {
  store: LibraryStore
  shaders: ShaderLibrary
  output: OutputWindowManager
  /** 設定でフォルダが変わったときに切り替える */
  openShaderFolder: () => Promise<void>
  /** 同梱のシェーダーのフォルダ */
  bundledFolder: string
  broadcast: (channel: string, payload: unknown) => void
}): void {
  const { store, shaders, output, openShaderFolder, broadcast, bundledFolder } = deps
  const snapshot = (): ShaderLibrarySnapshot => ({ folder: shaders.currentFolder, shaders: shaders.list() })

  ipcMain.handle(IPC.shadersGet, () => snapshot())

  ipcMain.handle(IPC.shadersUpdateMeta, (_e, id: string, patch: Pick<ShaderMeta, 'favorite' | 'excluded' | 'energyRange'>) =>
    shaders.updateMeta(String(id), patch ?? {}),
  )

  // エディタ（E-1・E-5）。前の版はアプリのデータフォルダに残す（シェーダーフォルダを散らかさない）
  const historyDir = (): string => join(app.getPath('userData'), 'shader-history')
  ipcMain.handle(IPC.shadersSave, (_e, id: string, source: string, params?: unknown, passes?: PassPatch, channels?: ChannelMap | null) =>
    shaders.saveSource(String(id), String(source), params, historyDir(), passes && typeof passes === 'object' ? passes : undefined, channels),
  )
  ipcMain.handle(IPC.shadersCreate, (_e, name: string, source: string, meta?: { name?: string; params?: unknown; tags?: unknown; passes?: PassPatch; channels?: unknown }) =>
    shaders.createShader(String(name), String(source), meta ?? {}),
  )
  // 同梱のシェーダーのうち、フォルダに無いものだけコピーする（ユーザーのファイルは上書きしない）
  ipcMain.handle(IPC.shadersAddBundled, async () => {
    const n = await addMissingBundled(shaders.currentFolder, bundledFolder)
    await shaders.reload()
    return n
  })
  ipcMain.handle(IPC.shadersVersions, (_e, id: string) => shaders.listVersions(String(id), historyDir()))
  ipcMain.handle(IPC.shadersReadVersion, (_e, id: string, stamp: string) => shaders.readVersion(String(id), String(stamp), historyDir()))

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
