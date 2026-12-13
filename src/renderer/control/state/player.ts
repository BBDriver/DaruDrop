import { create } from 'zustand'
import { sanitizeGains } from '@shared/eq'
import { resolveGrid, type BeatGrid } from '@shared/beatgrid'
import { wallMs, type BeatClock } from '@shared/beatClock'
import type { TransitionChoice } from '@shared/transition'
import type { Track } from '@shared/types'
import { Player, type PlayerState } from '../../audio/Player'
import { chooseAutoMix } from '@shared/autoMix'
import { playlistTempo } from '@shared/playlistTempo'
import { resolveTransition, useLibrary } from './library'

/** アプリ全体で1つの再生エンジン */
export const player = new Player()

export const usePlayer = create<PlayerState>(() => player.getState())
player.subscribe((s) => usePlayer.setState(s, true))

// デコードで分かった長さを曲データに書き戻す（タグに長さが無かった曲など）
player.onDecoded = (trackId, durationSec) => {
  const t = useLibrary.getState().tracks[trackId]
  const ms = Math.round(durationSec * 1000)
  if (t && Math.abs(t.durationMs - ms) > 500) void window.daru.updateTrack(trackId, { durationMs: ms })
}

// 曲の組ごとのつなぎ方（保存した設定か、SETTINGS の既定）。編集画面の試聴中は、編集中の下書きを使う
let transitionOverride: { fromId: string; toId: string; choice: TransitionChoice } | null = null
player.resolveTransition = (fromId, toId) =>
  transitionOverride && transitionOverride.fromId === fromId && transitionOverride.toId === toId
    ? transitionOverride.choice
    : resolvePair(fromId, toId)

/**
 * 曲の組のつなぎ方（保存した設定、SETTINGS の既定、AUTO なら曲を見て選ぶ）。
 * AUTO の結果は、曲・設定・音の大きさが分かったかどうかで覚えておく（毎フレーム計算しない）
 */
const autoCache = new Map<string, TransitionChoice & { autoReason: string }>()
export function resolvePair(fromId: string, toId: string, ignoreSaved = false): TransitionChoice & { saved: boolean; autoReason?: string } {
  const L0 = useLibrary.getState()
  // ignoreSaved：この組に保存した設定があっても、既定（AUTO）ならどうなるかを返す
  const r = resolveTransition(fromId, toId, ignoreSaved ? { transitions: {}, settings: L0.settings } : L0)
  if (!r.auto) return r
  const L = useLibrary.getState()
  const a = L.tracks[fromId]
  const b = L.tracks[toId]
  const outP = player.loudnessProfile(fromId)
  const inP = player.loudnessProfile(toId)
  const maxPct = L.settings.beatMatchMaxPct
  const key = [fromId, toId, a?.bpm, b?.bpm, a?.key ?? a?.detectedKey, b?.key ?? b?.detectedKey, !!outP, !!inP, maxPct].join('|')
  let c = autoCache.get(key)
  if (!c) {
    const pick = chooseAutoMix({
      outBpm: a?.bpm ?? null,
      inBpm: b?.bpm ?? null,
      outKey: a?.key ?? a?.detectedKey ?? null,
      inKey: b?.key ?? b?.detectedKey ?? null,
      outTail: outP?.tail ?? null,
      inHead: inP?.head ?? null,
      maxPct,
    })
    const { reason, ...choice } = pick
    c = { ...choice, autoReason: reason }
    autoCache.set(key, c)
    while (autoCache.size > 64) autoCache.delete(autoCache.keys().next().value!)
  }
  return { ...c, saved: false }
}

/** 試聴用に、この曲の組のつなぎを下書きで置き換える（null で戻す）。まだ始まっていないつなぎは立て直す */
export function setTransitionOverride(o: typeof transitionOverride): void {
  transitionOverride = o
  player.replanMix()
}

// 曲の拍グリッド。曲データが変わったときだけ作り直す
const gridCache = new WeakMap<Track, BeatGrid | null>()
export function trackGrid(t: Track | undefined): BeatGrid | null {
  if (!t) return null
  let g = gridCache.get(t)
  if (g === undefined) {
    g = resolveGrid(t)
    gridCache.set(t, g)
  }
  return g
}
player.getTrackGrid = (trackId) => trackGrid(useLibrary.getState().tracks[trackId])
/**
 * 鳴らしているプレイリストの別名。TRANSITION の試聴は仮のプレイリストで鳴らすので、
 * 編集を開いたプレイリストの BPM の変更を使う（transitionEdit から差し込む）
 */
let playlistAlias: (id: string) => string = (id) => id
export function setPlaylistAlias(fn: (id: string) => string): void {
  playlistAlias = fn
}
/** プレイリストでの曲の速さの倍率（BPM を変えていなければ 1） */
export function tempoInPlaylist(playlistId: string | null | undefined, trackId: string): number {
  const L = useLibrary.getState()
  return playlistTempo(
    L.playlists.find((p) => p.id === playlistId),
    trackId,
    L.tracks[trackId]?.bpm,
  )
}

