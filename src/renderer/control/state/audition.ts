// テンポ伸縮の聞き比べ（未決事項：SoundTouch と Rubber Band を耳で決める）。
// 同じ曲の同じ 8 小節を、元の音・SoundTouch・Rubber Band で作っておき、鳴らしながら切り替える。
// 切り替えても、曲の中の同じ位置から続けて鳴る（比べやすいように）
import { create } from 'zustand'
import { barAtMs, msAtBar } from '@shared/beatgrid'
import { buildTempoPlan, type TempoPlan } from '@shared/tempoPlan'
import { stretchBuffer } from '../../audio/stretch/stretcher'
import { player, trackGrid } from './player'
import { useLibrary } from './library'

export type AuditionSource = 'original' | 'soundtouch' | 'rubberband'

interface AuditionState {
  trackId: string | null
  /** 速さの変化（%）。+4 なら 4% 速く */
  pct: number
  /** 作っている途中のもの */
  busy: AuditionSource[]
  /** 作るのにかかった時間（ms） */
  renderMs: Partial<Record<AuditionSource, number>>
  playing: AuditionSource | null
  error: string | null
}

export const useAudition = create<AuditionState>(() => ({
  trackId: null,
  pct: 4,
  busy: [],
  renderMs: {},
  playing: null,
  error: null,
}))

/** 聞き比べる長さ（小節） */
const BARS = 8

let cache: { key: string; plan: TempoPlan; buffers: Partial<Record<AuditionSource, AudioBuffer>> } | null = null
let node: { src: AudioBufferSourceNode; gain: GainNode; startedAt: number; source: AuditionSource } | null = null

/** 曲の真ん中あたりの小節の頭から 8 小節（＋押し出し用の続き）の計画を作る */
function makePlan(trackId: string, pct: number, durationSec: number): TempoPlan | null {
  const t = useLibrary.getState().tracks[trackId]
  const grid = trackGrid(t)
  if (!grid) return null
  const mid = barAtMs(grid, (durationSec * 1000) / 3)
  const times: number[] = []
  for (let k = 0; k <= BARS; k++) times.push(msAtBar(grid, mid.bar + k) / 1000)
  // 小節の中の拍ごとに分けなくても、速さが一定なので小節単位で足りる
  if (times[times.length - 1] > durationSec - 2) return null
  return buildTempoPlan(times, 1 + pct / 100, BARS, 0)
}

async function ensure(source: AuditionSource): Promise<AudioBuffer | null> {
  const { trackId, pct } = useAudition.getState()
  if (!trackId) return null
  const buf = await player.loadTrackBuffer(trackId)
  const key = `${trackId}|${pct}`
  if (cache?.key !== key) {
    const plan = makePlan(trackId, pct, buf.duration)
    if (!plan) throw new Error('この曲は BPM が分からないか、短すぎて聞き比べられません')
    cache = { key, plan, buffers: {} }
    useAudition.setState({ renderMs: {} })
  }
  const c = cache
  const have = c.buffers[source]
  if (have) return have
  if (source === 'original') {
    // 元の音：同じ 8 小節をそのまま切り出す
    const sr = buf.sampleRate
    const a = Math.floor(c.plan.segments[0].inStart * sr)
    const b = Math.floor(c.plan.inEnd * sr)
    const out = player.ctx.createBuffer(buf.numberOfChannels, b - a, sr)
    for (let ch = 0; ch < buf.numberOfChannels; ch++) out.copyToChannel(buf.getChannelData(ch).subarray(a, b), ch)
    c.buffers.original = out
    return out
  }
  useAudition.setState((s) => ({ busy: [...s.busy, source] }))
  try {
    const r = await stretchBuffer(player.ctx, buf, c.plan, source)
    if (cache !== c) return null
    c.buffers[source] = r.buffer
    useAudition.setState((s) => ({ renderMs: { ...s.renderMs, [source]: Math.round(r.ms) } }))
    return r.buffer
  } finally {
    useAudition.setState((s) => ({ busy: s.busy.filter((x) => x !== source) }))
  }
}

/** 今鳴っているものの、8 小節の中での割合（0〜1） */
function playedFraction(): number {
  if (!node) return 0
  const len = node.src.buffer!.duration
  return (((player.ctx.currentTime - node.startedAt) % len) + len) % len / len
}

function stopNode(): void {
  if (!node) return
  const n = node
  node = null
  const t = player.ctx.currentTime
  n.gain.gain.setTargetAtTime(0, t, 0.01)
  n.src.stop(t + 0.06)
  n.src.onended = () => {
    n.src.disconnect()
    n.gain.disconnect()
  }
}

/** source で鳴らす。鳴っていれば同じ位置から切り替える */
export async function playAudition(source: AuditionSource): Promise<void> {
  useAudition.setState({ error: null })
  try {
    const frac = playedFraction()
    // 本編が鳴っていたら止める（聞き比べと重ならないように）
    if (player.getState().status === 'playing') await player.pause()
    const buf = await ensure(source)
    if (!buf) return
    await player.ctx.resume()
    stopNode()
    const src = player.ctx.createBufferSource()
    src.buffer = buf
    src.loop = true
    const gain = player.ctx.createGain()
    const t = player.ctx.currentTime + 0.03
    gain.gain.setValueAtTime(0, t)
    gain.gain.setTargetAtTime(1, t, 0.01)
    src.connect(gain).connect(player.master)
    const offset = frac * buf.duration
    src.start(t, offset)
    node = { src, gain, startedAt: t - offset, source }
    useAudition.setState({ playing: source })
  } catch (e) {
    useAudition.setState({ error: e instanceof Error ? e.message : String(e) })
  }
}

export function stopAudition(): void {
  stopNode()
  useAudition.setState({ playing: null })
}

/** 曲・速さを変える。鳴っていれば作り直して同じ音源で鳴らし直す */
export function setAudition(patch: Partial<Pick<AuditionState, 'trackId' | 'pct'>>): void {
  const playing = useAudition.getState().playing
  stopAudition()
  useAudition.setState(patch)
  if (playing) void playAudition(playing)
}
