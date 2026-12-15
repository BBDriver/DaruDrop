// LIVE の REC（F-1）。押すとマスターの音を WAV に書き始め、もう一度押すと止める（.cue も残す）
import { useEffect, useState } from 'react'
import { startRecording, stopRecording, useRecorder } from '../state/recorder'
import { useLibrary } from '../state/library'

const hms = (s: number): string =>
  [s / 3600, (s / 60) % 60, s % 60].map((v) => String(Math.floor(v)).padStart(2, '0')).join(':')

export function RecButton() {
  const { status, busy, error, startedAt } = useRecorder()
  const bits = useLibrary((s) => s.settings.recordBits)
  const [, tick] = useState(0)
  useEffect(() => {
    if (!status.recording) return
    const id = window.setInterval(() => tick((n) => n + 1), 500)
    return () => window.clearInterval(id)
  }, [status.recording])
  const sec = status.recording ? (performance.now() - startedAt) / 1000 : 0
  const mb = status.recording ? (sec * 48000 * 2 * (bits / 8)) / 1e6 : 0
  const file = status.path ? status.path.split(/[\\/]/).pop() : null
  return (
    <div className={`rec ${status.recording ? 'is-rec' : ''}`}>
      <button
        className={`btn rec__btn ${status.recording ? 'is-on' : ''}`}
        disabled={busy}
        onClick={() => void (status.recording ? stopRecording() : startRecording())}
        title={status.recording ? `録音を止めて保存する（${file}）` : 'スピーカーに出している音を WAV に録音する'}
      >
        <span className="rec__dot" aria-hidden="true" />
        {status.recording ? 'STOP' : 'REC'}
      </button>
      {status.recording ? (
        <span className="mono small rec__time">
          {hms(sec)} <span className="dim">{mb >= 1000 ? `${(mb / 1000).toFixed(2)} GB` : `${mb.toFixed(0)} MB`}</span>
        </span>
      ) : error ? (
        <span className="mono small rec__err ellipsis" title={error}>{error}</span>
      ) : file ? (
        <button className="btn btn--small rec__open ellipsis" onClick={() => void window.daru.record.openFolder()} title={status.path ?? ''}>
          SAVED · {file}
        </button>
      ) : null}
    </div>
  )
}
