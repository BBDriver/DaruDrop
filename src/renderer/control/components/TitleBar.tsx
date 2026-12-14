// 操作画面のタイトルバー（図面の表題欄）。OS のバーの代わりに、細い枠で区切った欄を並べる。
// 斜線の欄をつかむとウィンドウを動かせる（ダブルクリックで最大化）。右端に最小化・最大化・閉じる
import { useEffect, useState } from 'react'
import { useLibrary } from '../state/library'
import { usePlayer } from '../state/player'
import { useShaders } from '../state/shaders'
import type { Screen } from './Header'

export function TitleBar({ screen }: { screen: Screen }) {
  const output = useShaders((s) => s.output)
  const stats = useShaders((s) => s.stats)
  const status = usePlayer((s) => s.status)
  const deck = usePlayer((s) => s.activeDeck)
  const showFps = useLibrary((s) => s.settings.showFps)
  const maximized = useMaximized()

  const out = !output.open ? 'CLOSED' : `${stats ? `${stats.width}×${stats.height}${stats.scale < 1 ? ` ×${stats.scale}${stats.auto ? 'A' : ''}` : ''}${showFps ? ` · ${stats.fps}FPS` : ''}` : 'OPEN'}${output.fullscreen ? ' · FULL' : ''}`
  const deckText = status === 'stopped' ? 'IDLE' : `${deck} ${status === 'paused' ? '❚❚' : status === 'loading' ? '…' : '▶'}`

  return (
    <div className="titlebar" onDoubleClick={(e) => e.target === e.currentTarget && void window.daru.window.toggleMaximize()}>
      <div className="titlebar__cell">
        <b>DARUDROP</b>
        <span className="titlebar__k">REV</span>0.1
      </div>
      <div className="titlebar__cell">
        <span className="titlebar__k">WINDOW</span>CONTROL
        <span className="titlebar__k">VIEW</span>
        {screen}
      </div>
      <div className="titlebar__drag">
        <span>DRAG</span>
      </div>
      <div className="titlebar__cell">
        <span className="titlebar__k">OUT</span>
        {out}
        <span className="titlebar__k">DECK</span>
        {deckText}
      </div>
      <WindowButtons maximized={maximized} />
    </div>
  )
}

/** 最大化しているか（ボタンの形を変える） */
export function useMaximized(): boolean {
  const [max, setMax] = useState(false)
  useEffect(() => {
    void window.daru.window.isMaximized().then(setMax)
    return window.daru.window.onMaximized(setMax)
  }, [])
  return max
}

export function WindowButtons({ maximized }: { maximized: boolean }) {
  return (
    <div className="winbtns">
      <button className="winbtn" title="最小化" aria-label="最小化" onClick={() => void window.daru.window.minimize()}>
        <svg viewBox="0 0 10 10">
          <path d="M0 5.5h10" />
        </svg>
      </button>
      <button
        className="winbtn"
        title={maximized ? '元のサイズに戻す' : '最大化'}
        aria-label={maximized ? '元のサイズに戻す' : '最大化'}
        onClick={() => void window.daru.window.toggleMaximize()}
      >
        {maximized ? (
          <svg viewBox="0 0 10 10">
            <rect x=".5" y="2.5" width="7" height="7" />
            <path d="M2.5 2.5V.5h7v7h-2" />
          </svg>
        ) : (
          <svg viewBox="0 0 10 10">
            <rect x=".5" y=".5" width="9" height="9" />
          </svg>
        )}
      </button>
      <button className="winbtn winbtn--close" title="閉じる" aria-label="閉じる" onClick={() => void window.daru.window.close()}>
        <svg viewBox="0 0 10 10">
          <path d="M0 0l10 10M10 0L0 10" />
        </svg>
      </button>
    </div>
  )
}
