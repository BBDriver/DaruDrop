import { useEffect, useState } from 'react'
import { choiceLabel, type TransitionChoice } from '@shared/transition'
import type { MixInfo } from '../../audio/Player'
import { useLibrary } from '../state/library'
import { player, resolvePair, usePlayer } from '../state/player'
import { openTransition } from '../state/transitionEdit'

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

/**
 * LIVE のデッキ B の下：次のつなぎを1行で（種類と長さ・保存の印・すばやく選ぶ欄・ビートマッチング・残り小節の16マス・EDIT・MIX NOW）。
 * 細かい編集は EDIT（TRANSITION）で
 */
export function NextMixStrip() {
  const fromId = usePlayer((s) => s.currentTrackId)
  const toId = usePlayer((s) => s.nextTrackId)
  const status = usePlayer((s) => s.status)
  const choice = useMixChoice(fromId, toId)
  const updateTransition = useLibrary((s) => s.updateTransition)
  const { mix, now } = useNextMix()

  const mixing = !!mix && mix.scheduled && now >= mix.startCtx
  // 曲が短くて縮めた・今すぐ始めたときは、実際に使う値を出す
  const shown = mix ? { preset: mix.preset, lengthBars: mix.lengthBars, custom: choice?.custom && choice.preset === mix.preset ? choice.custom : undefined } : choice
  const view = cellsView(mix, now)
  const canEdit = !!fromId && !!toId && !mixing

  return (
    <div className={`mixstrip ${mixing ? 'is-mixing' : ''}`}>
      <span className="label mixstrip__k">TRANSITION</span>
      <span className="mono mixstrip__type" title={shown ? choiceLabel(shown) : undefined}>
        {shown ? (shown.preset === 'none' ? 'NONE' : `${choiceLabel(shown)} · ${shown.lengthBars} BARS`) : '—'}
      </span>
      {choice && (
        <span
          className={`tag ${choice.saved ? '' : 'tag--off'}`}
          title={choice.saved ? 'この曲の組に保存したつなぎ' : (choice.autoReason ?? 'SETTINGS の既定のつなぎ')}
        >
          {choice.saved ? 'SAVED' : choice.autoReason ? 'AUTO' : 'DEFAULT'}
        </span>
      )}
      <span className="mixstrip__sep" />
      <button
        className={`mixstrip__bm ${choice?.beatMatch !== false ? 'is-on' : ''}`}
        disabled={!canEdit}
        title={`ビートマッチング：入る曲を伸縮して拍をそろえる（この曲の組の ON/OFF）${mix?.beatMatch.reason ? `。${mix.beatMatch.reason}` : ''}`}
        onClick={() => fromId && toId && updateTransition(fromId, toId, { beatMatch: choice?.beatMatch === false }, baseOf(choice))}
      >
        <i />
        SYNC
      </button>
      <span className="mono small mixstrip__sync">{beatMatchText(mix)}</span>
      <div className="grow" />
      <div className={`cells mixstrip__cells ${mixing ? 'cells--mixing' : ''}`} title={view.title}>
        {Array.from({ length: CELLS }, (_, i) => (
          <span key={i} className={`cell ${i < view.filled ? 'is-on' : ''}`} />
        ))}
      </div>
      <span className="mono small mixstrip__status">{status === 'playing' || status === 'paused' ? view.text : 'STOPPED'}</span>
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
      return `B ${pct} · PREPARING`
    case 'ready':
      return `B ${pct} · READY${b.engine ? (b.engine === 'rubberband' ? ' · RB' : ' · ST') : ''}`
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

/** LIBRARY の曲と曲のあいだ：つなぎのボタン（押すと TRANSITION で編集） */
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
    </div>
  )
}
