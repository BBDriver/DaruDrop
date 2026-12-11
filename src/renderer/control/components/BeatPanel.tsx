import { useEffect, useRef, useState } from 'react'
import { beatAt, wallMs } from '@shared/beatClock'
import { Panel } from './Frame'
import { useLibrary } from '../state/library'
import { currentBeatClock, DISPLAY_LEAD_SEC, player } from '../state/player'

interface BeatView {
  bpm: number
  bar: number
  beatInBar: number
  beatsPerBar: number
  playing: boolean
}

/**
 * 拍のインジケーター。1小節の拍数だけマスを並べ、今の拍を黒く塗る。
 * 出力画面と同じ時計（出力の遅延とズレ補正を反映）で動くので、耳で聞いた拍と同時に切り替わる。
 * 拍が変わったときだけ描き直す（毎フレームは計算だけ）。
 */
export function BeatPanel() {
  const [view, setView] = useState<BeatView | null>(null)
  const lastKey = useRef('')
  const lock = useLibrary((s) => s.settings.beatLock)

  useEffect(() => {
    let raf = 0
    const frame = (): void => {
      const b = player.getBeat()
      let next: BeatView | null = null
      if (b) {
        const lead = DISPLAY_LEAD_SEC - useLibrary.getState().settings.avOffsetMs / 1000
        const v = beatAt(currentBeatClock(), wallMs(), lead)
        const beatNow = b.beat + (b.playing ? lead * (b.bpm / 60) : 0)
        // 小節番号は拍の進み分を足して求め直す（beatInBar は時計の値）
        const barShift = Math.floor((b.beatInBar + (beatNow - b.beat)) / b.beatsPerBar)
        next = { bpm: b.bpm, bar: b.bar + barShift, beatInBar: v.beatInBar, beatsPerBar: b.beatsPerBar, playing: b.playing }
      }
      const key = next ? `${next.bpm}|${next.bar}|${next.beatInBar}|${next.beatsPerBar}|${next.playing}` : ''
      if (key !== lastKey.current) {
        lastKey.current = key
        setView(next)
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [])

  const cells = view ? Array.from({ length: view.beatsPerBar }, (_, i) => i) : [0, 1, 2, 3]
  return (
    <Panel
      label="BEAT"
      right={lock ? <span className="tag">LOCKED</span> : undefined}
    >
      <div className="beat">
        <div className="beat__bpm">
          <span className="mono beat__num">{view ? formatBpm(view.bpm) : '—'}</span>
          <span className="label">BPM</span>
        </div>
        <div className={`cells beat__cells ${view?.playing ? '' : 'is-idle'}`}>
          {cells.map((i) => (
            <span key={i} className={`cell ${view && i === view.beatInBar ? 'is-on' : ''} ${i === 0 ? 'cell--down' : ''}`} />
          ))}
        </div>
        <div className="beat__bar">
          <span className="label">BAR</span>
          <span className="mono">{view ? Math.max(0, view.bar + 1) : '—'}</span>
          <span className="label">SIG</span>
          <span className="mono">{view ? `${view.beatsPerBar}/4` : '—'}</span>
        </div>
      </div>
    </Panel>
  )
}

export function formatBpm(bpm: number): string {
  return Number.isInteger(bpm) ? String(bpm) : bpm.toFixed(2).replace(/0$/, '')
}
