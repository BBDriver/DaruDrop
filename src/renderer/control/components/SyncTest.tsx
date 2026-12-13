import { useEffect, useRef, useState } from 'react'
import { beatAt, wallMs } from '@shared/beatClock'
import { useLibrary } from '../state/library'
import { currentBeatClock, DISPLAY_LEAD_SEC, player, usePlayer } from '../state/player'

/**
 * 音と映像のズレ補正（SETTINGS › AUDIO）。
 * 測定中は 120BPM のクリックが鳴り、四角が拍の頭で光る（出力画面の u_beat も同じ時計）。
 * 光るのが音より早ければ＋、遅ければ−へ動かして、同時に感じるところに合わせる。
 */
export function SyncSettings() {
  const offset = useLibrary((s) => s.settings.avOffsetMs)
  const updateSettings = useLibrary((s) => s.updateSettings)
  const testing = usePlayer((s) => s.syncTest)
  const status = usePlayer((s) => s.status)
  const flashRef = useRef<HTMLDivElement>(null)
  const [latencyMs, setLatencyMs] = useState(0)

  useEffect(() => {
    let raf = 0
    let lastLat = -1
    const frame = (): void => {
      const lead = DISPLAY_LEAD_SEC - useLibrary.getState().settings.avOffsetMs / 1000
      const v = beatAt(currentBeatClock(), wallMs(), lead)
      const el = flashRef.current
      if (el) {
        el.style.opacity = String(v.beat)
        el.dataset.down = v.beatInBar === 0 ? '1' : '0'
      }
      const lat = Math.round(player.outputLatencySec() * 1000)
      if (lat !== lastLat) {
        lastLat = lat
        setLatencyMs(lat)
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [])

  // 画面を離れたら測定をやめる
  useEffect(() => () => void player.setSyncTest(false), [])

  const set = (v: number): void => updateSettings({ avOffsetMs: Math.max(-200, Math.min(200, Math.round(v))) })

  return (
    <>
      <div className="form-row">
        <span className="label">A/V OFFSET</span>
        <div className="sync__ctl">
          <button className="btn btn--small" onClick={() => set(offset - 5)} aria-label="5ms 減らす">
            −5
          </button>
          <input
            className="sync__range"
            type="range"
            min={-200}
            max={200}
            step={1}
            value={offset}
            onChange={(e) => set(Number(e.target.value))}
            onDoubleClick={() => set(0)}
            title="映像を音に対してずらす（＋で映像を遅らせる）。ダブルクリックで 0"
          />
          <button className="btn btn--small" onClick={() => set(offset + 5)} aria-label="5ms 増やす">
            +5
          </button>
        </div>
        <span className="mono small sync__val">{offset > 0 ? `+${offset}` : offset} ms</span>
      </div>
      <div className="form-row form-row--stack">
        <span className="label">SYNC TEST</span>
        <div className="sync__ctl">
          <button
            className={`btn ${testing ? 'is-on' : ''}`}
            disabled={status !== 'stopped' && !testing}
            onClick={() => void player.setSyncTest(!testing)}
            title={status !== 'stopped' ? '曲を止めてから測定してください' : undefined}
          >
            {testing ? 'STOP' : 'START'}
          </button>
          <div className="sync__box">
            <div ref={flashRef} className="sync__flash" />
          </div>
          <span className="mono small dim">出力の遅延（自動で補正）{latencyMs} ms</span>
        </div>
        <span className="small dim sync__help">
          曲を止めて START を押すと、120 BPM のクリックと四角（出力画面も）が点滅します。同時に感じるように A/V OFFSET を合わせてください。光るのが早ければ＋へ、遅ければ−へ。
        </span>
      </div>
    </>
  )
}
