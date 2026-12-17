// 各画面を 1440×900 で撮る（見た目の確認・改善案づくり用）。鳴らしてから LIVE も撮る。
// 引数：書き先のフォルダ（既定 fixtures/.tmp/screens）
import fs from 'node:fs'
import { resolve } from 'node:path'
import { D, connectControl, sleep } from './lib.mjs'
const [, , port, outArg] = process.argv
const outDir = outArg || resolve(import.meta.dirname, '../../fixtures/.tmp/screens')
fs.mkdirSync(outDir, { recursive: true })
const { call, ev, close } = await connectControl(port)
await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
await sleep(1500)
const shot = async (name) => {
  await sleep(1200)
  const r = await call('Page.captureScreenshot', { format: 'png' })
  fs.writeFileSync(`${outDir}/${name}.png`, Buffer.from(r.data, 'base64'))
  console.log(name)
}
const go = (s) => ev(`import('/control/state/ui.ts').then(m => m.useUi.getState().setScreen('${s}'))`)
await ev(`(()=>{ const L=${D}.useLibrary.getState(); const p=L.playlists[0]; if (p) ${D}.player.playPlaylist(p.id, p.trackIds, false, p.trackIds[0], 30); return 1 })()`)
await sleep(3000)
for (const s of ['LIVE', 'LIBRARY', 'TRACKS', 'SHADERS', 'SCENES', 'OVERLAY', 'SETTINGS']) {
  await go(s)
  await shot(s.toLowerCase())
}
// 曲のつなぎ（TRANSITION）：LIBRARY の曲と曲の間のボタンから開く
await go('LIBRARY')
await sleep(500)
if (await ev(`(()=>{ const b=document.querySelector('.mixchip'); b?.click(); return !!b })()`)) await shot('transition')
await ev(`${D}.player.stop?.()`)
await call('Emulation.clearDeviceMetricsOverride')
close()
process.exit(0)
