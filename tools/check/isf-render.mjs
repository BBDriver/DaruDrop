// シェーダーの組み立てと描画：ファイル（.frag・.glsl・.fs）を、アプリと同じ描く部品で組み立てて 30 フレーム描き、
// エラー・パラメータ・絵の明るさと色の数を出し、PNG を書く（fixtures/.tmp/shader-<名前>.png）。
// 音はスペクトラムと波形の見本を渡す。引数：ファイル…（既定 fixtures/isf/*.fs）
import fs from 'node:fs'
import { basename, resolve } from 'node:path'
import { connectControl, src } from './lib.mjs'
const [, , port, ...args] = process.argv
const isfDir = resolve(import.meta.dirname, '../../fixtures/isf')
const files = args.length ? args : fs.readdirSync(isfDir).filter((f) => f.endsWith('.fs')).map((f) => resolve(isfDir, f))
const { ev, close } = await connectControl(port)
let bad = 0
for (const f of files) {
  const code = fs.readFileSync(f, 'utf8')
  const r = await ev(`(async () => {
    const { ShaderRenderer, makeUniforms } = await import('/gfx/ShaderRenderer.ts')
    const { isfParams, parseIsf } = await import('${src('shared/isf.ts')}')
    const c = document.createElement('canvas'); c.width = 320; c.height = 180
    const r = new ShaderRenderer(c, { preserveDrawingBuffer: true })
    const code = ${JSON.stringify(code)}
    const isf = parseIsf(code)
    const params = isf ? Object.fromEntries(isfParams(isf.header).map(p => [p.name, p.default])) : {}
    const res = r.setShader('check', code, 0, params)
    if (!res.ok) return 'ERROR ' + res.error
    const spec = new Uint8Array(1024); for (let i = 0; i < 512; i++) { spec[i] = 255 - i / 2; spec[512 + i] = 128 + 60 * Math.sin(i / 20) }
    for (let k = 0; k < 30; k++) r.render(makeUniforms(k / 30, { bass: 0.8, mid: 0.5, high: 0.3, level: 0.6, spectrum: spec }))
    const gl = c.getContext('webgl2')
    const px = new Uint8Array(320 * 180 * 4); gl.readPixels(0, 0, 320, 180, gl.RGBA, gl.UNSIGNED_BYTE, px)
    let sum = 0; const colors = new Set()
    for (let i = 0; i < px.length; i += 4) { sum += px[i] + px[i + 1] + px[i + 2]; if (i % 64 === 0) colors.add(px[i] + ',' + px[i + 1] + ',' + px[i + 2]) }
    return JSON.stringify({ params: Object.keys(params), mean: +(sum / (320 * 180 * 3)).toFixed(1), colors: colors.size, png: c.toDataURL('image/png').slice(22) })
  })()`)
  const name = basename(f).replace(/\.\w+$/, '')
  if (typeof r === 'string' && r.startsWith('{')) {
    const j = JSON.parse(r)
    const png = resolve(import.meta.dirname, `../../fixtures/.tmp/shader-${name}.png`)
    fs.writeFileSync(png, Buffer.from(j.png, 'base64'))
    console.log(`○ ${name}  パラメータ ${j.params.join(',') || 'なし'}  明るさ ${j.mean}  色の数 ${j.colors}  → ${png}`)
  } else {
    bad++
    console.log(`× ${name}\n${r}`)
  }
}
console.log(bad ? `エラー ${bad} 本` : 'すべて組み立てられました')
close()
process.exit(bad ? 1 : 0)
