import { useEffect, useState } from 'react'
import { LENGTH_BARS, PRESETS, choiceLabel, presetLabel, type PresetId, type TransitionChoice } from '@shared/transition'
import type { MixInfo } from '../../audio/Player'
import { useLibrary } from '../state/library'
import { player, resolvePair, usePlayer } from '../state/player'
import { openTransition } from '../state/transitionEdit'
import { Panel } from './Frame'

const CELLS = 16

/** 曲の組のつなぎ方（保存した設定か既定）を読む */
/** 曲の組のつなぎ方（保存した設定・既定・AUTO で選んだもの）。保存や設定、曲の情報が変わったら読み直す */
function useMixChoice(fromId: string | null, toId: string | null) {
  useLibrary((s) => s.transitions)
  useLibrary((s) => s.settings)
  useLibrary((s) => s.tracks)
  usePlayer((s) => s.nextTrackId)
  if (!fromId || !toId) return null
  return resolvePair(fromId, toId)
}

/** 画面の値（saved・autoReason を除いたつなぎ方） */
function baseOf(c: ReturnType<typeof resolvePair> | null): TransitionChoice | undefined {
  if (!c) return undefined
  const { saved: _s, autoReason: _a, ...rest } = c
  return rest
}

/** 次のつなぎの予定と今の時刻（10回/秒で読み直す） */
function useNextMix(): { mix: MixInfo | null; now: number } {
  const [v, setV] = useState<{ mix: MixInfo | null; now: number }>({ mix: null, now: 0 })
  useEffect(() => {
    const update = (): void => setV({ mix: player.getNextMix(), now: player.ctx.currentTime })
    update()
    const t = window.setInterval(update, 100)
    return () => window.clearInterval(t)
  }, [])
  return v
}

