import { promises as fs } from 'node:fs'
import { basename } from 'node:path'
import { BrowserWindow, dialog, ipcMain } from 'electron'
import { IPC } from '@shared/ipc'
import type { ImportProgress, ImportResult, Playlist, Settings, Track, TrackPatch } from '@shared/types'
import type { TransitionChoice } from '@shared/transition'
import { collectAudioFiles, readTracks } from './library/scanner'
import { isSameSong, mergeTrack, pickBase } from '@shared/trackMerge'
import type { LibraryStore } from './store/libraryStore'

export function broadcast(channel: string, payload: unknown): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel, payload)
  }
}

/**
 * @param onSettingsSaved 設定が変わったときにメイン側で反映する処理（シェーダーフォルダ・出力先など）
 */
export function registerIpc(
  store: LibraryStore,
  onSettingsSaved: (patch: Partial<Settings>) => void,
): void {
  // 取り込みは1つずつ順番に（同時に走らせると進み具合の表示が混ざる）
  let importChain: Promise<unknown> = Promise.resolve()
  const enqueueImport = (paths: string[]): Promise<ImportResult> => {
    const run = importChain.then(() => importPaths(store, paths))
    importChain = run.catch(() => {})
    return run
  }

  ipcMain.handle(IPC.getSnapshot, () => store.snapshot())

  ipcMain.handle(IPC.pickAndImportFolders, async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts: Electron.OpenDialogOptions = {
      title: '音源フォルダを選ぶ',
      properties: ['openDirectory', 'multiSelections'],
    }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || res.filePaths.length === 0) return null
    return enqueueImport(res.filePaths)
  })

  ipcMain.handle(IPC.importPaths, (_e, paths: unknown) => {
    if (!Array.isArray(paths) || !paths.every((p) => typeof p === 'string')) {
      throw new Error('importPaths: パスの配列が必要です')
    }
    return enqueueImport(paths)
  })

  ipcMain.handle(IPC.rescanFolders, () => enqueueImport(store.getSettings().musicFolders))

  ipcMain.handle(IPC.updateTrack, (_e, id: string, patch: TrackPatch) => {
    const t = store.updateTrack(id, patch ?? {})
    if (t) broadcast(IPC.tracksChanged, [t])
    return t
  })

  ipcMain.handle(IPC.savePlaylists, (_e, playlists: Playlist[]) => {
    if (!Array.isArray(playlists)) throw new Error('savePlaylists: 配列が必要です')
    store.savePlaylists(playlists)
  })

  ipcMain.handle(
    IPC.saveTransition,
    (_e, fromId: string, toId: string, choice: TransitionChoice | null) => {
      if (typeof fromId !== 'string' || typeof toId !== 'string') throw new Error('saveTransition: 曲IDが必要です')
      return store.saveTransition(fromId, toId, choice)
    },
  )

  ipcMain.handle(IPC.saveSettings, (_e, patch: Partial<Settings>) => {
    const s = store.saveSettings(patch ?? {})
    onSettingsSaved(patch ?? {})
    return s
  })
}

async function importPaths(store: LibraryStore, paths: string[]): Promise<ImportResult> {
  // フォルダは再スキャン用に覚えておく
  const folders: string[] = []
  for (const p of paths) {
    const st = await fs.stat(p).catch(() => null)
    if (st?.isDirectory()) folders.push(p)
  }
  if (folders.length > 0) {
    const known = store.getSettings().musicFolders
    const merged = [...known]
    for (const f of folders) {
      if (!merged.some((k) => k.toLowerCase() === f.toLowerCase())) merged.push(f)
    }
    if (merged.length !== known.length) {
      const s = store.saveSettings({ musicFolders: merged })
      broadcast(IPC.settingsChanged, s)
    }
  }

  const files = await collectAudioFiles(paths)
  const sendProgress = (p: ImportProgress): void => broadcast(IPC.importProgress, p)
  const results = await readTracks(files, sendProgress)

  const result: ImportResult = { trackIds: [], added: 0, updated: 0, failed: [], folders: [] }
  const byFolder = folders.map((f) => ({ path: f, name: basename(f) || f, trackIds: [] as string[] }))
  const changed: Track[] = []
  const seen = new Set<string>()
  let merged = false
  results.forEach((r, i) => {
    if (r instanceof Error) {
      result.failed.push({ filePath: files[i], reason: r.message })
      return
    }
    // 指定したフォルダごとにも分けておく（同じ中身が別のフォルダにあれば、両方に入れる）
    const fp = files[i].toLowerCase()
    for (const g of byFolder) {
      const root = g.path.toLowerCase().replace(/[\\/]+$/, '')
      if ((fp.startsWith(root + '\\') || fp.startsWith(root + '/')) && !g.trackIds.includes(r.id)) g.trackIds.push(r.id)
    }
    if (seen.has(r.id)) return // 同じ中身のファイルが2つある
    seen.add(r.id)
    // 同じパスに前の ID の曲がある（タグを書き換えた）：前の曲の BPM・1拍目などを引き継いでまとめる
    const olds = store.tracksAtPath(r.filePath, r.id).filter((t) => isSameSong(t, r))
    if (olds.length > 0) {
      const cur = store.getTrack(r.id)
      store.mergeTracks([{ oldIds: olds.map((t) => t.id), merged: mergeTrack(pickBase(cur ? [...olds, cur] : olds), r) }])
      merged = true
      result.updated++
      result.trackIds.push(r.id)
      changed.push(store.getTrack(r.id)!)
      return
    }
    const kind = store.upsertTrack(r)
    if (kind === 'added') result.added++
    else result.updated++
    result.trackIds.push(r.id)
    changed.push(store.getTrack(r.id)!)
  })
  result.folders = byFolder.filter((g) => g.trackIds.length > 0)
  // まとめた曲があれば、プレイリスト・つなぎも変わるので丸ごと送り直す
  if (merged) broadcast(IPC.libraryReplaced, store.snapshot())
  else if (changed.length > 0) broadcast(IPC.tracksChanged, changed)
  sendProgress({ total: files.length, done: files.length, current: null, finished: true })
  return result
}
