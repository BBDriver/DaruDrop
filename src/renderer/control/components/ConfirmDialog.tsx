// 確認のモーダル（OS 標準の confirm の代わり）。askConfirm(...) で開き、OK なら true を返す。
// 開いているあいだはキー操作をここで止める（Enter・スペースで MIX NOW やタップが動かないように）
import { useEffect, useRef } from 'react'
import { create } from 'zustand'

export interface ConfirmOptions {
  title: string
  message: string
  /** OK ボタンの文字（既定 OK） */
  okLabel?: string
  cancelLabel?: string
  /** 消す・捨てるなど、戻せない操作（OK をオレンジにする） */
  danger?: boolean
}

interface ConfirmState {
  current: (ConfirmOptions & { resolve: (ok: boolean) => void }) | null
}

const useConfirm = create<ConfirmState>(() => ({ current: null }))

/** 確認のモーダルを開く。OK なら true、キャンセル・Esc・外側のクリックなら false */
export function askConfirm(opts: ConfirmOptions): Promise<boolean> {
  // 開いているものがあれば、キャンセル扱いで閉じてから開く
  useConfirm.getState().current?.resolve(false)
  return new Promise((resolve) => {
    useConfirm.setState({
      current: {
        ...opts,
        resolve: (ok) => {
          useConfirm.setState({ current: null })
          resolve(ok)
        },
      },
    })
  })
}

/** App の一番外に1つ置く */
export function ConfirmHost() {
  const c = useConfirm((s) => s.current)
  const okRef = useRef<HTMLButtonElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!c) return
    // 戻せない操作は、うっかり Enter で進まないよう CANCEL を選んだ状態で開く
    ;(c.danger ? cancelRef : okRef).current?.focus()
    const onKey = (e: KeyboardEvent): void => {
      // ほかのショートカットに渡さない
      e.stopPropagation()
      if (e.key === 'Escape') {
        e.preventDefault()
        c.resolve(false)
      } else if (e.key === 'Enter') {
        e.preventDefault()
        // フォーカスしているボタン（Tab で移れる）を押す
        const el = document.activeElement as HTMLElement | null
        if (el && el.closest('.modal')) el.click()
        else c.resolve(!c.danger)
      } else if (e.key !== 'Tab') {
        e.preventDefault()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [c])

  if (!c) return null
  return (
    <div className="modal-backdrop" onPointerDown={(e) => e.target === e.currentTarget && c.resolve(false)}>
      <div className="modal" role="alertdialog" aria-modal="true" aria-labelledby="modal-title" aria-describedby="modal-msg">
        <div className="modal__head">
          <span className="label" id="modal-title">
            {c.title}
          </span>
        </div>
        <p className="modal__msg" id="modal-msg">
          {c.message}
        </p>
        <div className="modal__actions">
          <button ref={cancelRef} className="btn" onClick={() => c.resolve(false)}>
            {c.cancelLabel ?? 'CANCEL'}
          </button>
          <button ref={okRef} className={`btn ${c.danger ? 'btn--danger' : 'btn--ink'}`} onClick={() => c.resolve(true)}>
            {c.okLabel ?? 'OK'}
          </button>
        </div>
      </div>
    </div>
  )
}
