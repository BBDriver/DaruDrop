// 続きから再開（F-2）：終わるときに鳴らしていた所を覚えておき、次に起動したら止めた状態で用意する。

export interface ResumePoint {
  playlistId: string
  trackId: string
  /** 元の曲の秒（BPM を変えて鳴らしていても、元の曲の位置で持つ） */
  sec: number
  /** 覚えた時刻（ms） */
  savedAt: number
}

/** 曲の終わりにこれより近ければ、次の曲の頭から始める */
export const RESUME_TAIL_SEC = 15

export function parseResume(raw: string | null): ResumePoint | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<ResumePoint>
    if (typeof v.playlistId !== 'string' || typeof v.trackId !== 'string') return null
    const sec = Number(v.sec)
    if (!Number.isFinite(sec) || sec < 0) return null
    return { playlistId: v.playlistId, trackId: v.trackId, sec, savedAt: Number(v.savedAt) || 0 }
  } catch {
    return null
  }
}

/**
 * どの曲のどこから用意するか。プレイリストか曲が無くなっていたら null。
 * 曲の終わり近くなら次の曲の頭（最後の曲なら頭の曲）
 */
export function resolveResume(
  p: ResumePoint,
  playlistTrackIds: string[] | null,
  durationSecOf: (trackId: string) => number,
): { trackId: string; sec: number } | null {
  if (!playlistTrackIds || playlistTrackIds.length === 0) return null
  const i = playlistTrackIds.indexOf(p.trackId)
  if (i < 0) return null
  const dur = durationSecOf(p.trackId)
  if (dur > 0 && p.sec > dur - RESUME_TAIL_SEC) {
    return { trackId: playlistTrackIds[(i + 1) % playlistTrackIds.length], sec: 0 }
  }
  return { trackId: p.trackId, sec: p.sec }
}
