import { useEffect, useState } from 'react'
import { FX_KINDS, type FxKind } from '@shared/layers'
import { useLibrary } from '../state/library'
import { fxDown, fxUp, useLayers } from '../state/layers'

export const FX_LABEL: Record<FxKind, string> = { flash: 'FLASH', rgb: 'RGB', glitch: 'GLITCH', invert: 'INVERT', strobe: 'STROBE' }

/** 出力の仕上げのパッド（押している間だけ効く。V-5）と AUTO。LIVE の右下に置く */
export function FxPads() {
  const held = useLayers((s) => s.held)
  const auto = useLibrary((s) => s.settings.fxAuto)
  const lastDropAt = useLayers((s) => s.lastDropAt)
  const [, tick] = useState(0)
  // ドロップの印を少しの間だけ光らせる
  useEffect(() => {
    if (lastDropAt === null) return
    const id = window.setTimeout(() => tick((n) => n + 1), 1600)
    return () => window.clearTimeout(id)
  }, [lastDropAt])
  const dropLit = lastDropAt !== null && performance.timeOrigin + performance.now() - lastDropAt < 1500
  return (
    <div className="fx-pads fx-pads--compact">
      <div className="fx-pads__head">
        <span className="label">FX</span>
        <span className="fx-pads__gap" />
        <span className={`tag ${dropLit ? 'tag--hot' : 'tag--off'}`} title="ドロップを見分けたときに光る（A-1）">
          DROP
        </span>
        <button
          className={`btn btn--small ${auto ? 'is-on' : ''}`}
          title="オートVJに任せる：ドロップでフラッシュとグリッチ、拍で少し RGB、つなぎのカットでグリッチ（強さは SETTINGS）"
          onClick={() => useLibrary.getState().updateSettings({ fxAuto: !auto })}
        >
          AUTO
        </button>
      </div>
      {FX_KINDS.map((k, i) => (
        <button
          key={k}
          className={`btn btn--small fx-pad ${held.includes(k) ? 'is-held' : ''}`}
          title={`キー ${i + 1}（押している間だけ。FLASH は1回）`}
          onPointerDown={(e) => {
            ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
            fxDown(k)
          }}
          onPointerUp={() => fxUp(k)}
          onPointerCancel={() => fxUp(k)}
          onKeyDown={(e) => {
            if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) {
              e.preventDefault()
              e.stopPropagation()
              fxDown(k)
            }
          }}
          onKeyUp={(e) => {
            if (e.key === ' ' || e.key === 'Enter') fxUp(k)
          }}
        >
          {FX_LABEL[k]}
        </button>
      ))}
    </div>
  )
}
