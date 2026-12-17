// 動画の途切れとずれの計測：動画のレイヤーを持つシーンを出力に出し、MV のある曲を鳴らし続けて、
// 操作画面（LIVE のプレビュー）と出力の両方で、毎フレーム「出したコマ」と「出すべきコマ」を記録する。
// 終わったら記録を video-rec.json に書き、消えたフレーム・ずれ・LIVE と出力の差を出す（詳しくは video-analyze.mjs）。
// 引数：画面（既定 LIVE） 動画あり/なし（novideo で動画のレイヤーを外す） 分（既定 3） 何秒ごとに飛ぶか（既定 0＝飛ばない）
// 環境変数：SCENE＝シーン名（既定：動画のレイヤーを持つ最初のシーン）、REC＝記録の書き先、NOPLAY＝鳴らさない、
//   SWITCH＝何秒ごとにシーンと別のシェーダーを切り替えるか、TRANS＝前の曲の終わりから鳴らす（つなぎで MV に入る）、
//   MEM＝1 分ごとにメモリを出す、CLEAR＝何秒後に動画のキャッシュを消すか、FPS＝動画のコマ数（既定 30）
import fs from 'node:fs'
import { resolve } from 'node:path'
import { D, connect, connectControl, sleep, src } from './lib.mjs'
const [, , port] = process.argv
const { ws, ev } = await connectControl(port)
await sleep(1500)
const screen = process.argv[3] || 'LIVE', video = process.argv[4] !== 'novideo'
const sceneName = process.env.SCENE || ''
console.log("setup", await ev(`(async()=>{ try {
  await window.daru.output.connect()
  const s=${D}.useLibrary.getState()
  const sc = ${JSON.stringify(sceneName)} ? s.settings.scenes.find((x) => x.name === ${JSON.stringify(sceneName)}) : s.settings.scenes.find((x) => x.layers.some((l) => l.kind === 'video' || l.kind === 'mv'))
  if (!sc) return 'ERR 動画のレイヤーを持つシーンがありません'
  if (!${video}) { s.updateSettings({ scenes: s.settings.scenes.map((x) => x.id === sc.id ? { ...x, layers: x.layers.filter((l) => l.kind !== 'video') } : x) }) }
  await window.daru.output.setFullscreen(true)
  const { sceneKey } = await import('${src('shared/scene.ts')}')
  window.__sceneKey = sceneKey(sc.id)
  ${D}.useShaders.getState().select(sceneKey(sc.id), true, 0)
  // オートVJ がシーンを替えないように HOLD する（SWITCH のときは、このスクリプトが替える）
  ${D}.useAutoVj.setState({ hold: true })
  ;(await import('/control/state/ui.ts')).useUi.getState().setScreen('${screen}')
  const pl = s.playlists.find((p) => p.trackIds.some((id) => s.tracks[id]?.mv)) || s.playlists[0]
  const first = pl.trackIds.find((id) => s.tracks[id]?.mv) || pl.trackIds[0]
  const idx = pl.trackIds.indexOf(first)
  const prev = pl.trackIds[(idx + pl.trackIds.length - 1) % pl.trackIds.length]
  if (${!!process.env.TRANS}) ${D}.player.playPlaylist(pl.id, pl.trackIds, false, prev, Math.max(0, (s.tracks[prev].durationMs || 200000) / 1000 - 50))
  else ${D}.player.playPlaylist(pl.id, pl.trackIds, false, first, 0)
  return 'シーン ' + sc.name
} catch (e) { return "ERR " + (e && e.stack || e) } })()`))
const { ws: ows, ev: oev } = await connect(port, 'output', 10)
setInterval(() => {}, 1000)
if (process.env.NOPLAY) console.log('stop', await ev(`(()=>{ ${D}.player.stop?.(); return 1 })()`))
const mem0 = await oev('performance.memory?.usedJSHeapSize')
// 各ウィンドウで、毎フレーム流れの数字を記録する（出したコマの時刻・出すべき時刻・消えた数・入れ替え）
const rec = `(()=>{ if (window.__erec) return 'already'; window.__erec=[]; const f=()=>{ const now=performance.timeOrigin+performance.now(); for (const [k,s] of (window.__daruStreams||new Map())) { if (now - (performance.timeOrigin + s.lastUsed) > 200) continue; const st=s.stats; window.__erec.push([Math.round(now*10)/10, k.slice(0,40), +st.target.toFixed(4), +st.shown.toFixed(4), st.misses, st.swaps, st.kind, Math.round(st.lastCatchupMs), +(s.src?.table?.duration ?? 0).toFixed(3)]) } requestAnimationFrame(f) }; requestAnimationFrame(f); return 'ok' })()`
console.log('rec', await ev(rec), await oev(rec)); await ev('window.__missLog=[]')
const take = `(()=>{ const r=window.__erec; window.__erec=[]; return JSON.stringify(r) })()`
const mins = Number(process.argv[5] || 3)
const seekEvery = Number(process.argv[6] || 0)
const t0 = Date.now()
const all = { ctl: [], out: [] }
let nextSeek = seekEvery ? t0 + seekEvery * 1000 : Infinity
while (Date.now() - t0 < mins * 60000) {
  await sleep(2000)
  if (Date.now() > nextSeek) {
    nextSeek += seekEvery * 1000
    console.log(Math.round((Date.now() - t0) / 1000) + 's SEEK ' + await ev(`(()=>{ const p=${D}.player; const pos=p.getSourcePosition(p.active ?? 'A'); const to=(pos+37)%200; p.seek(to); return pos.toFixed(1)+'->'+to.toFixed(1) })()`))
  }
  if (process.env.SWITCH && (Math.floor((Date.now() - t0) / 1000 / Number(process.env.SWITCH)) % 2) !== (globalThis.__sw ?? 0)) {
    globalThis.__sw = 1 - (globalThis.__sw ?? 0)
    console.log(Math.round((Date.now() - t0) / 1000) + 's SWITCH ' + await ev(`(()=>{ const S=${D}.useShaders.getState(); const lib=${D}.useLibrary.getState(); const other=S.list.find(x=>x.id!==S.currentId && !String(x.id).startsWith('scene')); const want = ${globalThis.__sw} ? other.id : window.__sceneKey; S.select(want, true, 0); return ${D}.useShaders.getState().currentId })()`))
    await sleep(1500)
    console.log('  first ms', await ev(`JSON.stringify([...(window.__daruStreams||new Map()).values()].map(s=>[s.key.slice(0,20), Math.round(s.stats.firstMs)]))`), await oev(`JSON.stringify([...(window.__daruStreams||new Map()).values()].map(s=>[s.key.slice(0,20), Math.round(s.stats.firstMs)]))`))
  }
  if (process.env.CLEAR && !globalThis.__cleared && Date.now() - t0 > Number(process.env.CLEAR) * 1000) {
    globalThis.__cleared = 1
    console.log('usage before', await ev('window.daru.videoCache.usage().then(JSON.stringify)'))
    console.log(Math.round((Date.now() - t0) / 1000) + 's CLEAR', await ev(`import('/control/state/videoCache.ts').then(m => m.clearVideoCache()).then(JSON.stringify)`))
    console.log('usage after', await ev('window.daru.videoCache.usage().then(JSON.stringify)'), 'kinds', await oev(`JSON.stringify([...window.__daruStreams.values()].map(s=>s.stats.kind))`))
  }
  all.ctl.push(...JSON.parse(await ev(take)))
  all.out.push(...JSON.parse(await oev(take)))
  if (process.env.MEM && Math.floor((Date.now() - t0) / 60000) !== globalThis.__lastMin) { globalThis.__lastMin = Math.floor((Date.now() - t0) / 60000); console.log('MEM', globalThis.__lastMin + 'min', await ev(`(()=>{ return window.daru.systemStats().then(r => 'app MB ' + r.memoryMb + ' ctlHeap ' + Math.round(performance.memory.usedJSHeapSize/1e6)) })()`), 'outHeap', Math.round((await oev('performance.memory.usedJSHeapSize'))/1e6), 'streams', await oev('window.__daruStreams.size')) }
}
await ev(`${D}.player.stop?.()`)
console.log('missLog', await ev('JSON.stringify(window.__missLog.slice(0,6))'))
console.log('heap out MB', (mem0/1e6).toFixed(0), '->', ((await oev('performance.memory?.usedJSHeapSize'))/1e6).toFixed(0))
const recFile = process.env.REC || resolve(import.meta.dirname, '../../fixtures/.tmp/video-rec.json')
fs.writeFileSync(recFile, JSON.stringify(all))
console.log('記録', recFile)
// 集計（飛んだ前後と、動画の頭に戻る所を分けて数える）
await import('./video-analyze.mjs?file=' + encodeURIComponent(recFile))
ws.close(); ows.close(); process.exit(0)
