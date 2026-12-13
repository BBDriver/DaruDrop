import type { CSSProperties, ReactNode } from 'react'

/** 四隅に照準マークを付けた枠（プレビュー・波形用） */
export function Frame({
  children,
  className = '',
  style,
}: {
  children: ReactNode
  className?: string
  style?: CSSProperties
}) {
  return (
    <div className={`frame ${className}`} style={style}>
      <span className="frame__mark frame__mark--tl" />
      <span className="frame__mark frame__mark--tr" />
      <span className="frame__mark frame__mark--bl" />
      <span className="frame__mark frame__mark--br" />
      {children}
    </div>
  )
}

/** 英大文字の小さなラベル付きパネル */
export function Panel({
  label,
  right,
  children,
  className = '',
}: {
  label: string
  right?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={`panel ${className}`} data-panel={label}>
      <header className="panel__head">
        <span className="label">{label}</span>
        {right}
      </header>
      <div className="panel__body">{children}</div>
    </section>
  )
}
