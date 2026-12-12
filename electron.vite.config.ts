import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

const root = import.meta.dirname
const shared = resolve(root, 'src/shared')

/**
 * WASM を base64 の文字列として埋め込む（virtual:wasm-base64/<パッケージ内のパス>）。
 * 本番は file:// から読むので fetch で WASM を取れない。ワーカーでも同じに使えるよう、どの環境でも文字列にする
 */
function wasmBase64() {
  const PREFIX = 'virtual:wasm-base64/'
  return {
    name: 'wasm-base64',
    enforce: 'pre' as const,
    resolveId(id: string) {
      // 末尾を .js にして、Vite の WASM の読み込みに横取りされないようにする
      return id.startsWith(PREFIX) ? '\0' + id + '.js' : null
    },
    load(id: string) {
      if (!id.startsWith('\0' + PREFIX)) return null
      const file = resolve(root, 'node_modules', id.slice(PREFIX.length + 1, -'.js'.length))
      return `export default ${JSON.stringify(readFileSync(file).toString('base64'))}`
    },
  }
}

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': shared } },
  },
  preload: {
    resolve: { alias: { '@shared': shared } },
    build: {
      // サンドボックス有効のプリロードはCommonJSでないと読めない
      rollupOptions: {
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: resolve(root, 'src/renderer'),
    resolve: { alias: { '@shared': shared } },
    plugins: [react(), wasmBase64()],
    worker: { format: 'es', plugins: () => [wasmBase64()] },
    build: {
      rollupOptions: {
        input: {
          control: resolve(root, 'src/renderer/control/index.html'),
          output: resolve(root, 'src/renderer/output/index.html'),
        },
      },
    },
  },
})
