// 描く解像度（G-1）。全体の設定・シェーダーの指定・AUTO（FPS が落ちたら下げる）をかけて決める

/** AUTO で使う段（上から順に下げる） */
export const AUTO_STEPS = [1, 0.75, 0.5, 0.35] as const

/** 下げる・戻すの判定 */
export const AUTO_LOW_FPS = 55
export const AUTO_LOW_MS = 2000
export const AUTO_OK_FPS = 59
export const AUTO_OK_MS = 8000

/**
 * FPS を見て AUTO の段を決める。2 秒続けて 55fps を下回ったら1段下げ、
 * 8 秒続けて 59fps 以上なら1段戻す（行ったり来たりしないよう、戻すのはゆっくり）
 */
export class AutoScaler {
  step = 0
  private lowSince: number | null = null
  private okSince: number | null = null

  /** min：下げ止まり。now：ms。fps：直近の FPS。段が変わったら true */
  update(fps: number, now: number, min: number): boolean {
    const floor = AUTO_STEPS.findIndex((s) => s < min - 1e-6)
    const maxStep = floor === -1 ? AUTO_STEPS.length - 1 : Math.max(0, floor - 1)
    if (this.step > maxStep) {
      this.step = maxStep
      return true
    }
    if (fps < AUTO_LOW_FPS) {
      this.okSince = null
      this.lowSince ??= now
      if (now - this.lowSince >= AUTO_LOW_MS && this.step < maxStep) {
        this.step++
        this.lowSince = null
        return true
      }
    } else {
      this.lowSince = null
      if (fps >= AUTO_OK_FPS && this.step > 0) {
        this.okSince ??= now
        if (now - this.okSince >= AUTO_OK_MS) {
          this.step--
          this.okSince = null
          return true
        }
      } else this.okSince = null
    }
    return false
  }

  get factor(): number {
    return AUTO_STEPS[this.step]
  }

  reset(): void {
    this.step = 0
    this.lowSince = null
    this.okSince = null
  }
}

/** 実際に描く倍率：全体の設定とシェーダーの指定の小さい方に、AUTO の段をかける（0.25 より下げない） */
export function effectiveScale(global: number, shader: number | undefined, auto: number): number {
  return Math.max(0.25, Math.min(global, shader ?? 1) * auto)
}
