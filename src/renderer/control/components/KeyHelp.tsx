// キー操作の一覧（F-6）。? キーで開き、Esc か ? でもう一度押すと閉じる
import { useEffect } from 'react'
import { create } from 'zustand'

export const useKeyHelp = create<{ open: boolean }>(() => ({ open: false }))
export const toggleKeyHelp = (): void => useKeyHelp.setState((s) => ({ open: !s.open }))

/** 画面ごとのキー（App.tsx・各画面の keydown と合わせる） */
const GROUPS: { title: string; keys: [string, string][] }[] = [
  {
    title: 'どこでも（入力欄の外）',
    keys: [
      ['Enter', 'MIX NOW（今すぐ次の曲へつなぐ）'],
      ['Space', 'TAP（拍を叩いて BPM を合わせる）'],
      ['[ / ]', '今の曲の BPM を半分・倍に'],
      ['L', 'ビートロック'],
      ['A', 'オートVJ の ON・OFF'],
      ['H', 'HOLD（今のシェーダーのまま）'],
      ['← / →', '前・次のシェーダー'],
      ['1〜5', 'FX（FLASH・RGB・GLITCH・INVERT・STROBE）押している間'],
      ['F', '出力の全画面'],
      ['?', 'この一覧'],
    ],
  },
  {
    title: 'TIMELINE',
    keys: [
      ['Ctrl+S', '保存'],
      ['Ctrl+Z', '元に戻す'],
      ['Ctrl+Shift+Z / Ctrl+Y', 'やり直す'],
      ['← / →', '区間を SNAP ずつ動かす（Alt で 1 小節）'],
      ['Shift+← / →', '区間の長さを変える'],
      ['Delete', '区間を消す'],
      ['Esc', '選ぶのをやめる'],
    ],
  },
  {
    title: 'TRANSITION',
    keys: [
      ['Delete', '選んだ点を消す'],
      ['Esc', '選ぶのをやめる・プレイリストへ戻る'],
    ],
  },
  {
    title: 'EDITOR・SCENES',
    keys: [
      ['Ctrl+S', '保存'],
      ['Ctrl+Enter', 'LIVE CODE で出力へ送る'],
      ['Ctrl+Space', '候補を出す（エディタ）'],
    ],
  },
]

export function KeyHelp() {
  const open = useKeyHelp((s) => s.open)
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        useKeyHelp.setState({ open: false })
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open])
  if (!open) return null
  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && useKeyHelp.setState({ open: false })}>
      <div className="modal keyhelp" role="dialog" aria-modal="true" aria-labelledby="keyhelp-title">
        <div className="modal__head">
          <span className="label" id="keyhelp-title">KEYBOARD SHORTCUTS</span>
          <span style={{ flex: 1 }} />
          <button className="btn btn--small" onClick={() => useKeyHelp.setState({ open: false })}>CLOSE</button>
        </div>
        <div className="keyhelp__body">
          {GROUPS.map((g) => (
            <section key={g.title} className="keyhelp__group">
              <h3 className="label">{g.title}</h3>
              {g.keys.map(([k, v]) => (
                <div key={k} className="keyhelp__row">
                  <kbd className="mono">{k}</kbd>
                  <span>{v}</span>
                </div>
              ))}
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}
