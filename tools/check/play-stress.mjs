// 再生の連打：試聴と同じ流れ（つなぎの少し前から鳴らす）・頭からの再生・シークを何度も繰り返し、
// 音が出なくなる・止まったままになるかと、ジョブ・ワーカー・メモリの増え方を見る。引数：回数（既定 12）
import { appMemMb as mem, connectControl, firstPlaylist, logProblems, sleep } from './lib.mjs'
const [, , port, rounds = '12'] = process.argv
const { ws, ev, ...c } = await connectControl(port)
await logProblems({ ws, ev, ...c })
const { pl, ids } = await firstPlaylist(ev)
const state = `(()=>{const p=window.__daruDebug.player; const s=window.__daruDebug.usePlayer.getState(); const d=p.decks[p.active];
  return {st:s.status, ctx:p.ctx.state, t:+p.ctx.currentTime.toFixed(1), pos:+d.position().toFixed(1), run:d.isRunning, jobs:p.growingJobs.size, live:p.liveJobs.size, stretches:p.stretches.size, ready:p.readyCache.size, bufs:p.buffers.size, up:p.upgrading.size, heap:Math.round(performance.memory.usedJSHeapSize/1048576)}})()`
const playing = async (ms) => { for (let i = 0; i < ms / 100; i++) { const s = await ev(state); if (s.st === 'playing' && s.run) return true; await sleep(100) } return false }
const advancing = async () => { const a = await ev(state); await sleep(1500); const b = await ev(state); return b.pos > a.pos + 1 }
for (let r = 0; r < Number(rounds); r++) {
  const k = r % (ids.length - 1)
  const kind = ['preview', 'head', 'seek'][r % 3]
  const t0 = Date.now()
  if (kind === 'head') await ev(`window.__daruDebug.player.playPlaylist('${pl}', ${JSON.stringify(ids)}, false, '${ids[k]}', 0)`)
  else {
    await ev(`window.__daruDebug.player.playPlaylist('${pl}', ${JSON.stringify(ids)}, false, '${ids[k]}', 0)`)
    await playing(30000)
    const pos = await ev(`(()=>{const p=window.__daruDebug.player; const pl=p.planMix('${ids[k + 1]}', 1e9); if(!pl) return null; return p.decks[p.active].position() + (pl.startCtx - p.ctx.currentTime)})()`)
    if (pos !== null) await ev(`window.__daruDebug.player.seek(${kind === 'preview' ? `Math.max(0, ${pos} - 8)` : `${pos} * 0.5`})`)
  }
  const ok = await playing(30000)
  const ms = Date.now() - t0
  const adv = ok && (await advancing())
  if (kind === 'preview') await sleep(25000)
  else await sleep(4000)
  const s = await ev(state)
  console.log(`${r} ${kind} 曲${k}: 鳴り始め ${ok ? ms + 'ms' : '× 鳴らない'} 進む ${adv ? '○' : '×'}`, JSON.stringify(s), 'メモリ', mem())
  if (!ok || !adv) { console.log('止まった。状態：', JSON.stringify(await ev(`(()=>{const p=window.__daruDebug.player; return {mix:!!p.mix, decks:['A','B'].map(k=>({k, tr:p.decks[k].trackId, run:p.decks[k].isRunning, buf:p.decks[k].buffer?.duration, av:p.decks[k].available, from:p.decks[k].availableFrom, grow:p.decks[k].growing})), jobs:[...p.growingJobs.keys()], live:[...p.liveJobs.entries()].map(([k,g])=>k+' fin='+g.finished)}})()`))) }
}
await ev(`window.__daruDebug.player.stop()`)
ws.close(); process.exit(0)
