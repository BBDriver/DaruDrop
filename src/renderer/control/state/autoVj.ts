import { useEffect, useState } from 'react'
import { countUse } from '@shared/shaderInfo'
import { filterBySet } from '@shared/vjSet'
import { emitLayerSwap } from './layerSwap'
import { fxCut } from './layers'
import { create } from 'zustand'
import {
  transitionFor,
  initialVjState,
  onBar,
  pickShader,
  shaderCandidates,
  shiftParams,
  type AutoVjSettings,
  type SwitchReason,
  type VjState,
} from '@shared/autoVj'
import type { Settings } from '@shared/types'
import { useLibrary } from './library'
import { msUntilNextBar, player } from './player'
import { paramValues, useShaders } from './shaders'
import { allowedNow, applyRule, describeRule, type RuleResult } from '@shared/visualRule'
import type { ShaderInfo } from '@shared/shader'
import { ruleForTrack, ruleNow } from './visual'
import { timelineFadeSec, segmentAt } from '@shared/timeline'

/**
 * オートVJ（F-19）。再生中の拍を見て、小節の最後の拍で「次の小節の頭で切り替えるか」を決め、
 * 小節の頭ちょうどにシェーダー・パラメータを切り替える。判定そのものは @shared/autoVj。
 */

export interface AutoVjStatus {
  /** 最後に切り替えた理由 */
  lastReason: SwitchReason | 'param' | 'manual' | null
  /** 前に切り替えてからの小節数 */
  barsSince: number
  /** 盛り上がり（小節の頭で更新） */
  energy: number
  /** 切り替えた回数（このセッション） */
  switches: number
  /** 最後の判定で見た次の小節の番号（曲の1拍目が 0） */
  nextBar?: number
  /** HOLD 中：シェーダーを切り替えない（つなぎでも）。静かな区間のパラメータの変化は続ける。保存しない */
  hold: boolean
  /** 今効いている曲の指定（A-5）の説明。無ければ null */
  rule: { text: string; from: 'track' | 'playlist'; fallback: boolean; fixed: boolean } | null
  /** 次の小節が タイムラインの区間なら、その中身（LIVE の表示用） */
  timeline: { target: string; start: number; bars: number } | null
  /** 切り替えの記録（A-4）。新しいものが先。保存しない */
  log: VjLogEntry[]
}

export interface VjLogEntry {
  /** 壁時計 ms */
  at: number
  id: string
  reason: NonNullable<AutoVjStatus['lastReason']>
}

/** 記録しておく数 */
export const VJ_LOG_MAX = 200

/** 切り替えを記録する（A-4） */
function logSwitch(id: string, reason: VjLogEntry['reason']): void {
  useAutoVj.setState((s) => ({ log: [{ at: Date.now(), id, reason }, ...s.log].slice(0, VJ_LOG_MAX) }))
  // 並べ方（S-9）の「最近使った・よく使った」に数える
  const lib = useLibrary.getState()
  lib.updateSettings({ shaderUsage: countUse(lib.settings.shaderUsage, id, Date.now()) })
}

export const useAutoVj = create<AutoVjStatus>(() => ({ lastReason: null, barsSince: 0, energy: 0, switches: 0, hold: false, rule: null, timeline: null, log: [] }))

/** HOLD（H）：今のシェーダーのまま、オートVJに切り替えさせない */
export function toggleHold(): void {
  useAutoVj.setState((s) => ({ hold: !s.hold }))
}

export const REASON_LABEL: Record<NonNullable<AutoVjStatus['lastReason']>, string> = {
  mix: 'つなぎ',
  rise: '盛り上がり',
  fall: 'ブレイク',
  interval: '間隔',
  quiet: '静かな区間',
  rule: '曲の指定',
  timeline: 'タイムライン',
  param: '色・速さだけ',
  manual: '手動',
}

export function autoVjSettings(s: Settings): AutoVjSettings {
  return {
    intervalBars: s.autoVjIntervalBars,
    changeRatio: s.autoVjChangePct / 100,
    quietEnergy: s.autoVjQuietEnergy,
    quietMaxBars: Math.max(s.autoVjIntervalBars, 32),
    avoidRecent: s.autoVjAvoidRecent,
  }
}