/** LIVE 右上：次のつなぎ（種類・長さ・残り小節を16マスで表示、EDIT、MIX NOW） */
export function NextMixPanel() {
  const fromId = usePlayer((s) => s.currentTrackId)
  const toId = usePlayer((s) => s.nextTrackId)
  const status = usePlayer((s) => s.status)
  const choice = useMixChoice(fromId, toId)
  const updateTransition = useLibrary((s) => s.updateTransition)
  const setTransition = useLibrary((s) => s.setTransition)
  const { mix, now } = useNextMix()

  const set = (preset: PresetId, lengthBars: number): void => {
    if (fromId && toId) updateTransition(fromId, toId, { preset, lengthBars }, baseOf(choice))
  }

  const mixing = !!mix && mix.scheduled && now >= mix.startCtx
  // 曲が短くて縮めた・今すぐ始めたときは、実際に使う値を出す
  const shown = mix ? { preset: mix.preset, lengthBars: mix.lengthBars, custom: choice?.custom && choice.preset === mix.preset ? choice.custom : undefined } : choice
  const view = cellsView(mix, now)
  const canEdit = !!fromId && !!toId && !mixing

  return (
    <Panel
      label="NEXT MIX"
      right={
        choice ? (
          <span
            className={`tag ${choice.saved ? '' : 'tag--off'}`}
            title={choice.saved ? 'この曲の組に保存したつなぎ' : (choice.autoReason ?? 'SETTINGS の既定のつなぎ')}
          >
            {choice.saved ? 'SAVED' : choice.autoReason ? 'AUTO' : 'DEFAULT'}
          </span>
        ) : null
      }
    >
      <div className="nextmix">
        <div className="nextmix__row">
          <span className="label">TYPE</span>
          <span className="mono">{shown ? choiceLabel(shown) : '—'}</span>
          <span className="label">LEN</span>
          <span className="mono">{shown && shown.preset !== 'none' ? `${shown.lengthBars} BAR` : '—'}</span>
        </div>
        <div className="nextmix__row">
          <span className="label">SYNC</span>
          <span className="mono" title={mix?.beatMatch.reason ?? 'ビートマッチング：入る曲を伸縮して拍をそろえる'}>
            {beatMatchText(mix)}
          </span>
          <button
            className={`btn btn--small ${choice?.beatMatch !== false ? 'is-on' : ''}`}
            disabled={!canEdit}
            title="この曲の組でビートマッチングするか"
            onClick={() => fromId && toId && updateTransition(fromId, toId, { beatMatch: choice?.beatMatch === false }, baseOf(choice))}
          >
            BEAT MATCH
          </button>
        </div>

        <div className={`cells ${mixing ? 'cells--mixing' : ''}`} title={view.title}>
          {Array.from({ length: CELLS }, (_, i) => (
            <span key={i} className={`cell ${i < view.filled ? 'is-on' : ''}`} />
          ))}
        </div>
        <div className="nextmix__status mono small">{status === 'playing' || status === 'paused' ? view.text : 'STOPPED'}</div>

        <div className="seg" role="group" aria-label="つなぎの種類">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              className={`btn btn--small ${choice?.preset === p.id ? 'is-on' : ''}`}
              disabled={!canEdit}
              title={p.note}
              onClick={() => set(p.id, choice?.lengthBars || 8)}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="つなぎの長さ（小節）">
          {LENGTH_BARS.map((n) => (
            <button
              key={n}
              className={`btn btn--small ${choice && choice.preset !== 'none' && choice.lengthBars === n ? 'is-on' : ''}`}
              disabled={!canEdit || choice?.preset === 'none'}
              onClick={() => choice && set(choice.preset, n)}
            >
              {n}
            </button>
          ))}
          <button
            className="btn btn--small"
            disabled={!canEdit || !choice?.saved}
            title="この曲の組の設定を消して、SETTINGS の既定に戻す"
            onClick={() => fromId && toId && setTransition(fromId, toId, null)}
          >
            RESET
          </button>
        </div>

        <div className="btn-row">
          <button
            className="btn"
            disabled={!fromId || !toId}
            title="このつなぎを TRANSITION で編集する"
            onClick={() => fromId && toId && openTransition(fromId, toId)}
          >
            EDIT
          </button>
          <button
            className="btn"
            disabled={status !== 'playing' || !toId || mixing}
            onClick={() => void player.mixNow()}
            title="次の曲へ今すぐつなぎ始める（Enter）"
          >
            MIX NOW
          </button>
        </div>
      </div>
    </Panel>
  )
}

/** ビートマッチングの状態を短く */
function beatMatchText(mix: MixInfo | null): string {
  if (!mix) return '—'
  const b = mix.beatMatch
  const pct = `${b.tempo >= 1 ? '+' : ''}${((b.tempo - 1) * 100).toFixed(1)}%`
  switch (b.state) {
    case 'off':
      return b.reason ? `OFF · ${b.reason}` : 'OFF'
    case 'same':
      return 'SAME BPM'
    case 'pending':
      return `${pct} · PREPARING`
    case 'ready':
      return `${pct} · READY`
    case 'late':
      return `${pct} · ${b.reason ?? 'LATE'}`
  }
}

/** 16マスの表示：つなぎの前は残り小節（16小節以内になると点き始める）、最中は進み具合 */
function cellsView(mix: MixInfo | null, now: number): { filled: number; text: string; title: string } {
  if (!mix) return { filled: 0, text: 'NO NEXT TRACK', title: '' }
  const bar = mix.secPerBar
  if (now < mix.startCtx) {
    const barsLeft = Math.max(0, (mix.startCtx - now) / bar)
    const n = Math.ceil(barsLeft)
    return {
      filled: Math.min(CELLS, n),
      text: n > CELLS ? `MIX IN ${n} BAR` : `MIX IN ${n} BAR${n === 1 ? '' : 'S'}`,
      title: '1マス＝1小節。つなぎが始まるまでの残り',
    }
  }
  if (mix.overlapBars === 0) return { filled: 0, text: 'SWITCHED', title: '' }
  const done = (now - mix.startCtx) / bar
  const total = mix.overlapBars
  const scale = CELLS / total
  return {
    filled: Math.min(CELLS, Math.floor(done * scale) + 1),
    text: `MIXING ${Math.min(total, Math.floor(done) + 1)} / ${total}`,
    title: 'つなぎの進み具合',
  }
}

