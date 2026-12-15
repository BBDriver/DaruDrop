// CSSの読み込み（Viteが処理する）
declare module '*.css'

// WASM を base64 の文字列で埋め込む（electron.vite.config.ts の wasmBase64）
declare module 'virtual:wasm-base64/*' {
  const src: string
  export default src
}

// テキストのまま読み込む（Vite の ?raw。同梱シェーダーをエディタの見本に使う）
declare module '*?raw' {
  const text: string
  export default text
}

// ファイルの URL（Vite の ?url。録音の AudioWorklet を読み込む）
declare module '*?url' {
  const url: string
  export default url
}
