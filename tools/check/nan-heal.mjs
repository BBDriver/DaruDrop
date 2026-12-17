// NaN の復旧：鳴らしている途中で、デッキに NaN の音をわざと流し込み、自動で作り直して音が戻るかを見る（heals が増え、master が戻れば合格）
import { connectControl, firstPlaylist, sleep } from './lib.mjs'
const [, , port] = process.argv
const { ws, ev } = await connectControl(port)
const { pl, ids } = await firstPlaylist(ev)
const lv = `(async()=>{const p=window.__daruDebug.player; const { rmsDb } = await import('/audio/Deck.ts'); const a=p.decks[p.active].levels(); return JSON.stringify({master:rmsDb(p.mon().master), bus:rmsDb(p.mon().bus), pre:a.pre, post:a.post, heals:p.nanHeals, pos:+p.decks[p.active].position().toFixed(1)})})()`
for (const [name, k, off] of [['普通の曲', 0, 30], ['つなぎの最中', 0, 200]]) {
  await ev(`window.__daruDebug.player.playPlaylist('${pl}', ${JSON.stringify(ids)}, false, '${ids[k]}', ${off})`)
  for (let i = 0; i < 300 && (await ev(`window.__daruDebug.usePlayer.getState().status`)) !== 'playing'; i++) await sleep(100)
  if (name === 'つなぎの最中') { await ev(`window.__daruDebug.player.mixNow()`); await sleep(3000) }
  await sleep(1500)
  console.log(name, '前', await ev(lv))
  // デッキの入口に NaN を 0.05 秒流す（エコーの戻りにも入る）
  await ev(`(()=>{const p=window.__daruDebug.player; const d=p.decks[p.active]; const b=p.ctx.createBuffer(2, 2400, p.ctx.sampleRate); b.getChannelData(0).fill(NaN); b.getChannelData(1).fill(NaN); const s=p.ctx.createBufferSource(); s.buffer=b; s.connect(d.input); d.echoSend.gain.value=0.3; s.start(); setTimeout(()=>{ d.echoSend.gain.value=0 }, 200); return 1})()`)
  await sleep(300)
  console.log(name, '流し込んだ直後', await ev(lv))
  for (let i = 0; i < 6; i++) { await sleep(500); console.log(`  ${(i + 1) * 0.5}s後`, await ev(lv)) }
  await ev(`window.__daruDebug.player.stop()`)
  await sleep(500)
}
ws.close(); process.exit(0)
