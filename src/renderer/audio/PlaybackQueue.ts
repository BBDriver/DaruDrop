/**
 * プレイリストの再生順を管理する。ID列はプレイリスト内で重複しない前提。
 * シャッフル時は「今の曲を先頭にして残りを混ぜた順」を作る。
 */
export class PlaybackQueue {
  private order: string[] = []
  private index = -1

  constructor(
    private trackIds: string[],
    private shuffle: boolean,
    private readonly rng: () => number = Math.random,
  ) {
    this.rebuild(null)
  }

  get current(): string | null {
    return this.order[this.index] ?? null
  }

  get isShuffle(): boolean {
    return this.shuffle
  }

  /** 今の曲より後ろの曲（再生予定順） */
  upcoming(): string[] {
    return this.order.slice(this.index + 1)
  }

  /** 次の曲。repeat なら末尾の次は先頭（シャッフル時は改めて混ぜる前提で先頭を返す） */
  peekNext(repeat: boolean): string | null {
    if (this.index + 1 < this.order.length) return this.order[this.index + 1]
    if (!repeat || this.order.length === 0) return null
    return this.order[0]
  }

  peekPrev(): string | null {
    return this.index > 0 ? this.order[this.index - 1] : null
  }

  /** 次へ進む。末尾で repeat なら先頭へ戻る（シャッフル時は混ぜ直す）。進めなければ null */
  advance(repeat: boolean): string | null {
    if (this.index + 1 < this.order.length) {
      this.index++
      return this.current
    }
    if (!repeat || this.order.length === 0) return null
    if (this.shuffle && this.order.length > 1) {
      // 一周したら混ぜ直す。直前の曲が続けて流れないよう、先頭に来たら入れ替える
      const last = this.current
      this.order = shuffled(this.trackIds, this.rng)
      if (this.order[0] === last) {
        ;[this.order[0], this.order[1]] = [this.order[1], this.order[0]]
      }
    }
    this.index = 0
    return this.current
  }

  back(): string | null {
    if (this.index <= 0) return null
    this.index--
    return this.current
  }

  /** 指定の曲へ飛ぶ。シャッフル中は、その曲を起点に順番を作り直す */
  jumpTo(trackId: string): boolean {
    if (!this.trackIds.includes(trackId)) return false
    if (this.shuffle) {
      this.rebuild(trackId)
    } else {
      this.index = this.order.indexOf(trackId)
    }
    return true
  }

  setShuffle(shuffle: boolean): void {
    if (shuffle === this.shuffle) return
    this.shuffle = shuffle
    this.rebuild(this.current)
  }

  /** プレイリストが編集されたとき。今の曲の位置は保つ */
  setTrackIds(trackIds: string[]): void {
    const cur = this.current
    const prevIds = new Set(this.trackIds)
    this.trackIds = [...trackIds]
    if (!this.shuffle) {
      const oldOrder = this.order
      const oldIndex = this.index
      this.order = [...this.trackIds]
      if (!cur) {
        this.index = -1
      } else if (this.order.includes(cur)) {
        this.index = this.order.indexOf(cur)
      } else {
        // 今の曲が消えた：元の並びで後ろにあった曲のうち、残っている最初の曲の手前に位置を置く
        const follower = oldOrder.slice(oldIndex + 1).find((id) => this.order.includes(id))
        this.index = follower ? this.order.indexOf(follower) - 1 : this.order.length - 1
      }
      return
    }
    // シャッフル中：再生済みの並びは残し、消えた曲を抜き、増えた曲を未再生側に混ぜる
    const alive = new Set(this.trackIds)
    const played = this.order.slice(0, this.index + 1).filter((id) => alive.has(id) || id === cur)
    const rest = this.order.slice(this.index + 1).filter((id) => alive.has(id))
    const added = this.trackIds.filter((id) => !prevIds.has(id))
    this.order = [...played, ...shuffled([...rest, ...added], this.rng)]
    this.index = cur ? this.order.indexOf(cur) : -1
    if (cur && !alive.has(cur)) {
      // 今の曲がリストから消えた：順番からは外すが、次に進むと続きから流れるよう位置だけ残す
      this.order.splice(this.index, 1)
      this.index--
    }
  }

  private rebuild(startId: string | null): void {
    if (!this.shuffle) {
      this.order = [...this.trackIds]
      this.index = startId ? this.order.indexOf(startId) : -1
      return
    }
    const rest = this.trackIds.filter((id) => id !== startId)
    const mixed = shuffled(rest, this.rng)
    if (startId && this.trackIds.includes(startId)) {
      this.order = [startId, ...mixed]
      this.index = 0
    } else {
      this.order = mixed
      this.index = -1
    }
  }
}

export function shuffled<T>(items: readonly T[], rng: () => number = Math.random): T[] {
  const a = [...items]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}
