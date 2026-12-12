// CSSの読み込み（Viteが処理する）
declare module '*.css'

// Vite の ?inline（ファイルを data: URL で埋め込む）
declare module '*?inline' {
  const src: string
  export default src
}
