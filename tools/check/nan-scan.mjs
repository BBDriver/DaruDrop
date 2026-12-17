// NaN の検査：プレイリストの各組で、つなぎ用の伸縮（両エンジン）と曲全体の伸縮を作り、音に NaN・Infinity が混ざっていないかを調べる。
// bad が 0 なら合格（SoundTouch はまれに NaN を出すので、伸縮の出力は sanitize を通している）
// 引数：調べる組の数（既定 3。all で全部）
import { connectControl, firstPlaylist, sleep } from './lib.mjs'
const [, , port, pairs = '3'] = process.argv
const { ws, ev } = await connectControl(port)
const { pl, ids } = await firstPlaylist(ev)
await ev(`window.__scan = (b) => { let bad = 0, first = -1, peak = 0; for (let c = 0; c < b.numberOfChannels; c++) { const x = b.getChannelData(c); for (let i = 0; i < x.length; i++) { const v = x[i]; if (!Number.isFinite(v)) { bad++; if (first < 0) first = i } else if (Math.abs(v) > peak) peak = Math.abs(v) } } return { len: +(b.duration).toFixed(2), bad, first: first < 0 ? null : +(first / b.sampleRate).toFixed(3), peak: +peak.toFixed(2) } }`)
for (let k = 0; k < (pairs === 'all' ? ids.length - 1 : Math.min(ids.length - 1, Number(pairs))); k++) {
  await ev(`window.__daruDebug.player.playPlaylist('${pl}', ${JSON.stringify(ids)}, false, '${ids[k]}', 0)`)
  for (let i = 0; i < 300 && (await ev(`window.__daruDebug.usePlayer.getState().status`)) !== 'playing'; i++) await sleep(100)
  await ev(`(async()=>{ const p=window.__daruDebug.player; const src=await p.waitMixSource('${ids[k + 1]}'); const plan=p.planMix('${ids[k + 1]}', src.duration); if(plan) p.ensureInStretch(plan); return 1 })()`)
  // つなぎ用の伸縮ができるまで待つ（両エンジン）
  for (let i = 0; i < 300; i++) { const n = await ev(`[...window.__daruDebug.player.stretches.values()].filter(v=>v.state==='pending').length`); if (n === 0) break; await sleep(200) }
  console.log(`組${k}`, await ev(`JSON.stringify([...window.__daruDebug.player.stretches.entries()].filter(([k])=>k.startsWith('${ids[k + 1]}')).map(([k,v])=>[k.split('|').slice(1).join('|'), v.state, v.buffer?window.__scan(v.buffer):null]))`))
  // 曲全体の伸縮（BPM を変えた曲）
  await sleep(500)
  console.log('  曲全体', await ev(`JSON.stringify([...window.__daruDebug.player.readyCache.entries()].map(([k,b])=>[k, window.__daruDebug.player.readyEngine.get(b)??'元', window.__scan(b)]))`))
  await ev(`window.__daruDebug.player.stop()`)
}
ws.close(); process.exit(0)