/** つなぎの短い名前：CUSTOM・FADE 8・NONE。保存していなければ AUTO / DEF を前に付ける */
export function mixChipLabel(c: ReturnType<typeof resolvePair>): string {
  const body = c.preset === 'none' ? 'NONE' : `${choiceLabel(c)} ${c.lengthBars}`
  return c.saved ? body : `${c.autoReason ? 'AUTO' : 'DEF'} · ${body}`
}

/** LIBRARY の曲と曲のあいだ：つなぎのボタン（押すと TRANSITION で編集）と、すばやく選ぶ欄 */
export function MixChip({ fromId, toId, playlistId }: { fromId: string; toId: string; playlistId: string }) {
  const choice = useMixChoice(fromId, toId)
  if (!choice) return null
  return (
    <div className="mixchip-line">
      <button
        className={`mixchip ${choice.saved ? '' : 'mixchip--default'} ${choice.custom ? 'mixchip--custom' : ''}`}
        title={choice.saved ? 'このつなぎを編集する' : `${choice.autoReason ?? 'SETTINGS の既定のつなぎ'}（押すと編集）`}
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={() => openTransition(fromId, toId, true, playlistId)}
      >
        <span className="mixchip__icon" aria-hidden>
          ∿
        </span>
        {mixChipLabel(choice)}
      </button>
      <MixSelect fromId={fromId} toId={toId} />
    </div>
  )
}

/** LIBRARY の曲順の表：次の曲へのつなぎ方を選ぶ */
export function MixSelect({ fromId, toId }: { fromId: string; toId: string }) {
  const choice = useMixChoice(fromId, toId)
  const setTransition = useLibrary((s) => s.setTransition)
  const updateTransition = useLibrary((s) => s.updateTransition)
  const defaults = useLibrary((s) => s.settings)
  if (!choice) return null
  const value = choice.saved ? (choice.custom ? 'custom' : `${choice.preset}:${choice.preset === 'none' ? 0 : choice.lengthBars}`) : ''
  const label = (preset: PresetId, bars: number): string => (preset === 'none' ? 'NONE' : `${presetLabel(preset)} ${bars}`)
  const options: { value: string; label: string }[] = PRESETS.filter((p) => p.id !== 'none').flatMap((p) =>
    LENGTH_BARS.map((n) => ({ value: `${p.id}:${n}`, label: label(p.id, n) })),
  )
  options.push({ value: 'none:0', label: 'NONE' })
  // 一覧に無い長さで保存した組（LIVE で変えた・ステップ5で編集した）もそのまま出す
  if (value === 'custom') options.unshift({ value, label: `CUSTOM ${choice.lengthBars}` })
  else if (value && !options.some((o) => o.value === value)) options.unshift({ value, label: label(choice.preset, choice.lengthBars) })

  return (
    <select
      className={`mixselect ${choice.saved ? '' : 'dim'}`}
      value={value}
      title="次の曲へのつなぎ方（DEF は SETTINGS の既定）"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onChange={(e) => {
        const v = e.target.value
        if (!v) return setTransition(fromId, toId, null)
        if (v === 'custom') return
        // プリセットを選び直したら、編集した線は捨てる（CUSTOM からプリセットに戻る）
        const [preset, bars] = v.split(':')
        updateTransition(fromId, toId, { preset: preset as PresetId, lengthBars: Number(bars), custom: undefined }, baseOf(choice))
      }}
    >
      <option value="">
        {defaults.mixDefaultPreset === 'auto' ? `AUTO · ${label(choice.preset, choice.lengthBars)}` : `DEF · ${label(defaults.mixDefaultPreset, defaults.mixDefaultBars)}`}
      </option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  )
}