/** 曲の指定で絞ったシェーダーの一覧 */
function ruledList(trackId: string | null): RuleResult<ShaderInfo> & { from: 'track' | 'playlist' | null } {
  const sh = useShaders.getState()
  const broken = new Set(Object.keys(sh.errors))
  const { rule, from } = trackId === undefined ? ruleNow() : ruleForTrack(trackId)
  const r = applyRule(sh.list, rule, (s) => !s.excluded && !broken.has(s.id), broken)
  // セット（A-6）：その日だけ候補を絞る。曲の指定で 1 本に決まっているときは、そちらを優先
  const st = useLibrary.getState().settings
  const set = st.vjSetActive ? st.vjSets.find((x) => x.id === st.vjSetActive) : null
  return { ...r, list: r.fixed ? r.list : filterBySet(r.list, set), from }
}

/** 今効いている曲の指定の説明を、LIVE に出す値にする */
function ruleStatus(trackId: string | null): AutoVjStatus['rule'] {
  const { rule, from } = ruleForTrack(trackId)
  if (!rule || !from) return null
  const sh = useShaders.getState()
  const r = ruledList(trackId)
  return { text: describeRule(rule, (id) => sh.list.find((s) => s.id === id)?.name ?? id), from, fallback: r.fallback, fixed: !!r.fixed }
}

/** 今の盛り上がりで、オートVJが次に選ぶ候補（ブレイクでの calm 優先は入れない。曲の指定は入れる） */
export function currentCandidates(energy: number): string[] {
  const sh = useShaders.getState()
  const r = ruledList(ruleNow().trackId)
  if (r.fixed) return [r.fixed]
  return shaderCandidates(r.list, {
    energy,
    recent: vj.recent.length ? vj.recent : sh.currentId ? [sh.currentId] : [],
    avoidRecent: useLibrary.getState().settings.autoVjAvoidRecent,
    preferCalm: false,
    broken: new Set(Object.keys(sh.errors)),
  }).map((s) => s.id)
}

/** 今の盛り上がりと候補（1秒ごとに更新）。SHADERS の印と LIVE の候補の数に使う */
export function useVjCandidates(): { energy: number; ids: Set<string> } {
  const read = (): { energy: number; ids: Set<string> } => {
    const energy = player.analyzer.latest.energy
    return { energy, ids: new Set(currentCandidates(energy)) }
  }
  const [v, setV] = useState(read)
  // シェーダーの一覧が変わったらすぐ出し直す
  const list = useShaders((s) => s.list)
  useEffect(() => {
    setV(read())
    const t = window.setInterval(() => setV(read()), 1000)
    return () => window.clearInterval(t)
  }, [list])
  return v
}

export function toggleAutoVj(): void {
  const st = useLibrary.getState()
  st.updateSettings({ autoVj: !st.settings.autoVj })
}

let vj: VjState = initialVjState(null)
/** 今数えている小節（曲＋小節番号）と、その間の大きさの合計 */
let barKey: string | null = null
let loudSum = 0
let loudN = 0
/** 判定を済ませた小節 */
let decidedKey: string | null = null
/** 切り替えに使ったつなぎ（同じつなぎで2回切り替えない） */
let consumedMix: string | null = null
let switchTimer: number | null = null
/** エンジンが自分で切り替えた直後の id（手動の切り替えと見分ける） */
let selfSwitchId: string | null = null
/** 前の小節が タイムラインの区間だったか */
let inTimeline = false
let started = false

function clearTimer(): void {
  if (switchTimer !== null) window.clearTimeout(switchTimer)
  switchTimer = null
}

function tick(): void {
  if (!useLibrary.getState().settings.autoVj) return
  const b = player.getBeat()
  if (!b || !b.playing || b.bpm <= 0) {
    barKey = null
    return
  }
  const key = `${b.trackId}:${b.bar}`
  if (key !== barKey) {
    barKey = key
    loudSum = 0
    loudN = 0
  }
  loudSum += player.analyzer.latest.loudness
  loudN++
  // 小節の最後の拍に入ったら、次の小節の頭での動きを決める
  if (b.beatInBar < b.beatsPerBar - 1 || decidedKey === key) return
  decidedKey = key
  decide()
}

