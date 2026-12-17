// 試聴の連打：TRANSITION 画面を開き、本物のボタン（PREVIEW / STOP）を何度も押す。途中で線を編集したり、組を変えたりもする。
// 毎回、鳴り始めるか・音が進むか・つなぎに入るかを見る。止まったら状態を出す。引数：回数（既定 25）
import { appMemMb as mem, connectControl, firstPlaylist, logProblems, sleep } from './lib.mjs'
const [, , port, rounds = '25'] = process.argv
const { ws, ev, ...c } = await connectControl(port)
await logProblems({ ws, ev, ...c })
const { pl, ids } = await firstPlaylist(ev)
const open = async (k) => ev(`(async()=>{ const m = await import('/control/state/transitionEdit.ts'); m.openTransition('${ids[k]}', '${ids[k + 1]}', true, '${pl}'); return 'ok' })()`)
const click = async (text) => ev(`(()=>{ const b=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('${text}')); if(!b) return 'なし'; b.click(); return 'ok' })()`)
const state = `(()=>{const p=window.__daruDebug.player; if(!p.__an){p.__an=p.ctx.createAnalyser(); p.__an.fftSize=8192; p.master.connect(p.__an); p.__mx=p.ctx.createAnalyser(); p.__mx.fftSize=8192; p.mixBus.connect(p.__mx)} const rms=(a)=>{const x=new Float32Array(a.fftSize); a.getFloatTimeDomainData(x); let q=0; for(const v of x) q+=v*v; return +(20*Math.log10(Math.sqrt(q/x.length)+1e-9)).toFixed(0)}; const s=window.__daruDebug.usePlayer.getState(); const d=p.decks[p.active]; return {st:s.status, pl:s.playlistId==='__transition-preview__'?'試聴':s.playlistId?'リスト':'—', pos:+d.position().toFixed(1), run:d.isRunning, mix:p.mix?(p.ctx.currentTime>=p.mix.startCtx?'最中':'予約'):'—', bm:p.mix?.beatMatch.state, out:rms(p.__an), mixbus:rms(p.__mx), dA:rms((p.__dA??=(()=>{const a=p.ctx.createAnalyser(); a.fftSize=8192; p.decks.A.output?.connect?.(a); return a})())), jobs:p.liveJobs.size, st2:[...p.stretches.values()].filter(v=>v.state==='pending').length}})()`
let k = 1
await open(k)
await sleep(1500)
for (let r = 0; r < Number(rounds); r++) {
  if (r % 6 === 5) { k = (k + 1) % (ids.length - 1); await open(k); await sleep(800) }
  const c = await click('PREVIEW')
  const t0 = Date.now()
  let ok = false
  for (let i = 0; i < 200 && !ok; i++) { const s = await ev(state); ok = s.st === 'playing' && s.run; if (!ok) await sleep(100) }
  const start = Date.now() - t0
  const a = await ev(state); await sleep(1200); const b = await ev(state)
  const adv = (b.pos > a.pos + 0.5 || b.mix === '最中') && b.out > -60
  // 長さを変えて聞く：短く止める・つなぎに入るまで聞く
  const hold = [500, 3000, 9000, 1500, 6000][r % 5]
  await sleep(hold)
  // ときどき編集（長さ・プリセット）しながら
  if (r % 4 === 2) await click('＋')
  if (r % 4 === 3) await click('−')
  const s = await ev(state)
  console.log(`${r} 組${k} ${c} 鳴り始め ${ok ? start + 'ms' : '×'} 進む ${adv ? '○' : '×'} ${hold}ms後`, JSON.stringify(s), mem())
  if (!ok || !adv) console.log('  状態', await ev(`window.__daruDebug.player.diagnose()`))
  await click('STOP')
  await sleep(300)
}
// 最後に LIVE で普通に鳴らせるか
await ev(`window.__daruDebug.player.playPlaylist('${pl}', ${JSON.stringify(ids)}, false, '${ids[0]}', 30)`)
let ok = false
for (let i = 0; i < 300 && !ok; i++) { const s = await ev(state); ok = s.st === 'playing' && s.run; if (!ok) await sleep(100) }
const a = await ev(state); await sleep(2000); const b = await ev(state)
console.log('最後に普通に鳴らす：', ok ? '鳴った' : '×', b.pos > a.pos + 1 ? '進む' : '× 進まない', JSON.stringify(b))
await ev(`window.__daruDebug.player.stop()`)
ws.close(); process.exit(0)
