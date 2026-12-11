import { useEffect, useRef } from 'react'
import type { AnalysisFrame } from '@shared/analysis'
import { player } from '../state/player'

const DOTS = 14
const BANDS: { key: keyof AnalysisFrame; label: string }[] = [
  { key: 'bass', label: 'BASS' },
  { key: 'mid', label: 'MID' },
  { key: 'high', label: 'HIGH' },
  { key: 'level', label: 'LVL' },
]

/**
 * ドットの縦列のメーター。毎フレーム React を通さず、点の class だけ書き換える。
 */
export function DotMeters() {
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const cols = [...rootRef.current!.querySelectorAll<HTMLElement>('.meter__col')]
    const dots = cols.map((c) => [...c.querySelectorAll<HTMLElement>('.meter__dot')])
    const lit = cols.map(() => -1)
    let raf = 0
    const frame = (): void => {
      const a = player.analyzer.latest
      BANDS.forEach((b, i) => {
        const n = Math.round(a[b.key] * DOTS)
        if (n === lit[i]) return
        lit[i] = n
        // 下から n 個を点ける（DOM は上から並んでいる）
        dots[i].forEach((d, j) => d.classList.toggle('is-on', DOTS - 1 - j < n))
      })
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [])

  return (
    <div className="meter" ref={rootRef}>
      {BANDS.map((b) => (
        <div key={b.key} className={`meter__col meter__col--${b.key}`}>
          <div className="meter__dots">
            {Array.from({ length: DOTS }, (_, j) => (
              <span key={j} className="meter__dot" />
            ))}
          </div>
          <span className="label meter__label">{b.label}</span>
        </div>
      ))}
    </div>
  )
}
