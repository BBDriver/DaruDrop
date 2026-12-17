// video-sync.mjs の記録（video-rec.json）を集計する：消えたフレーム（misses）、出すべきコマとの差、止まったコマ（stalls）、
// LIVE と OUTPUT の差。飛んだ前後（-0.1〜+0.5 秒）は追いつき中なので分けて数える。
// 引数：記録のファイル（既定 fixtures/.tmp/video-rec.json）。環境変数 FPS＝動画のコマ数（既定 30）
// 合格の目安：misses 0、steady の >=2fr 0、LIVE vs OUT の p99 が 1 コマ以下
import fs from 'node:fs'
import { resolve } from 'node:path'
import { pct } from './lib.mjs'
const fromSync = new URL(import.meta.url).searchParams.get('file')
const r = JSON.parse(fs.readFileSync(fromSync || (process.argv[1]?.endsWith('video-analyze.mjs') && process.argv[2]) || resolve(import.meta.dirname, '../../fixtures/.tmp/video-rec.json'), 'utf8'))
const fps = Number(process.env.FPS || 30)
/** 動画の頭に戻る所をまたいだ差は、動画の長さの分を引いて考える */
const wrap = (e, x) => (x[8] ? Math.min(e, Math.abs(e - x[8] * fps)) : e)
const jumps = []
for (const w of ['out', 'ctl']) {
  const byKey = {}
  for (const x of r[w]) (byKey[x[1]] ||= []).push(x)
  for (const [k, list] of Object.entries(byKey)) {
    let prev = null
    for (const x of list) { if (prev && Math.abs(x[2] - prev[2]) > 0.5) jumps.push(x[0]); prev = x }
    const near = (t) => jumps.some((j) => t >= j - 100 && t <= j + 500)
    const steady = list.filter((x) => !near(x[0]))
    const errs = steady.map((x) => wrap(Math.abs(x[3] - x[2]) * fps, x))
    // 出したコマが進まなかった（止まった）：出すべき時刻は 1.5 コマ以上進んだのに、出したコマが同じ
    let stalls = 0
    for (let i = 1; i < list.length; i++) if (list[i][3] === list[i - 1][3] && (list[i][2] - list[i - 1][2]) * fps > 1.5) stalls++
    const dur = (list[list.length - 1][0] - list[0][0]) / 1000
    console.log(w, k, `${dur.toFixed(0)}s`, 'draws/s', (list.length / dur).toFixed(1), 'misses', list[list.length - 1][4] - list[0][4], 'swaps', list[list.length - 1][5] - list[0][5], 'kind', list[list.length - 1][6], '| steady err p50', pct(errs, 0.5).toFixed(2), 'p99', pct(errs, 0.99).toFixed(2), 'max', Math.max(0, ...errs).toFixed(2), '>=2fr', errs.filter((e) => e >= 2).length, '| stalls', stalls, '| jumps', new Set(jumps).size)
  }
}
const keys = new Set(r.ctl.map((x) => x[1]))
for (const k of keys) {
  const o = r.out.filter((x) => x[1] === k), c = r.ctl.filter((x) => x[1] === k)
  if (!o.length) continue
  const near = (t) => jumps.some((j) => t >= j - 100 && t <= j + 500)
  const d = []
  let j = 0
  for (const x of o) {
    while (j + 1 < c.length && Math.abs(c[j + 1][0] - x[0]) <= Math.abs(c[j][0] - x[0])) j++
    if (Math.abs(c[j][0] - x[0]) < 10 && !near(x[0])) { d.push(wrap(Math.abs(c[j][3] - x[3]) * fps, x)) }
  }
  console.log('LIVE vs OUT', k, 'pairs', d.length, 'p50', pct(d, 0.5).toFixed(2), 'p99', pct(d, 0.99).toFixed(2), 'max', Math.max(0, ...d).toFixed(2), 'frames')
}