/** 曲の速さの倍率：鳴らしているプレイリストで BPM を変えていれば、その倍率 */
export function playingTempo(trackId: string): number {
  const pid = player.currentPlaylistId
  if (!pid) return 1
  const L = useLibrary.getState()
  const id = playlistAlias(pid)
  return playlistTempo(
    L.playlists.find((p) => p.id === id),
    trackId,
    L.tracks[trackId]?.bpm,
  )
}
player.getTrackTempo = playingTempo
player.getBeatMatchSettings = () => {
  const st = useLibrary.getState().settings
  return { maxPct: st.beatMatchMaxPct, engine: st.tempoEngine }
}

/** 今聞こえている拍を、出力画面・プレビューに渡す時計にする */
export function currentBeatClock(): BeatClock | null {
  const b = player.getBeat()
  if (!b) return null
  return { beat: b.beat, bps: b.bpm / 60, beatsPerBar: b.beatsPerBar, playing: b.playing, atMs: wallMs() }
}

/** 描いた絵が画面に出るまでの遅れ（だいたい1フレーム）。この分だけ拍を先回りする */
export const DISPLAY_LEAD_SEC = 1 / 60

/**
 * 次の小節の頭が「聞こえる」までの ms（ビートロック中のシェーダー切り替え用）。
 * 鳴っていない・拍が分からないときは null
 */
export function msUntilNextBar(): number | null {
  const b = player.getBeat()
  if (!b || !b.playing || b.bpm <= 0) return null
  const beats = b.beatsPerBar - b.beatInBar
  // 切り替えの指示が出力画面で描かれるまでの遅れ（1フレーム）を先回りする
  const ms = (beats * 60000) / b.bpm - DISPLAY_LEAD_SEC * 1000 + useLibrary.getState().settings.avOffsetMs
  return ms < 5 ? ms + (b.beatsPerBar * 60000) / b.bpm : ms
}

// イコライザ（起動時と、設定が変わったとき）
const applyEq = (): void => {
  const st = useLibrary.getState().settings
  player.setEq(st.eqEnabled, sanitizeGains(st.eqGains))
}
applyEq()
useLibrary.subscribe((s, prev) => {
  if (s.settings.eqEnabled !== prev.settings.eqEnabled || s.settings.eqGains !== prev.settings.eqGains) applyEq()
})

// つなぎの設定や既定が変わったら、まだ始まっていないつなぎを立て直す
useLibrary.subscribe((s, prev) => {
  if (
    s.transitions !== prev.transitions ||
    s.tracks !== prev.tracks ||
    s.settings.mixDefaultPreset !== prev.settings.mixDefaultPreset ||
    s.settings.mixDefaultBars !== prev.settings.mixDefaultBars ||
    s.settings.beatMatchMaxPct !== prev.settings.beatMatchMaxPct ||
    s.settings.tempoEngine !== prev.settings.tempoEngine
  ) {
    player.replanMix()
  }
})

// 再生中のプレイリストが編集されたら、再生順に反映する
useLibrary.subscribe((s, prev) => {
  if (s.playlists === prev.playlists) return
  const playingId = usePlayer.getState().playlistId
  if (!playingId) return
  const p = s.playlists.find((x) => x.id === playingId)
  if (p) player.updatePlaylist(p.id, p.trackIds, p.shuffle)
  // BPM を変えた：まだ始まっていないつなぎを、新しい速さで立て直す（鳴っている曲は次に鳴らすときから）
  const before = prev.playlists.find((x) => x.id === playingId)
  if (p?.bpmOverrides !== before?.bpmOverrides) player.replanMix()
})

// 設定の音量・出力デバイス・リピートを反映する
let appliedDevice: string | null = null
useLibrary.subscribe((s, prev) => {
  if (s.settings === prev.settings && appliedDevice !== null) return
  player.setVolume(s.settings.masterVolume)
  player.setRepeat(s.settings.repeat)
  if (appliedDevice !== s.settings.audioOutputDeviceId) {
    appliedDevice = s.settings.audioOutputDeviceId
    player.setOutputDevice(appliedDevice).catch((e) => {
      console.warn('[player] 出力デバイスを切り替えられませんでした', e)
    })
  }
})

// DevTools のコンソールから状態を覗くための入口（動作確認用）
;(window as unknown as Record<string, unknown>).__daruDebug = { player, usePlayer, useLibrary }

/** プレイリストを頭から（または指定の曲から）再生する */
export function playPlaylist(playlistId: string, startTrackId?: string): void {
  const p = useLibrary.getState().playlists.find((x) => x.id === playlistId)
  if (!p || p.trackIds.length === 0) return
  void player.playPlaylist(p.id, p.trackIds, p.shuffle, startTrackId)
}

/** 再生ボタン：一時停止中なら再開、何も積んでいなければ開いているプレイリストを再生 */
export function playOrResume(): void {
  const st = usePlayer.getState().status
  if (st === 'playing') {
    void player.pause()
    return
  }
  void player.play().then((ok) => {
    if (ok) return
    const lib = useLibrary.getState()
    const id =
      lib.view.kind === 'playlist' ? lib.view.id : (lib.settings.lastPlaylistId ?? lib.playlists[0]?.id)
    if (id) playPlaylist(id)
  })
}

/** シャッフルの切り替え：再生中のプレイリストの設定として保存する */
export function toggleShuffle(): void {
  const { playlistId, shuffle } = usePlayer.getState()
  if (playlistId) useLibrary.getState().setPlaylistShuffle(playlistId, !shuffle)
}
