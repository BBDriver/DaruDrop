// 拍の時計。操作画面が「ある時刻に何拍目か」を送り、出力画面は描く瞬間の拍をそこから進めて求める。
// 時刻は両ウィンドウで共通に使える壁時計（performance.timeOrigin + performance.now()、ms）。

export interface BeatClock {
  /** atMs の時点で聞こえている拍（曲全体で通した番号、端数あり） */
  beat: number
  /** 1秒あたりの拍数 */
  bps: number
  beatsPerBar: number
  playing: boolean
  atMs: number
}

export interface BeatValues {
  /** 拍の頭で1になり減っていく値 */
  beat: number
  /** 拍の中の位置 0〜1 */
  beatPhase: number
  bpm: number
  /** 小節の中の拍（0 始まりの整数） */
  beatInBar: number
  /** 曲の中の拍の番号（整数。1拍目が 0） */
  beatCount: number
  /** 曲の中の小節の番号（整数） */
  barCount: number
  beatsPerBar: number
  playing: boolean
}

export const NO_BEAT: BeatValues = { beat: 0, beatPhase: 0, bpm: 0, beatInBar: 0, beatCount: 0, barCount: 0, beatsPerBar: 4, playing: false }

/** u_beat が1から下がる速さ（1秒あたり、指数） */
const PULSE_DECAY = 9

/**
 * 描く瞬間（nowMs）の拍。leadSec だけ先の拍を返す（画面に出るまでの遅れの分だけ先回りする）。
 * 再生中でなければ拍を進めず、u_beat は 0。
 */
export function beatAt(c: BeatClock | null, nowMs: number, leadSec = 0): BeatValues {
  if (!c || c.bps <= 0) return NO_BEAT
  const b = c.playing ? c.beat + ((nowMs - c.atMs) / 1000 + leadSec) * c.bps : c.beat
  const whole = Math.floor(b)
  const phase = b - whole
  const sinceSec = phase / c.bps
  const bpb = Math.max(1, c.beatsPerBar)
  return {
    beat: c.playing ? Math.exp(-sinceSec * PULSE_DECAY) : 0,
    beatPhase: phase,
    bpm: c.bps * 60,
    beatInBar: ((whole % bpb) + bpb) % bpb,
    beatCount: whole,
    barCount: Math.floor(whole / bpb),
    beatsPerBar: bpb,
    playing: c.playing,
  }
}

/** 両ウィンドウで共通の壁時計（ms） */
export function wallMs(): number {
  return performance.timeOrigin + performance.now()
}
