import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { IPC, type DaruApi, type ShaderLibrarySnapshot } from '@shared/ipc'
import { OUTPUT_PORT_MESSAGE, type OutputState } from '@shared/output'
import type { ImportProgress, LibrarySnapshot, Settings, Track } from '@shared/types'
import type { RecordStatus } from '@shared/recording'

function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

// 操作画面と出力画面をつなぐ MessagePort を、画面側（隔離されたワールド）へ渡す
ipcRenderer.on(IPC.outputPort, (e) => {
  window.postMessage({ type: OUTPUT_PORT_MESSAGE }, '*', e.ports)
})

const api: DaruApi = {
  getSnapshot: () => ipcRenderer.invoke(IPC.getSnapshot),
  pickAndImportFolders: () => ipcRenderer.invoke(IPC.pickAndImportFolders),
  importPaths: (paths) => ipcRenderer.invoke(IPC.importPaths, paths),
  rescanFolders: () => ipcRenderer.invoke(IPC.rescanFolders),
  updateTrack: (id, patch) => ipcRenderer.invoke(IPC.updateTrack, id, patch),
  savePlaylists: (playlists) => ipcRenderer.invoke(IPC.savePlaylists, playlists),
  saveTransition: (fromId, toId, choice) => ipcRenderer.invoke(IPC.saveTransition, fromId, toId, choice),
  saveSettings: (patch) => ipcRenderer.invoke(IPC.saveSettings, patch),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  onImportProgress: (cb) => subscribe<ImportProgress>(IPC.importProgress, cb),
  onTracksChanged: (cb) => subscribe<Track[]>(IPC.tracksChanged, cb),
  onLibraryReplaced: (cb) => subscribe<LibrarySnapshot>(IPC.libraryReplaced, cb),
  onSettingsChanged: (cb) => subscribe<Settings>(IPC.settingsChanged, cb),

  shaders: {
    get: () => ipcRenderer.invoke(IPC.shadersGet),
    updateMeta: (id, patch) => ipcRenderer.invoke(IPC.shadersUpdateMeta, id, patch),
    openFile: (id) => ipcRenderer.invoke(IPC.shadersOpenFile, id),
    openFolder: () => ipcRenderer.invoke(IPC.shadersOpenFolder),
    pickFolder: () => ipcRenderer.invoke(IPC.shadersPickFolder),
    onChanged: (cb) => subscribe<ShaderLibrarySnapshot>(IPC.shadersChanged, cb),
    save: (id, source, params, passes, channels) => ipcRenderer.invoke(IPC.shadersSave, id, source, params, passes, channels),
    addBundled: () => ipcRenderer.invoke(IPC.shadersAddBundled),
    create: (name, source, meta) => ipcRenderer.invoke(IPC.shadersCreate, name, source, meta),
    versions: (id) => ipcRenderer.invoke(IPC.shadersVersions, id),
    readVersion: (id, stamp) => ipcRenderer.invoke(IPC.shadersReadVersion, id, stamp),
  },

  systemStats: () => ipcRenderer.invoke(IPC.systemStats),
  saveResume: (json) => ipcRenderer.send(IPC.resumeSave, json),
  getResume: () => ipcRenderer.invoke(IPC.resumeGet),
  record: {
    start: (opts) => ipcRenderer.invoke(IPC.recordStart, opts),
    append: (chunk) => ipcRenderer.send(IPC.recordAppend, chunk),
    mark: (m) => ipcRenderer.invoke(IPC.recordMark, m),
    stop: () => ipcRenderer.invoke(IPC.recordStop),
    status: () => ipcRenderer.invoke(IPC.recordStatusGet),
    onStatus: (cb) => subscribe<RecordStatus>(IPC.recordStatus, cb),
    openFolder: () => ipcRenderer.invoke(IPC.recordOpenFolder),
    defaultFolder: () => ipcRenderer.invoke(IPC.recordDefaultFolder),
    pickFolder: () => ipcRenderer.invoke(IPC.recordPickFolder),
  },
  media: {
    list: () => ipcRenderer.invoke(IPC.mediaList),
    openFolder: () => ipcRenderer.invoke(IPC.mediaOpenFolder),
    pickFolder: () => ipcRenderer.invoke(IPC.mediaPickFolder),
  },
  videoCache: {
    status: (file) => ipcRenderer.invoke(IPC.videoCacheStatus, file),
    begin: (file, variant) => ipcRenderer.invoke(IPC.videoCacheBegin, file, variant),
    append: (token, data) => ipcRenderer.invoke(IPC.videoCacheAppend, token, data),
    finish: (token, file, json) => ipcRenderer.invoke(IPC.videoCacheFinish, token, file, json),
    abort: (token) => ipcRenderer.invoke(IPC.videoCacheAbort, token),
    usage: () => ipcRenderer.invoke(IPC.videoCacheUsage),
    clear: () => ipcRenderer.invoke(IPC.videoCacheClear),
    onChanged: (cb) => subscribe<string>(IPC.videoCacheChanged, cb),
  },

  output: {
    connect: () => ipcRenderer.invoke(IPC.outputConnect),
    close: () => ipcRenderer.invoke(IPC.outputClose),
    setFullscreen: (on) => ipcRenderer.invoke(IPC.outputFullscreen, on),
    getState: () => ipcRenderer.invoke(IPC.outputGetState),
    listDisplays: () => ipcRenderer.invoke(IPC.outputDisplays),
    onState: (cb) => subscribe<OutputState>(IPC.outputState, cb),
  },

  window: {
    minimize: () => ipcRenderer.invoke(IPC.windowMinimize),
    toggleMaximize: () => ipcRenderer.invoke(IPC.windowToggleMaximize),
    close: () => ipcRenderer.invoke(IPC.windowClose),
    isMaximized: () => ipcRenderer.invoke(IPC.windowIsMaximized),
    onMaximized: (cb) => subscribe<boolean>(IPC.windowMaximized, cb),
  },
}

contextBridge.exposeInMainWorld('daru', api)
