import { join } from 'node:path'
import { app, BrowserWindow, MessageChannelMain, screen, type Display } from 'electron'
import type { DisplayInfo, OutputState } from '@shared/output'
import { watchMaximize } from '../windowChrome'

/**
 * 出力ウィンドウ（F-21）。映像だけを出す。別モニターに全画面で置ける。
 * 操作画面とは MessageChannel で直接つなぎ、解析値とシェーダーを受け取る。
 */
export class OutputWindowManager {
  private win: BrowserWindow | null = null

  constructor(
    private readonly getControl: () => BrowserWindow | null,
    private readonly getPreferredDisplayId: () => number | null,
    private readonly onState: (s: OutputState) => void,
  ) {}

  state(): OutputState {
    const w = this.win
    if (!w || w.isDestroyed()) return { open: false, fullscreen: false, displayId: null }
    return {
      open: true,
      fullscreen: w.isFullScreen(),
      displayId: screen.getDisplayMatching(w.getBounds()).id,
    }
  }

  listDisplays(): DisplayInfo[] {
    const primary = screen.getPrimaryDisplay().id
    const control = this.getControl()
    const controlDisplay = control ? screen.getDisplayMatching(control.getBounds()).id : null
    return screen.getAllDisplays().map((d, i) => ({
      id: d.id,
      label: d.label || `Display ${i + 1}`,
      width: d.size.width,
      height: d.size.height,
      scaleFactor: d.scaleFactor,
      primary: d.id === primary,
      hasControl: d.id === controlDisplay,
    }))
  }

  /** 開いていなければ開き、操作画面とつなぎ直す */
  connect(): void {
    if (this.win && !this.win.isDestroyed()) {
      this.connectPort()
      return
    }
    this.open()
  }

  close(): void {
    if (this.win && !this.win.isDestroyed()) this.win.close()
  }

  /** on を省略すると切り替え */
  setFullscreen(on?: boolean): void {
    const w = this.win
    if (!w || w.isDestroyed()) {
      if (on === false) return
      this.open(true)
      return
    }
    const next = on ?? !w.isFullScreen()
    if (next) {
      const d = this.targetDisplay()
      if (w.isFullScreen()) {
        if (screen.getDisplayMatching(w.getBounds()).id === d.id) return
        // 別のモニターへ移すときは、いったん全画面をやめてから移す
        this.pendingFullscreenOn = d
        w.setFullScreen(false)
        return
      }
      this.enterFullscreenOn(w, d)
    } else {
      this.pendingFullscreenOn = null
      w.setAlwaysOnTop(false)
      w.setFullScreen(false)
    }
    this.emit()
  }

  /**
   * 今の大きさのまま目的のモニターの中央へ移してから全画面にする。
   * 全画面をやめると、Windows はこの位置・大きさに戻す。
   */
  private enterFullscreenOn(w: BrowserWindow, d: Display): void {
    const b = w.getBounds()
    const wa = d.workArea
    const width = Math.min(b.width, wa.width)
    const height = Math.min(b.height, wa.height)
    w.setBounds({
      x: Math.round(wa.x + (wa.width - width) / 2),
      y: Math.round(wa.y + (wa.height - height) / 2),
      width,
      height,
    })
    w.setFullScreen(true)
    w.setAlwaysOnTop(this.isSeparateDisplay(d), 'screen-saver')
  }

  /** 全画面のまま別のモニターへ移す途中で、全画面をやめ終わるのを待っている先 */
  private pendingFullscreenOn: Display | null = null

  /** 全画面のまま別のモニターへ移す */
  moveToPreferredDisplay(): void {
    if (this.win && !this.win.isDestroyed() && this.win.isFullScreen()) this.setFullscreen(true)
  }

  private open(fullscreen = false): void {
    const d = this.targetDisplay()
    const wa = d.workArea
    const width = Math.min(960, wa.width)
    const height = Math.round((width * 9) / 16)
    const win = new BrowserWindow({
      x: Math.round(wa.x + (wa.width - width) / 2),
      y: Math.round(wa.y + (wa.height - height) / 2),
      width,
      height,
      backgroundColor: '#000000',
      title: 'DaruDrop Output',
      autoHideMenuBar: true,
      // OS のタイトルバーは出さず、ウィンドウ表示のときだけ画面の中に黒い細帯を描く
      frame: false,
      show: false,
      webPreferences: {
        preload: join(import.meta.dirname, '../preload/index.cjs'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    })
    this.win = win
    win.setMenuBarVisibility(false)
    watchMaximize(win)
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    win.once('ready-to-show', () => {
      // 操作画面の前に出さない（フォーカスを奪わない）
      win.showInactive()
      if (fullscreen) this.setFullscreen(true)
    })
    win.webContents.on('did-finish-load', () => this.connectPort())
    win.on('enter-full-screen', () => this.emit())
    win.on('leave-full-screen', () => {
      const target = this.pendingFullscreenOn
      this.pendingFullscreenOn = null
      if (target) this.enterFullscreenOn(win, target)
      this.emit()
    })
    win.on('moved', () => this.emit())
    win.on('closed', () => {
      this.win = null
      this.emit()
    })

    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (!app.isPackaged && devUrl) void win.loadURL(`${devUrl}/output/index.html`)
    else void win.loadFile(join(import.meta.dirname, '../renderer/output/index.html'))
    this.emit()
  }

  private connectPort(): void {
    const control = this.getControl()
    const w = this.win
    if (!control || control.isDestroyed() || !w || w.isDestroyed()) return
    const { port1, port2 } = new MessageChannelMain()
    control.webContents.postMessage('output:port', null, [port1])
    w.webContents.postMessage('output:port', null, [port2])
  }

  /** 設定のモニター → 操作画面と別のモニター → メインモニター、の順で選ぶ */
  private targetDisplay(): Display {
    const all = screen.getAllDisplays()
    const preferred = this.getPreferredDisplayId()
    const byPref = all.find((d) => d.id === preferred)
    if (byPref) return byPref
    const control = this.getControl()
    if (control && !control.isDestroyed()) {
      const cd = screen.getDisplayMatching(control.getBounds())
      const other = all.find((d) => d.id !== cd.id)
      if (other) return other
    }
    return screen.getPrimaryDisplay()
  }

  private isSeparateDisplay(d: Display): boolean {
    const control = this.getControl()
    if (!control || control.isDestroyed()) return true
    return screen.getDisplayMatching(control.getBounds()).id !== d.id
  }

  private emit(): void {
    this.onState(this.state())
  }
}
