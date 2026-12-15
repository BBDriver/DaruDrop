// MIX の録音（F-1）のファイル書き込み。画面から届いた PCM を少しずつ足していき、
// 足すたびに WAV の頭の大きさも直す（アプリが落ちても、それまでの分を読める形で残す）。
import { promises as fsp, openSync, writeSync, closeSync, statfsSync, mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { IPC } from '@shared/ipc'
import {
  RECORD_MIN_FREE_BYTES,
  WAV_HEADER_BYTES,
  buildCue,
  recordFileStem,
  wavHeader,
  type RecordBits,
  type RecordMark,
  type RecordStatus,
} from '@shared/recording'
import type { LibraryStore } from '../store/libraryStore'

/** 録音の既定の保存先（ミュージック\DaruDrop） */
export const defaultRecordFolder = (): string => join(app.getPath('music'), 'DaruDrop')

interface Session {
  fd: number
  path: string
  sampleRate: number
  bits: RecordBits
  dataBytes: number
  title: string
  marks: RecordMark[]
  lastFreeCheck: number
}

export function registerRecorderIpc(deps: { store: LibraryStore; broadcast: (ch: string, p: unknown) => void }): void {
  const { store, broadcast } = deps
  let s: Session | null = null
  let lastPath: string | null = null

  const status = (stoppedReason: string | null = null): RecordStatus => ({
    recording: !!s,
    path: s?.path ?? lastPath,
    seconds: s ? s.dataBytes / (s.sampleRate * 2 * (s.bits / 8)) : 0,
    bytes: s ? s.dataBytes + WAV_HEADER_BYTES : 0,
    stoppedReason,
  })
  const folder = (): string => store.getSettings().recordFolder || defaultRecordFolder()

  const finish = (reason: string | null): RecordStatus => {
    if (!s) return status(reason)
    const cur = s
    s = null
    try {
      writeSync(cur.fd, wavHeader(cur.sampleRate, 2, cur.bits, cur.dataBytes), 0, WAV_HEADER_BYTES, 0)
    } catch { /* 頭は書きながら直しているので、最後に書けなくても読める */ }
    try { closeSync(cur.fd) } catch { /* 閉じられなくても続ける */ }
    try {
      writeFileSync(cur.path.replace(/\.wav$/i, '.cue'), buildCue(basename(cur.path), cur.title, cur.marks), 'utf8')
    } catch (e) {
      console.warn('[recorder] .cue を書けませんでした', e)
    }
    lastPath = cur.path
    const st = status(reason)
    broadcast(IPC.recordStatus, st)
    return st
  }

  ipcMain.handle(IPC.recordStart, (_e, opts: { sampleRate: number; playlistName: string | null }) => {
    if (s) return status()
    const dir = folder()
    mkdirSync(dir, { recursive: true })
    const free = freeBytes(dir)
    if (free !== null && free < RECORD_MIN_FREE_BYTES) throw new Error('保存先の空きが 2 GB より少ないので、録音できません')
    const bits: RecordBits = store.getSettings().recordBits === 16 ? 16 : 24
    const stem = recordFileStem(new Date(), opts.playlistName)
    let path = join(dir, `${stem}.wav`)
    for (let i = 2; existsSync(path); i++) path = join(dir, `${stem}_${i}.wav`)
    const fd = openSync(path, 'w')
    const sampleRate = Math.round(opts.sampleRate) || 48000
    writeSync(fd, wavHeader(sampleRate, 2, bits, 0))
    s = { fd, path, sampleRate, bits, dataBytes: 0, title: stem, marks: [], lastFreeCheck: Date.now() }
    const st = status()
    broadcast(IPC.recordStatus, st)
    return st
  })

  // 届くたびに足す（invoke ではなく send：返事を待たない）
  ipcMain.on(IPC.recordAppend, (_e, chunk: Uint8Array) => {
    if (!s || !(chunk instanceof Uint8Array) || chunk.length === 0) return
    try {
      writeSync(s.fd, chunk, 0, chunk.length, WAV_HEADER_BYTES + s.dataBytes)
      s.dataBytes += chunk.length
      writeSync(s.fd, wavHeader(s.sampleRate, 2, s.bits, s.dataBytes), 0, WAV_HEADER_BYTES, 0)
    } catch (e) {
      finish(`書き込めませんでした：${(e as Error).message}`)
      return
    }
    if (Date.now() - s.lastFreeCheck > 10_000) {
      s.lastFreeCheck = Date.now()
      const free = freeBytes(s.path)
      if (free !== null && free < RECORD_MIN_FREE_BYTES) finish('保存先の空きが 2 GB を切ったので止めました')
      else if (s.dataBytes > 4_000_000_000) finish('WAV の大きさの上限（4 GB）に近づいたので止めました')
    }
  })

  ipcMain.handle(IPC.recordMark, (_e, m: RecordMark) => {
    if (!s || !m || typeof m.title !== 'string') return
    s.marks.push({ sec: Math.max(0, Number(m.sec) || 0), title: m.title, artist: String(m.artist ?? '') })
  })
  ipcMain.handle(IPC.recordStop, () => finish(null))
  ipcMain.handle(IPC.recordStatusGet, () => status())
  ipcMain.handle(IPC.recordOpenFolder, async () => {
    const dir = folder()
    await fsp.mkdir(dir, { recursive: true })
    if (lastPath) shell.showItemInFolder(lastPath)
    else await shell.openPath(dir)
  })
  ipcMain.handle(IPC.recordDefaultFolder, () => defaultRecordFolder())
  // 続きから（F-2）：小さいファイルなので、届くたびにすぐ書く（落ちても残る）
  const resumePath = join(app.getPath('userData'), 'resume.json')
  ipcMain.on(IPC.resumeSave, (_e, json: unknown) => {
    if (typeof json !== 'string' || json.length > 4096) return
    try { writeFileSync(resumePath, json, 'utf8') } catch { /* 書けなくても続ける */ }
  })
  ipcMain.handle(IPC.resumeGet, async () => fsp.readFile(resumePath, 'utf8').catch(() => null))
  // 長く動かしたときの様子（F-7）：全プロセスのメモリ（作業セット）の合計
  ipcMain.handle(IPC.systemStats, () => {
    const m = app.getAppMetrics()
    const kb = m.reduce((a, p) => a + (p.memory?.workingSetSize ?? 0), 0)
    return { memoryMb: Math.round(kb / 1024), processes: m.length }
  })
  ipcMain.handle(IPC.recordPickFolder, async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts: Electron.OpenDialogOptions = { title: '録音の保存先を選ぶ', defaultPath: folder(), properties: ['openDirectory', 'createDirectory'] }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || !res.filePaths[0]) return null
    broadcast(IPC.settingsChanged, store.saveSettings({ recordFolder: res.filePaths[0] }))
    return res.filePaths[0]
  })

  app.on('before-quit', () => { if (s) finish('アプリを終えたので止めました') })
}

function freeBytes(path: string): number | null {
  try {
    const st = statfsSync(path)
    return Number(st.bavail) * Number(st.bsize)
  } catch {
    return null
  }
}
