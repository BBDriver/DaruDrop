// レイヤー（L-1・L-2・L-4・L-5）と全体の仕上げ（V-5）、ドロップの見分け（A-1）の、操作画面側の状態。
// レイヤーの組とオートの設定は settings.json に保存する。押しているパッドや「手で」出した時刻は保存しない
import { create } from 'zustand'
import { wallMs } from '@shared/beatClock'
import {
  initialDropState,
  MAX_LAYERS,
  newImageLayer,
  newTextLayer,
  NO_TRACK,
  onDropBar,
  type DropState,
  type FxKind,
  type FxState,
  type Layer,
  type MediaSnapshot,
  type NowPlaying,
} from '@shared/layers'
import { camelot } from '@shared/beatDetect'
import { useLibrary } from './library'
import { player, playingTempo } from './player'

interface LayersState {
  media: MediaSnapshot | null
  /** LAYERS 画面で選んでいるレイヤー */
  selected: string | null
  /** 「手で」出した時刻（壁時計 ms） */
  cues: Record<string, number>
  held: FxKind[]
  flashAt: number | null
  flashGain: number
  glitchAt: number | null
  glitchGain: number
  nowPlaying: NowPlaying
  /** 素材を読み直した回数（プレビュー・出力に読み直させる合図） */
  mediaEpoch: number
  /** 最後にドロップとみなした時刻（LIVE の表示用） */
  lastDropAt: number | null
}

export const useLayers = create<LayersState>(() => ({
  media: null,
  selected: null,
  cues: {},
  held: [],
  flashAt: null,
  flashGain: 1,
  glitchAt: null,
  glitchGain: 1,
  nowPlaying: NO_TRACK,
  mediaEpoch: 0,
  lastDropAt: null,
}))

const layersOf = (): Layer[] => useLibrary.getState().settings.layers

function commit(layers: Layer[]): void {
  useLibrary.getState().updateSettings({ layers })
}

let idSeq = 0
const newId = (): string => `l${Date.now().toString(36)}${(idSeq++).toString(36)}`

export async function refreshMedia(): Promise<void> {
  try {
    const media = await window.daru.media.list()
    useLayers.setState((s) => ({ media, mediaEpoch: s.mediaEpoch + 1 }))
  } catch (e) {
    console.warn('[layers] 素材の一覧を読めません', e)
  }
}

export function addImageLayer(file: string): void {
  const ls = layersOf()
  if (ls.length >= MAX_LAYERS) return
  const l = newImageLayer(newId(), file)
  commit([l, ...ls])
  useLayers.setState({ selected: l.id })
}

export function addTextLayer(): void {
  const ls = layersOf()
  if (ls.length >= MAX_LAYERS) return
  const l = newTextLayer(newId())
  commit([l, ...ls])
  useLayers.setState({ selected: l.id })
}

export function updateLayer(id: string, patch: Partial<Layer>): void {
  let ls = layersOf().map((l) => (l.id === id ? ({ ...l, ...patch } as Layer) : l))
  // シェーダーに渡す番号は1つのレイヤーだけ（同じ番号を選んだら、ほかのものは外す）
  if (patch.tex !== undefined && patch.tex >= 0) ls = ls.map((l) => (l.id !== id && l.tex === patch.tex ? { ...l, tex: -1 } : l))
  commit(ls)
}

export function removeLayer(id: string): void {
  commit(layersOf().filter((l) => l.id !== id))
  useLayers.setState((s) => ({ selected: s.selected === id ? null : s.selected }))
}

/** dir：-1 で手前へ、+1 で奥へ */
export function moveLayer(id: string, dir: -1 | 1): void {
  const ls = [...layersOf()]
  const i = ls.findIndex((l) => l.id === id)
  const j = i + dir
  if (i < 0 || j < 0 || j >= ls.length) return
  ;[ls[i], ls[j]] = [ls[j], ls[i]]
  commit(ls)
}

/** 文字のレイヤーを今出す（「手で」・テロップのボタン） */
export function cueLayer(id: string): void {
  useLayers.setState((s) => ({ cues: { ...s.cues, [id]: wallMs() } }))
}

// ---- 全体の仕上げ（V-5） ----