function decide(): void {
  const settings = useLibrary.getState().settings
  const ms = msUntilNextBar()
  if (ms === null) return
  const energy = player.analyzer.latest.energy
  const barEnergy = loudN > 0 ? loudSum / loudN : 0
  // 次の小節の頭までにつなぎが始まるか
  const m = player.getState().mix
  let mixStarted = false
  if (m && m.scheduled) {
    const mixKey = `${m.fromId}>${m.toId}@${m.startCtx.toFixed(3)}`
    if (consumedMix !== mixKey && m.startCtx <= player.ctx.currentTime + ms / 1000 + 0.25) {
      consumedMix = mixKey
      mixStarted = true
    }
  }
  const b = player.getBeat()
  const d = onBar(vj, { barEnergy, energy, mixStarted, nextBar: b ? b.bar + 1 : undefined }, autoVjSettings(settings))
  vj = d.state
  // 曲の指定：つなぎが始まるなら入る曲の、それ以外は今聞こえている曲の
  const target = mixStarted && m ? m.toId : (b?.trackId ?? null)
  const ruled = ruledList(target)
  useAutoVj.setState({ barsSince: vj.barsSince, energy, nextBar: b ? b.bar + 1 : undefined, rule: ruleStatus(target) })
  const hold = useAutoVj.getState().hold
  // タイムライン：次の小節に割り当てがあれば、それを出す（ほかの判断より先。HOLD 中は止める）
  const lib = useLibrary.getState()
  const heardTrack = b?.trackId ? lib.tracks[b.trackId] : undefined
  const nextBar = b ? b.bar + 1 : null
  const seg = nextBar !== null ? segmentAt(heardTrack?.timeline, nextBar) : null
  const segOk = seg && useShaders.getState().list.some((x) => x.id === seg.target) ? seg : null
  useAutoVj.setState({ timeline: segOk ? { target: segOk.target, start: segOk.start, bars: segOk.bars } : null })
  if (segOk) {
    inTimeline = true
    if (hold || useShaders.getState().currentId === segOk.target) return
    const fadeSec = timelineFadeSec(segOk.fade, b?.bpm ?? 120, b?.beatsPerBar ?? 4)
    const fadeStyle = segOk.style ?? 'fade'
    vj = { ...vj, barsSince: 0, barsSinceParam: 0, recent: [segOk.target, ...vj.recent.filter((x) => x !== segOk.target)].slice(0, 8) }
    at(ms, () => {
      selfSwitchId = segOk.target
      useShaders.setState({ look: { hue: 0, speed: 1 } })
      useShaders.getState().select(segOk.target, true, fadeSec, fadeStyle)
      if (fadeSec === 0) fxCut()
      useAutoVj.setState((s) => ({ lastReason: 'timeline', switches: s.switches + 1 }))
      logSwitch(segOk.target, 'timeline')
    })
    return
  }
  // タイムラインの区間を抜けたら、次の小節の頭でオートVJの選んだものに切り替える
  const leftTimeline = inTimeline
  inTimeline = false
  let reason = d.switchReason
  if (!reason && leftTimeline) reason = 'timeline'
  // 指定に合わないシェーダーが出ていたら、区切りを待たずに次の小節の頭で切り替える
  if (!reason && !hold && !allowedNow(useShaders.getState().currentId, ruled)) reason = 'rule'
  // 固定のシェーダーがもう出ているなら切り替えない
  if (reason && ruled.fixed && ruled.fixed === useShaders.getState().currentId) reason = null

  if (reason && hold) {
    // HOLD 中は切り替えない（数え直しはする）
  } else if (reason) {
    const sh = useShaders.getState()
    const id = ruled.fixed ?? pickShader(ruled.list, {
      energy,
      recent: vj.recent.length ? vj.recent : sh.currentId ? [sh.currentId] : [],
      avoidRecent: settings.autoVjAvoidRecent,
      preferCalm: d.preferCalm,
      broken: new Set(Object.keys(sh.errors)),
      rnd: Math.random,
    })
    if (!id) return
    const beatNow = player.getBeat()
    const tr = transitionFor(reason, mixStarted ? (m?.preset ?? null) : null, settings.vjTransition, energy, 60 / Math.max(1, beatNow?.bpm ?? 120), beatNow?.beatsPerBar ?? 4)
    const fadeSec = tr.sec
    if (reason === 'rule') vj = { ...vj, barsSince: 0, barsSinceParam: 0 }
    vj = { ...vj, recent: [id, ...vj.recent.filter((x) => x !== id)].slice(0, 8) }
    at(ms, () => {
      selfSwitchId = id
      // 素材の入れ替え（L-7）：今出ている重ねの素材を、切り替えと同時に次へ（新しく出るシーンは頭の素材から）
      emitLayerSwap(reason === 'rise' ? 'rise' : 'switch')
      useShaders.setState({ look: { hue: 0, speed: 1 } })
      useShaders.getState().select(id, true, fadeSec, tr.style)
      // つなぎのカット：オートの仕上げならグリッチをかける（V-5）
      if (reason === 'mix' && fadeSec === 0) fxCut()
      useAutoVj.setState((s) => ({ lastReason: reason, switches: s.switches + 1 }))
      logSwitch(id, reason)
    })
  } else if (d.paramShift) {
    const sh = useShaders.getState()
    const cur = sh.list.find((x) => x.id === sh.currentId)
    if (!cur) return
    at(ms, () => {
      const look = useShaders.getState().look
      const shifted = shiftParams(cur.params, paramValues(cur.id), Math.random)
      useShaders.setState((s) => ({
        paramShift: cur.params.length ? { ...s.paramShift, [cur.id]: shifted } : s.paramShift,
        look: { hue: (look.hue + 0.15 + Math.random() * 0.3) % 1, speed: 0.7 + Math.random() * 0.6 },
      }))
      useAutoVj.setState({ lastReason: 'param' })
    })
  }
}

