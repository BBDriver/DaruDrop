import { useEffect, useRef } from 'react'
import type { WaveformData } from '../../audio/waveform'

export interface WaveColors {
  outer: string
  mid: string
  core: string
}

export const DECK_COLORS: Record<'A' | 'B', WaveColors> = {
  A: { outer: '#BFD0F5', mid: '#3D6BE0', core: '#0B1F66' },
  B: { outer: '#FAD2BC', mid: '#E5602F', core: '#5A1E0A' },
}

/**
 * 中心線から上下対称に塗る3層の波形。再生位置の線を毎フレーム描き、クリックでシーク。
 * getWaveform / getPosition は毎フレーム呼ぶ（デコード完了を待たずに表示を始められる）。
 */
export function Waveform({
  getWaveform,
  getPosition,
  colors,
  onSeek,
  height = 72,
}: {
  getWaveform: () => WaveformData | null
  getPosition: () => { position: number; duration: number }
  colors: WaveColors
  onSeek?: (sec: number) => void
  height?: number
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const propsRef = useRef({ getWaveform, getPosition, colors })
  propsRef.current = { getWaveform, getPosition, colors }

  useEffect(() => {
    const canvas = canvasRef.current!
    const g = canvas.getContext('2d')!
    let raf = 0
    let lastData: WaveformData | null = null
    let lastW = 0
    let lastH = 0
    // 波形本体は変わったときだけ描き、毎フレームは再生位置の線だけ重ねる
    const base = document.createElement('canvas')
    const bg = base.getContext('2d')!

    const drawBase = (data: WaveformData | null, w: number, h: number): void => {
      base.width = w
      base.height = h
      bg.clearRect(0, 0, w, h)
      const mid = h / 2
      if (data) {
        const { colors: c } = propsRef.current
        const layer = (vals: Float32Array, color: string): void => {
          bg.fillStyle = color
          bg.beginPath()
          bg.moveTo(0, mid)
          for (let x = 0; x < w; x++) {
            const v = vals[Math.floor((x / w) * data.bins)] ?? 0
            bg.lineTo(x, mid - v * (mid - 2))
          }
          for (let x = w - 1; x >= 0; x--) {
            const v = vals[Math.floor((x / w) * data.bins)] ?? 0
            bg.lineTo(x, mid + v * (mid - 2))
          }
          bg.closePath()
          bg.fill()
        }
        layer(data.outer, c.outer)
        layer(data.mid, c.mid)
        layer(data.core, c.core)
      }
      bg.fillStyle = '#111111'
      bg.fillRect(0, Math.floor(mid), w, 1)
    }

    const frame = (): void => {
      const dpr = window.devicePixelRatio || 1
      const w = Math.max(1, Math.floor(canvas.clientWidth * dpr))
      const h = Math.max(1, Math.floor(canvas.clientHeight * dpr))
      const data = propsRef.current.getWaveform()
      if (w !== lastW || h !== lastH || data !== lastData) {
        canvas.width = w
        canvas.height = h
        drawBase(data, w, h)
        lastW = w
        lastH = h
        lastData = data
      }
      g.clearRect(0, 0, w, h)
      g.drawImage(base, 0, 0)
      const { position, duration } = propsRef.current.getPosition()
      if (duration > 0) {
        const x = Math.round((position / duration) * w)
        // 再生済みの部分を少し白くする
        g.fillStyle = 'rgba(245,245,242,0.55)'
        g.fillRect(0, 0, x, h)
        g.fillStyle = '#111111'
        g.fillRect(x - Math.ceil(dpr / 2), 0, Math.max(1, Math.round(dpr * 1.5)), h)
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [])

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>): void => {
    if (!onSeek) return
    const { duration } = getPosition()
    if (duration <= 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    const ratio = (e.clientX - rect.left) / rect.width
    onSeek(Math.max(0, Math.min(1, ratio)) * duration)
  }

  return (
    <canvas
      ref={canvasRef}
      className={`waveform ${onSeek ? 'waveform--seekable' : ''}`}
      style={{ height }}
      onClick={handleClick}
    />
  )
}
