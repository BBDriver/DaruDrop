// キーと色（V-6）：聞こえている曲のキーの 3 色。曲（かキー）が変わったときだけ計算し直す
import { keyColors } from '@shared/keyColor'
import { heardTrackId } from './beatEdit'
import { useLibrary } from './library'

let lastKey = '\u0000'
let lastColors: number[] = keyColors(null)

/** 今聞こえている曲のキーの 3 色（9 個の数）。毎フレーム呼んでよい */
export function currentKeyColors(): number[] {
  const id = heardTrackId()
  const key = id ? (useLibrary.getState().tracks[id]?.key ?? '') : ''
  if (key !== lastKey) {
    lastKey = key
    lastColors = keyColors(key || null)
  }
  return lastColors
}
