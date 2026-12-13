// ビートマッチング（F-12）のテンポの計画。抜ける曲（OUT）を「何拍目から何拍目まで、何倍の速さで鳴らすか」に分け、
// 伸縮したあとの時刻と曲内の位置を行き来できるようにする。純粋な計算なので単体テストする。

/** 一定の速さで鳴らす区間。in は元の曲の中の秒、out は伸縮後の音の中の秒 */
export interface TempoSegment {
  inStart: number
  inEnd: number
  /** 再生の速さ（1 より大きいと速い）。出力の長さ = (inEnd - inStart) / tempo */
  tempo: number
  outStart: number
  outEnd: number
}

export interface TempoPlan {
  segments: TempoSegment[]
  /** 伸縮後の音の長さ（秒） */
  outDuration: number
  /** 伸縮する範囲の終わり（元の曲の中の秒）。ここから先は元の速さ */
  inEnd: number
}

/**
 * 拍ごとの区間を並べて計画を作る。beatTimes は入る曲の拍の頭の時刻（秒、元の曲の中、昇順）。
 * matchBeats 拍までは tempo、そこから rampBeats 拍かけて 1 へ（拍ごとの段階で）戻す。
 */
export function buildTempoPlan(beatTimes: number[], tempo: number, matchBeats: number, rampBeats: number): TempoPlan {
  const segments: TempoSegment[] = []
  let out = 0
  const total = Math.min(beatTimes.length - 1, matchBeats + rampBeats)
  for (let k = 0; k < total; k++) {
    let t = tempo
    if (k >= matchBeats) {
      // 区間の真ん中での値で段階的に戻す
      const f = (k - matchBeats + 0.5) / Math.max(1, rampBeats)
      t = tempo + (1 - tempo) * f
    }
    const inStart = beatTimes[k]
    const inEnd = beatTimes[k + 1]
    const len = (inEnd - inStart) / t
    segments.push({ inStart, inEnd, tempo: t, outStart: out, outEnd: out + len })
    out += len
  }
  return { segments, outDuration: out, inEnd: segments.length ? segments[segments.length - 1].inEnd : beatTimes[0] ?? 0 }
}

/**
 * 抜ける曲（OUT）を入る曲（IN）の BPM に合わせる計画。beatTimes は OUT の拍の頭の時刻（秒、昇順）。
 * 最初の rampBeats 拍で 1 から tempo へ（拍ごとの段階で）近づけ、そのあと matchBeats 拍は tempo のまま。
 * tempo = IN の BPM ÷ OUT の BPM（1 より大きいと OUT を速くする）
 */
export function buildOutTempoPlan(beatTimes: number[], tempo: number, rampBeats: number, matchBeats: number): TempoPlan {
  const segments: TempoSegment[] = []
  let out = 0
  const total = Math.min(beatTimes.length - 1, rampBeats + matchBeats)
  for (let k = 0; k < total; k++) {
    // 区間の真ん中での値で段階的に近づける
    const t = k < rampBeats ? 1 + (tempo - 1) * ((k + 0.5) / rampBeats) : tempo
    const inStart = beatTimes[k]
    const inEnd = beatTimes[k + 1]
    const len = (inEnd - inStart) / t
    segments.push({ inStart, inEnd, tempo: t, outStart: out, outEnd: out + len })
    out += len
  }
  return { segments, outDuration: out, inEnd: segments.length ? segments[segments.length - 1].inEnd : beatTimes[0] ?? 0 }
}

/** 元の曲の中の位置（秒）→ 伸縮後の時刻（秒）。計画の範囲の外は null */
export function outAtIn(plan: TempoPlan, inSec: number): number | null {
  for (const s of plan.segments) {
    if (inSec >= s.inStart - 1e-9 && inSec <= s.inEnd + 1e-9) return s.outStart + (inSec - s.inStart) / s.tempo
  }
  return null
}

/** 伸縮後の時刻（秒）→ 元の曲の中の位置（秒）。範囲の外は端の区間の速さで伸ばす */
export function inAtOut(plan: TempoPlan, outSec: number): number {
  const segs = plan.segments
  if (segs.length === 0) return outSec
  if (outSec <= 0) return segs[0].inStart + outSec * segs[0].tempo
  for (const s of segs) {
    if (outSec < s.outEnd) return s.inStart + (outSec - s.outStart) * s.tempo
  }
  const last = segs[segs.length - 1]
  return last.inEnd + (outSec - last.outEnd)
}

/** 伸縮後の時刻での速さ */
export function tempoAtOut(plan: TempoPlan, outSec: number): number {
  for (const s of plan.segments) if (outSec < s.outEnd) return s.tempo
  return 1
}

/**
 * ビートマッチングするか。テンポ差が maxPct を超える・拍子が違うときはしない。
 * tempo は抜ける曲（OUT）を何倍の速さにすれば入る曲（IN）の BPM になるか（IN ÷ OUT）
 */
export function beatMatchAllowed(outBpm: number, inBpm: number, outBeatsPerBar: number, inBeatsPerBar: number, maxPct: number): { ok: boolean; tempo: number; reason: string | null } {
  const tempo = inBpm / outBpm
  if (outBeatsPerBar !== inBeatsPerBar) return { ok: false, tempo, reason: '拍子が違う' }
  if (Math.abs(tempo - 1) * 100 > maxPct + 1e-9) return { ok: false, tempo, reason: `テンポ差 ${((tempo - 1) * 100).toFixed(1)}%` }
  return { ok: true, tempo, reason: null }
}
