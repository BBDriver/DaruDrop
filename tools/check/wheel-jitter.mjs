// 画面の揺れの計測：曲を鳴らし、スクロールできる所を一番下まで送ってから、本物のホイール入力を送り続け、
// 実際の画面を撮って、黒い線の位置が動くかを見る（JS の値では揺れは分からないため。CLAUDE.md のメモ）。
// 結果の patterns が 1 なら揺れていない（2 以上なら、線が何行目に何回あったかが出る）。
// 引数：調べる要素の CSS セレクタ（既定 .app-main。その下端 120px を撮る）、ホイールを回す秒数（既定 1）。
// アプリの窓が見えている必要がある（撮っている間はマウスに触らない）。画面の拡大率は 100% を想定
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { D, connectControl, sleep } from './lib.mjs'
const [, , port, sel = '.app-main', sec = '1'] = process.argv
const { ev, close } = await connectControl(port)
await ev(`(()=>{ const L=${D}.useLibrary.getState(); const p=L.playlists[0]; if (p) ${D}.player.playPlaylist(p.id, p.trackIds, false, p.trackIds[0], 30); return 1 })()`)
await ev(`window.daru.window?.focus?.()`)
await sleep(3000)
const box = await ev(`(()=>{ const m=document.querySelector('.app-main'); if (m) m.scrollTop=1e6
  const el=document.querySelector(${JSON.stringify(sel)}); if (!el) return null
  const b=el.getBoundingClientRect(); const fx=Math.round((outerWidth-innerWidth)/2); const top=screenY+(outerHeight-innerHeight)-fx
  const bottom=Math.min(innerHeight, b.bottom); const h=Math.min(120, Math.round(bottom-b.top))
  return { x: Math.round(screenX+fx+b.x+b.width/2), y: Math.round(top+bottom-h/2), left: Math.round(screenX+fx+b.x), top: Math.round(top+bottom-h), w: Math.round(b.width), h } })()`)
if (!box) { console.log('要素が見つかりません：', sel); process.exit(1) }
console.log('撮る範囲', JSON.stringify(box))
const out = execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', resolve(import.meta.dirname, 'wheel-capture.ps1'),
  '-x', box.x, '-y', box.y, '-left', box.left, '-top', box.top, '-w', box.w, '-h', box.h, '-col', Math.round(box.w * 0.4), '-sec', sec].map(String)).toString()
console.log(out.trim())
await ev(`${D}.player.stop?.()`)
close()
process.exit(0)
