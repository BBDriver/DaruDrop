import { Frame } from '../components/Frame'
import type { Screen } from '../components/Header'

const NOTES: Partial<Record<Screen, [string, string]>> = {
  TRACKS: ['STEP 4', '拍グリッドの編集、BPM・キーの入力、1拍目の調整'],
  TRANSITION: ['STEP 5', '2曲の波形を重ねたつなぎの編集（音量・EQ・フィルターの線）'],
  SHADERS: ['STEP 2', 'シェーダーの一覧、パラメータ、ホットリロード'],
}

export function PlaceholderScreen({ screen }: { screen: Screen }) {
  const [step, note] = NOTES[screen] ?? ['', '']
  return (
    <div className="placeholder">
      <Frame className="placeholder__frame">
        <div className="placeholder__inner">
          <span className="label">{screen}</span>
          <span className="tag">{step}</span>
          <p className="small dim">{note}</p>
        </div>
      </Frame>
    </div>
  )
}
