import { Component, type ReactNode } from 'react'

/**
 * プレビューの中で落ちても、画面全体を真っ白にしない（エラーの枠だけ出して、RETRY で作り直す）。
 * 出力画面は別のウィンドウなので、ここで落ちても出力は止まらない
 */
export class PreviewBoundary extends Component<{ children: ReactNode }, { error: string | null; epoch: number }> {
  state = { error: null as string | null, epoch: 0 }

  static getDerivedStateFromError(e: unknown): { error: string } {
    return { error: e instanceof Error ? e.message : String(e) }
  }

  componentDidCatch(e: unknown): void {
    console.error('[preview] プレビューが止まりました', e)
  }

  render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="shader-preview preview-error">
          <span className="label">PREVIEW ERROR</span>
          <span className="small">{this.state.error}</span>
          <button className="btn btn--small" onClick={() => this.setState((s) => ({ error: null, epoch: s.epoch + 1 }))}>
            RETRY
          </button>
        </div>
      )
    }
    return <div key={this.state.epoch} className="preview-boundary">{this.props.children}</div>
  }
}