/** タイマーが遅れて発火する分（実測で平均 7ms ほど）を先回りする */
const TIMER_LEAD_MS = 6

/** ms 後（小節の頭）に実行する */
function at(ms: number, fn: () => void): void {
  clearTimer()
  switchTimer = window.setTimeout(() => {
    switchTimer = null
    fn()
  }, Math.max(0, ms - TIMER_LEAD_MS))
}

/** オートVJを動かし始める（アプリ起動時に1回） */
export function startAutoVj(): void {
  if (started) return
  started = true
  vj = initialVjState(useShaders.getState().currentId)
  player.analyzer.subscribe(tick)
  // 手で切り替えたら、そこから数え直す
  useShaders.subscribe((s, prev) => {
    if (s.currentId === prev.currentId || !s.currentId) return
    if (s.currentId === selfSwitchId) {
      selfSwitchId = null
      return
    }
    vj = { ...vj, barsSince: 0, barsSinceParam: 0, recent: [s.currentId, ...vj.recent.filter((x) => x !== s.currentId)].slice(0, 8) }
    if (useLibrary.getState().settings.autoVj) useAutoVj.setState({ lastReason: 'manual', barsSince: 0 })
    logSwitch(s.currentId, 'manual')
  })
  // 切った・入れたら、予約を消して数え直す。切ったら色と速さを元に戻す
  useLibrary.subscribe((s, prev) => {
    if (s.settings.autoVj === prev.settings.autoVj) return
    clearTimer()
    decidedKey = null
    vj = initialVjState(useShaders.getState().currentId)
    useAutoVj.setState({ barsSince: 0, lastReason: null })
    if (!s.settings.autoVj) useShaders.setState({ look: { hue: 0, speed: 1 }, paramShift: {} })
  })
  Object.assign((window as unknown as { __daruDebug: object }).__daruDebug, { useAutoVj })
}
