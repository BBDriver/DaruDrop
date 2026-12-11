import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC, type DaruApi } from '@shared/ipc'
import type { ImportProgress, Settings, Track } from '@shared/types'

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api: DaruApi = {
  getSnapshot: () => ipcRenderer.invoke(IPC.getSnapshot),
  pickAndImportFolders: () => ipcRenderer.invoke(IPC.pickAndImportFolders),
  importPaths: (paths) => ipcRenderer.invoke(IPC.importPaths, paths),
  rescanFolders: () => ipcRenderer.invoke(IPC.rescanFolders),
  updateTrack: (id, patch) => ipcRenderer.invoke(IPC.updateTrack, id, patch),
  savePlaylists: (playlists) => ipcRenderer.invoke(IPC.savePlaylists, playlists),
  saveSettings: (patch) => ipcRenderer.invoke(IPC.saveSettings, patch),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  onImportProgress: (cb) => subscribe<ImportProgress>(IPC.importProgress, cb),
  onTracksChanged: (cb) => subscribe<Track[]>(IPC.tracksChanged, cb),
  onSettingsChanged: (cb) => subscribe<Settings>(IPC.settingsChanged, cb),
}

contextBridge.exposeInMainWorld('daru', api)