export function fxDown(kind: FxKind): void {
  if (kind === 'flash') {
    useLayers.setState({ flashAt: wallMs(), flashGain: 1 })
    return
  }
  useLayers.setState((s) => (s.held.includes(kind) ? s : { held: [...s.held, kind] }))
}

export function fxUp(kind: FxKind): void {
  useLayers.setState((s) => ({ held: s.held.filter((k) => k !== kind) }))
}

/** つなぎのカット（オートVJが一瞬で切り替えたとき）に、オートならグリッチをかける */
export function fxCut(): void {
  const st = useLibrary.getState().settings
  if (!st.fxAuto) return
  useLayers.setState({ glitchAt: wallMs(), glitchGain: st.fxAutoAmount })
}

/** 出力画面とプレビューに渡す仕上げの状態 */
export function currentFx(): FxState {
  const s = useLayers.getState()
  const st = useLibrary.getState().settings
  return { held: s.held, flashAt: s.flashAt, flashGain: s.flashGain, glitchAt: s.glitchAt, glitchGain: s.glitchGain, auto: st.fxAuto, amount: st.fxAutoAmount }
}

// ---- ドロップの見分け（A-1）と、鳴っている曲の情報 ----

let drop: DropState = initialDropState()
let barKey: string | null = null
let barStartMs = 0
let loudSum = 0
let loudN = 0
let lastBarLoud = 0
/** この小節の頭の大きさをもう見たか */
let checked = true
let heardTrack: string | null = null
let started = false

/** 小節の頭から、この時間がたったときの大きさで見分ける（音の立ち上がりを待つ） */
const DROP_SAMPLE_MS = 90

function nowPlayingOf(trackId: string | null, changedAt: number | null): NowPlaying {
  const lib = useLibrary.getState()
  const t = trackId ? lib.tracks[trackId] : undefined
  if (!t) return { ...NO_TRACK, changedAt }
  const pl = lib.playlists.find((p) => p.id === player.getState().playlistId)
  return { title: t.title, artist: t.artist, bpm: t.bpm ? t.bpm * playingTempo(t.id) : null, key: t.key ? (camelot(t.key) ?? t.key) : null, playlist: pl?.name ?? '', changedAt }
}

function tick(): void {
  const b = player.getBeat()
  // 聞こえている曲が変わったら、テロップを出す
  const heard = b?.playing ? b.trackId : heardTrack
  if (heard !== heardTrack) {
    const first = heardTrack === null
    heardTrack = heard
    useLayers.setState({ nowPlaying: nowPlayingOf(heard, first && !b?.playing ? null : wallMs()) })
    drop = initialDropState()
  }
  if (!b || !b.playing || b.bpm <= 0) {
    barKey = null
    return
  }
  const loud = player.analyzer.latest.loudness
  const key = `${b.trackId}:${b.bar}`
  if (key !== barKey) {
    if (barKey !== null) lastBarLoud = loudN > 0 ? loudSum / loudN : 0
    // 小節の頭を見つけた時刻（拍の中の位置の分だけさかのぼる）
    barStartMs = wallMs() - ((b.beatInBar % 1) / Math.max(0.1, b.bpm / 60)) * 1000
    barKey = key
    loudSum = 0
    loudN = 0
    checked = false
  }
  loudSum += loud
  loudN++
  if (!checked && wallMs() - barStartMs >= DROP_SAMPLE_MS) {
    checked = true
    const r = onDropBar(drop, loud, lastBarLoud)
    drop = r.state
    const st = useLibrary.getState().settings
    if (r.drop) {
      useLayers.setState({ lastDropAt: barStartMs })
      if (st.fxAuto) useLayers.setState({ flashAt: barStartMs, flashGain: st.fxAutoAmount, glitchAt: barStartMs, glitchGain: st.fxAutoAmount })
    }
  }
}

/** アプリ起動時に1回 */
export function startLayers(): void {
  if (started) return
  started = true
  player.analyzer.subscribe(tick)
  void refreshMedia()
  // 曲の情報（BPM を変えた・タグを直した）が変わったら作り直す
  useLibrary.subscribe((s, prev) => {
    if (s.tracks !== prev.tracks || s.playlists !== prev.playlists) {
      useLayers.setState((x) => ({ nowPlaying: nowPlayingOf(heardTrack, x.nowPlaying.changedAt) }))
    }
    if (s.settings.mediaFolder !== prev.settings.mediaFolder) void refreshMedia()
  })
}
