import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { EQ_BANDS, EQ_MAX_DB, EQ_PRESETS, FLAT_GAINS, freqToX, matchPreset, responseDb, sanitizeGains, solveFilterGains } from '@shared/eq'
import { useLibrary } from '../state/library'
import { player } from '../state/player'
import { Panel } from './Frame'

const H = 200
const PAD_L = 44
const PAD_R = 16
const PAD_T = 14
const PAD_B = 14
/** 描く範囲（Hz）：一番下と一番上の帯域より少し外まで */
const F_LO = 40
const F_HI = 20000

/**
 * マスターのイコライザ（SETTINGS › AUDIO）。6つの点を上下にドラッグして ±12dB で動かす。
 * 曲線は実際のフィルターの特性（帯域どうしの重なりも含む）をそのまま描く
 */
export function EqPanel() {
  const enabled = useLibrary((s) => s.settings.eqEnabled)
  const saved = useLibrary((s) => s.settings.eqGains)
  const userPresets = useLibrary((s) => s.settings.eqUserPresets)
  const updateSettings = useLibrary((s) => s.updateSettings)
  const savedGains = useMemo(() => sanitizeGains(saved), [saved])
  /** ドラッグ中の値（離したときに保存する） */
  const [dragGains, setDragGains] = useState<number[] | null>(null)
  const gains = dragGains ?? savedGains
  const [dragIdx, setDragIdx] = useState<number | null>(null)
  const [naming, setNaming] = useState<string | null>(null)

  const hostRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(560)
  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setWidth(Math.max(280, Math.round(el.clientWidth))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const plotW = width - PAD_L - PAD_R
  const plotH = H - PAD_T - PAD_B
  const lx = freqToX(F_LO)
  const hx = freqToX(F_HI)
  const xOf = (f: number): number => Math.round(PAD_L + ((freqToX(f) - lx) / (hx - lx)) * plotW)
  const yOf = (db: number): number => PAD_T + ((EQ_MAX_DB - db) / (2 * EQ_MAX_DB)) * plotH
  const dbOfY = (y: number): number => {
    const db = EQ_MAX_DB - ((y - PAD_T) / plotH) * 2 * EQ_MAX_DB
    return Math.round(Math.min(EQ_MAX_DB, Math.max(-EQ_MAX_DB, db)) * 2) / 2
  }

  // 実際の特性の曲線（画面の 2px ごと）。点を通るように直したフィルターの値で描く
  const curve = useMemo(() => {
    const filterGains = solveFilterGains(gains)
    const pts: string[] = []
    for (let x = PAD_L; x <= PAD_L + plotW; x += 2) {
      const f = 20 * Math.pow(1000, lx + ((x - PAD_L) / plotW) * (hx - lx))
      const db = Math.max(-EQ_MAX_DB - 2, Math.min(EQ_MAX_DB + 2, responseDb(filterGains, f)))
      pts.push(`${x},${yOf(db).toFixed(1)}`)
    }
    return pts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gains, plotW])

  const allPresets = [...EQ_PRESETS.map((p) => ({ id: p.id, label: p.label, gains: p.gains, user: false })), ...userPresets.map((p, i) => ({ id: `user:${i}`, label: p.name, gains: sanitizeGains(p.gains), user: true }))]
  const presetId = matchPreset(gains, allPresets) ?? 'manual'
  const current = allPresets.find((p) => p.id === presetId)

  const commit = (g: number[]): void => {
    setDragGains(null)
    updateSettings({ eqGains: g })
  }

  const onPointerDown = (i: number) => (e: ReactPointerEvent<SVGCircleElement>) => {
    e.preventDefault()
    ;(e.target as Element).setPointerCapture(e.pointerId)
    setDragIdx(i)
    setDragGains(gains)
  }
  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (dragIdx === null || !dragGains) return
    const rect = e.currentTarget.getBoundingClientRect()
    const db = dbOfY(e.clientY - rect.top)
    if (db === dragGains[dragIdx]) return
    const next = dragGains.slice()
    next[dragIdx] = db
    setDragGains(next)
    // 保存はせず、音だけすぐ変える
    player.setEq(enabled, next)
  }
  const onPointerUp = () => {
    if (dragIdx === null) return
    setDragIdx(null)
    if (dragGains) commit(dragGains)
  }

  const zeroY = yOf(0)
  return (
    <Panel
      label="EQUALIZER"
      right={
        <button className={`btn btn--small ${enabled ? 'is-on' : ''}`} onClick={() => updateSettings({ eqEnabled: !enabled })}>
          {enabled ? 'ON' : 'OFF'}
        </button>
      }
    >
      <div className="eq">
        <div className="eq__bar">
          <span className="label">PRESET</span>
          <select
            className="input"
            value={presetId}
            onChange={(e) => {
              const p = allPresets.find((x) => x.id === e.target.value)
              if (p) commit(p.gains)
            }}
          >
            <option value="manual" disabled>
              MANUAL
            </option>
            {allPresets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.user ? `★ ${p.label}` : p.label}
              </option>
            ))}
          </select>
          {naming === null ? (
            <button className="btn btn--small" onClick={() => setNaming('')} disabled={presetId !== 'manual'} title="今の形をプリセットとして保存する">
              SAVE PRESET
            </button>
          ) : (
            <form
              className="eq__name"
              onSubmit={(e) => {
                e.preventDefault()
                const name = naming.trim()
                if (name) updateSettings({ eqUserPresets: [...userPresets.filter((p) => p.name !== name), { name, gains }] })
                setNaming(null)
              }}
            >
              <input
                className="input"
                autoFocus
                placeholder="プリセット名"
                value={naming}
                onChange={(e) => setNaming(e.target.value)}
                onKeyDown={(e) => e.key === 'Escape' && setNaming(null)}
              />
              <button className="btn btn--small" type="submit" disabled={!naming.trim()}>
                OK
              </button>
            </form>
          )}
          {current?.user && (
            <button
              className="btn btn--small"
              onClick={() => updateSettings({ eqUserPresets: userPresets.filter((p) => p.name !== current.label) })}
              title="このプリセットを消す（今の形はそのまま）"
            >
              DELETE
            </button>
          )}
        </div>

        <div ref={hostRef} className={`eq__graph ${enabled ? '' : 'is-off'}`}>
          <svg width={width} height={H + 24} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
            <defs>
              <linearGradient id="eq-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="var(--a-mid)" stopOpacity="0.35" />
                <stop offset="1" stopColor="var(--a-mid)" stopOpacity="0.03" />
              </linearGradient>
            </defs>
            {/* 目盛り */}
            {EQ_BANDS.map((b) => (
              <line key={b.freq} x1={xOf(b.freq) + 0.5} x2={xOf(b.freq) + 0.5} y1={PAD_T} y2={PAD_T + plotH} className="eq__grid" />
            ))}
            <line x1={PAD_L} x2={PAD_L + plotW} y1={Math.round(zeroY) + 0.5} y2={Math.round(zeroY) + 0.5} className="eq__zero" />
            <text x={PAD_L - 6} y={yOf(EQ_MAX_DB) + 4} className="eq__db">
              +{EQ_MAX_DB}dB
            </text>
            <text x={PAD_L - 6} y={zeroY + 4} className="eq__db">
              0
            </text>
            <text x={PAD_L - 6} y={yOf(-EQ_MAX_DB) + 4} className="eq__db">
              -{EQ_MAX_DB}dB
            </text>
            {/* 特性 */}
            <polygon points={`${PAD_L},${PAD_T + plotH} ${curve.join(' ')} ${PAD_L + plotW},${PAD_T + plotH}`} fill="url(#eq-fill)" />
            <polyline points={curve.join(' ')} className="eq__curve" />
            {/* 点 */}
            {EQ_BANDS.map((b, i) => (
              <g key={b.freq}>
                <circle
                  cx={xOf(b.freq)}
                  cy={yOf(gains[i])}
                  r={dragIdx === i ? 7 : 6}
                  className={`eq__pt ${dragIdx === i ? 'is-drag' : ''}`}
                  onPointerDown={onPointerDown(i)}
                  onDoubleClick={() => {
                    const next = gains.slice()
                    next[i] = 0
                    commit(next)
                  }}
                >
                  <title>{`${b.label}：${gains[i] > 0 ? '+' : ''}${gains[i]}dB（ダブルクリックで 0）`}</title>
                </circle>
                {dragIdx === i && (
                  <text x={xOf(b.freq)} y={yOf(gains[i]) - 12} className="eq__val">
                    {gains[i] > 0 ? '+' : ''}
                    {gains[i]}dB
                  </text>
                )}
                <text x={xOf(b.freq)} y={H + 18} className="eq__freq">
                  {b.label}
                </text>
              </g>
            ))}
          </svg>
        </div>

        <div className="eq__bar">
          <span className="small dim">点を上下にドラッグ（0.5dB 刻み）。持ち上げた分だけ全体の音量を下げて、音割れを防ぐ。映像の反応には影響しない</span>
          <button className="btn btn--small" onClick={() => commit(FLAT_GAINS)} disabled={gains.every((g) => g === 0)}>
            RESET
          </button>
        </div>
      </div>
    </Panel>
  )
}
